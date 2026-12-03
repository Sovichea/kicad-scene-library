#!/usr/bin/env python3
"""Read the public KiCad Scene catalog without unpacking the full library.

Only dependency: Brotli. Use Catalog.open() for HTTP or a local package directory.
The returned symbol contains its original native base chain, not a newly flattened
KiCad definition. The same records are used by the JavaScript catalog reader.
"""
from __future__ import annotations

import argparse
from collections import OrderedDict
import hashlib
import json
import re
import sys
from pathlib import Path
from urllib.parse import urljoin, urlsplit, quote
from urllib.request import Request, build_opener, HTTPRedirectHandler

import brotli

DEFAULT_URL = "https://sovichea.github.io/kicad-scene-library/"
MAX_BYTES = 64 * 1024 * 1024


class CatalogError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def safe_path(value):
    return (isinstance(value, str) and bool(value)
            and not re.search(r"[\\:%?#\x00-\x1f\x7f]", value)
            and not any(p in ("", ".", "..") for p in value.split("/")))


def digest(value):
    return hashlib.sha256(value).hexdigest()


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":")).encode("utf-8")


def kind_name(kind):
    names = {"symbol": "symbols", "symbols": "symbols",
             "footprint": "footprints", "footprints": "footprints"}
    if kind not in names:
        raise CatalogError("invalid component kind: " + str(kind))
    return names[kind]


def size_field(desc, field, limit):
    n = desc.get(field)
    if type(n) is not int or not 0 <= n <= limit:
        raise CatalogError("invalid descriptor size: " + field)
    return n


