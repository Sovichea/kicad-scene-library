import os
from pathlib import Path
import subprocess
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "clients"))
from kicad_catalog import Catalog, CatalogError, native_text

URL = os.environ.get("CATALOG_URL", "http://127.0.0.1:8000/")


class TrackingCatalog(Catalog):
    def __init__(self, *args, **kwargs):
        self.requests = []
        super().__init__(*args, **kwargs)

    def _http(self, url, limit):
        self.requests.append(url)
        return super()._http(url, limit)


class RemoteTests(unittest.TestCase):
    def test_remote_and_local(self):
        catalog = TrackingCatalog(URL)
        self.assertEqual(len(catalog.requests), 2)
        hits = catalog.search("Device:R", kind="symbol", limit=3)
        self.assertEqual(hits["results"][0]["id"], "Device:R")
        self.assertEqual(len(catalog.requests), 3)
        self.assertTrue(catalog.requests[-1].endswith("/search.json.br"))
        resistor = catalog.symbol("Device:R")
        self.assertEqual(set(resistor["object"]["geometry"]["pin_numbers"]), {"1", "2"})
        count = len(catalog.requests)
        self.assertEqual(catalog.symbol("Device:R"), resistor)
        self.assertEqual(len(catalog.requests), count)
        footprint = catalog.footprint("Resistor_SMD:R_0603_1608Metric")
        self.assertEqual(catalog.pair("Device:R", footprint["id"])["parity"], {"missing": [], "extra": []})
        derived = catalog.symbol("74xx:7400")
        self.assertGreater(len(derived["chain"]), 1)
        self.assertIn("(kicad_symbol_lib ", native_text(derived))
        local = Catalog.open("catalog/v1/kicad-10.0.8")
        self.assertEqual(local.symbol("74xx:7400"), derived)
        self.assertEqual(local.footprint(footprint["id"]), footprint)
        with self.assertRaises(CatalogError):
            catalog.symbol("Device:missing")
        with self.assertRaises(CatalogError):
            Catalog.open(URL, expected_package_id="0" * 64)
        result = subprocess.run([sys.executable, "clients/kicad_catalog.py", "--source", URL,
                                 "symbol", "Device:R"], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('"id":"Device:R"', result.stdout)


if __name__ == "__main__":
    unittest.main()