class Catalog:
    def __init__(self, source, *, timeout=30, cache_size=4, max_bytes=MAX_BYTES,
                 expected_catalog_id=None, expected_package_id=None):
        if cache_size < 0 or max_bytes <= 0 or timeout <= 0:
            raise ValueError("invalid client limits")
        self.timeout = timeout
        self.max_bytes = max_bytes
        self.cache_size = cache_size
        self.cache = OrderedDict()
        self.indexes = {}
        self.search_payload = None
        self.opener = build_opener(NoRedirect())
        self.root = None
        self.base = None
        latest = None
        if str(source).startswith(("http://", "https://")):
            entry = str(source)
            parts = urlsplit(entry)
            if not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
                raise CatalogError("invalid catalog HTTP URL")
            if not parts.path.endswith("/manifest.json"):
                if not parts.path.endswith("/latest.json"):
                    entry = entry.rstrip("/") + "/catalog/latest.json"
                latest = self._json(self._http(entry, max_bytes))
                if (latest.get("schema") != "kicad-scene-library-latest/1"
                        or not safe_path(latest.get("catalog"))
                        or not latest["catalog"].endswith("/manifest.json")
                        or not all(re.fullmatch(r"[0-9a-f]{64}", str(latest.get(k, "")))
                                   for k in ("catalog_id", "package_id"))):
                    raise CatalogError("invalid catalog discovery document")
                entry = urljoin(entry, quote(latest["catalog"], safe="/"))
            self.base = urljoin(entry, "./")
        else:
            self.root = Path(source).resolve()
        self.manifest = self._json(self._bytes("manifest.json", max_bytes))
        m = self.manifest
        if m.get("schema") != "kicad-scene-library-package/1":
            raise CatalogError("unsupported package schema")
        if digest(canonical({k: v for k, v in m.items() if k != "package_id"})) != m.get("package_id"):
            raise CatalogError("package_id integrity mismatch")
        for field, expected in (("catalog_id", expected_catalog_id),
                                ("package_id", expected_package_id),
                                ("catalog_id", latest["catalog_id"] if latest else None),
                                ("package_id", latest["package_id"] if latest else None)):
            if expected is not None and m.get(field) != expected:
                raise CatalogError("catalog identity mismatch: " + field)

    @classmethod
    def open(cls, source=DEFAULT_URL, **options):
        return cls(source, **options)

    def _http(self, url, limit):
        # Request identity transfer encoding: .br is the file format, not HTTP encoding.
        request = Request(url, headers={"Accept-Encoding": "identity", "User-Agent": "kicad-scene-catalog/1"})
        with self.opener.open(request, timeout=self.timeout) as response:
            if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                raise CatalogError("unexpected HTTP Content-Encoding")
            data = response.read(limit + 1)
        if len(data) > limit:
            raise CatalogError("response exceeds size limit")
        return data

    def _bytes(self, rel, limit):
        if not safe_path(rel):
            raise CatalogError("unsafe catalog path")
        if self.base:
            return self._http(urljoin(self.base, quote(rel, safe="/")), limit)
        file = (self.root / rel).resolve()
        if not file.is_relative_to(self.root):
            raise CatalogError("catalog path escapes package")
        with file.open("rb") as handle:
            data = handle.read(limit + 1)
        if len(data) > limit:
            raise CatalogError("file exceeds size limit")
        return data

    @staticmethod
    def _json(data):
        result = json.loads(data)
        if not isinstance(result, dict):
            raise CatalogError("invalid JSON object")
        return result

    def _read(self, desc):
        compressed_size = size_field(desc, "compressed_bytes", self.max_bytes)
        raw_size = size_field(desc, "uncompressed_bytes", self.max_bytes)
        compressed = self._bytes(desc["path"], compressed_size)
        if len(compressed) != compressed_size or digest(compressed) != desc["compressed_sha256"]:
            raise CatalogError("compressed integrity mismatch: " + desc["path"])
        # Feed short chunks and enforce the declared size while decoding. A
        # decoder call can allocate output before Python checks the returned chunk.
        decoder = brotli.Decompressor()
        raw = bytearray()
        for start in range(0, len(compressed), 1024):
            chunk = decoder.process(compressed[start:start + 1024])
            if len(raw) + len(chunk) > raw_size:
                raise CatalogError("decompression exceeds declared size")
            raw.extend(chunk)
        if not decoder.is_finished() or len(raw) != raw_size or digest(raw) != desc["uncompressed_sha256"]:
            raise CatalogError("uncompressed integrity mismatch: " + desc["path"])
        return self._json(raw)

    def _index(self, kind):
        kind = kind_name(kind)
        if kind not in self.indexes:
            index = self._read(self.manifest["indexes"][kind])
            if (index.get("schema") != "kicad-scene-library-package-index/1"
                    or index.get("kind") != kind
                    or index.get("catalog_id") != self.manifest["catalog_id"]):
                raise CatalogError("invalid library index")
            locations = {}
            for library in index["libraries"]:
                descriptors = {d["path"]: d for d in library.get("shards", [library])}
                for component, path in library["objects"].items():
                    if not safe_path(path) or path not in descriptors or component in locations:
                        raise CatalogError("invalid component locator")
                    locations[component] = (library["name"], descriptors[path])
            self.indexes[kind] = (index, locations)
        return self.indexes[kind]

    def libraries(self, kind):
        return [{k: v for k, v in lib.items() if k != "objects"}
                for lib in self._index(kind)[0]["libraries"]]

    def object(self, kind, component):
        kind = kind_name(kind)
        if not isinstance(component, str) or ":" not in component:
            raise CatalogError("invalid canonical component ID")
        location = self._index(kind)[1].get(component)
        if location is None:
            raise CatalogError("component not found: " + component)
        library, desc = location
        key = (desc["path"], desc["compressed_sha256"])
        if key in self.cache:
            objects = self.cache.pop(key)
        else:
            payload = self._read(desc)
            if (payload.get("schema") != "kicad-scene-library-package-library/1"
                    or payload.get("kind") != kind or payload.get("library") != library):
                raise CatalogError("invalid library payload")
            objects = {obj["id"]: obj for obj in payload["objects"]}
            if len(objects) != len(payload["objects"]):
                raise CatalogError("duplicate component ID")
        if self.cache_size:
            self.cache[key] = objects
            while len(self.cache) > self.cache_size:
                self.cache.popitem(last=False)
        obj = objects.get(component)
        if (not obj or obj.get("schema") != "kicad-scene-library-object/1"
                or obj.get("kind") != kind.rstrip("s") or obj.get("library") != library):
            raise CatalogError("component identity mismatch: " + component)
        native = obj.get("native", {})
        if digest(native["text"].encode("utf-8")) != native.get("sha256"):
            raise CatalogError("native definition hash mismatch: " + component)
        return obj

    def symbol(self, component):
        obj = self.object("symbol", component)
        item, chain, seen = obj, [], set()
        while item:
            if item["id"] in seen:
                raise CatalogError("symbol inheritance cycle")
            seen.add(item["id"])
            chain.append({"id": item["id"], "text": item["native"]["text"]})
            parent = item.get("metadata", {}).get("extends")
            item = self.object("symbol", parent) if parent else None
        return {"object": obj, "chain": list(reversed(chain))}

    def footprint(self, component):
        return self.object("footprint", component)

    def pair(self, symbol_id, footprint_id=None):
        symbol = self.symbol(symbol_id)["object"]
        footprint_id = footprint_id or symbol.get("metadata", {}).get("footprint")
        if not footprint_id:
            raise CatalogError("symbol has no declared footprint; specify a footprint ID")
        footprint = self.footprint(footprint_id)
        pins = {p for p in symbol["geometry"]["pin_numbers"] if p}
        pads = {p["number"] for p in footprint["geometry"]["pads"] if p.get("number")
                and p.get("type") != "np_thru_hole"
                and any(layer.endswith(".Cu") for layer in p["layers"])}
        return {"symbol": symbol_id, "footprint": footprint_id,
                "parity": {"missing": sorted(pins - pads), "extra": sorted(pads - pins)}}

    def search_index(self):
        if self.search_payload is None:
            index = self._read(self.manifest["search"])
            if (index.get("schema") != "kicad-scene-library-package-search/1"
                    or index.get("catalog_id") != self.manifest["catalog_id"]):
                raise CatalogError("invalid search index")
            self.search_payload = index
        return self.search_payload

    def search(self, query, *, kind=None, library=None, min_pins=0, max_pins=0,
               footprint=None, limit=10, offset=0):
        """Bounded lexical search, metadata only; same primary ranking as JS."""
        index = self.search_index()
        needle = query.casefold().strip()
        tokens = re.findall(r"[\w.+]+", needle.replace("_", " "), flags=re.UNICODE)
        kind = kind_name(kind).rstrip("s") if kind else None
        scored = []
        for row in index["records"]:
            value = dict(zip(index["fields"], row))
            if kind and value["kind"] != kind:
                continue
            if library and value["library"].casefold() != library.casefold():
                continue
            if footprint and footprint.casefold() not in str(value.get("footprint") or "").casefold():
                continue
            count = int(value["pin_count"] or 0)
            if (min_pins and count < min_pins) or (max_pins and count > max_pins):
                continue
            ident, name, keywords, desc = (str(value.get(k) or "").casefold()
                                          for k in ("id", "name", "keywords", "description"))
            score = 0
            if not needle:
                pass
            elif ident == needle:
                score = 100000
            elif name == needle:
                score = 90000
            elif name.startswith(needle):
                score = 80000
            elif tokens and all(t in name for t in tokens):
                score = 70000
            elif keywords.startswith(needle):
                score = 65000
            elif needle in keywords:
                score = 60000
            elif tokens and all(t in keywords for t in tokens):
                score = 50000
            elif desc.startswith(needle):
                score = 45000
            elif needle in desc:
                score = 40000
            elif tokens and all(t in desc for t in tokens):
                score = 30000
            elif tokens and all(t in " ".join((ident, name, keywords, desc)) for t in tokens):
                score = 10000
            else:
                continue
            # Prefer imperial package-size matches over metric aliases.
            sizes = re.split(r"[_-]", name)
            numeric = next((s for s in sizes if re.fullmatch(r"\d{3,4}", s)), None)
            if numeric in tokens and score < 80000:
                score += 5000
            value["score"] = score
            scored.append(value)
        scored.sort(key=lambda row: (-row["score"], row["id"].casefold()))
        offset, limit = max(0, int(offset)), max(1, min(200, int(limit)))
        return {"total": len(scored), "offset": offset, "limit": limit,
                "results": scored[offset:offset + limit]}


def native_text(result):
    if "object" not in result:
        return result["native"]["text"]
    obj = result["object"]
    header = " ".join(obj["native"].get("header", []))
    return "(kicad_symbol_lib " + header + "\n" + "\n".join(x["text"] for x in result["chain"]) + "\n)\n"


def summary(result):
    obj = result.get("object", result)
    geo = obj["geometry"]
    return {"id": obj["id"], "kind": obj["kind"], "library": obj["library"],
            "metadata": obj.get("metadata", {}),
            "pin_numbers" if obj["kind"] == "symbol" else "pad_numbers":
                geo.get("pin_numbers", geo.get("pad_numbers", []))}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", default=DEFAULT_URL, help="site URL, manifest URL or local compressed package directory")
    parser.add_argument("--expected-package-id")
    parser.add_argument("--expected-catalog-id")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("manifest")
    libs = sub.add_parser("libraries")
    libs.add_argument("kind", choices=["symbol", "footprint"])
    search = sub.add_parser("search")
    search.add_argument("query")
    search.add_argument("--kind", choices=["symbol", "footprint"])
    search.add_argument("--library")
    search.add_argument("--min-pins", type=int, default=0)
    search.add_argument("--max-pins", type=int, default=0)
    search.add_argument("--footprint")
    search.add_argument("--limit", type=int, default=10)
    search.add_argument("--offset", type=int, default=0)
    for kind in ("symbol", "footprint"):
        command = sub.add_parser(kind)
        command.add_argument("id")
        command.add_argument("--format", choices=["summary", "json", "native"], default="summary")
    pair = sub.add_parser("pair")
    pair.add_argument("symbol")
    pair.add_argument("footprint", nargs="?")
    args = parser.parse_args(argv)
    try:
        catalog = Catalog.open(args.source, expected_package_id=args.expected_package_id,
                               expected_catalog_id=args.expected_catalog_id)
        if args.command == "search":
            result = catalog.search(args.query, kind=args.kind, library=args.library,
                                    min_pins=args.min_pins, max_pins=args.max_pins,
                                    footprint=args.footprint, limit=args.limit, offset=args.offset)
        elif args.command == "libraries":
            result = catalog.libraries(args.kind)
        elif args.command == "manifest":
            result = catalog.manifest
        elif args.command == "pair":
            result = catalog.pair(args.symbol, args.footprint)
        else:
            result = getattr(catalog, args.command)(args.id)
            if args.format == "native":
                sys.stdout.write(native_text(result))
                return 0
            if args.format == "summary":
                result = summary(result)
        print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
        return 0
    except (CatalogError, OSError, ValueError, KeyError, TypeError, brotli.error) as error:
        print("catalog: " + str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
