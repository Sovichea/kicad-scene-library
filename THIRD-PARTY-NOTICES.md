# Third-party notices

## brotli-dec-wasm 2.3.2

- License: Apache-2.0 OR MIT
- Project: https://www.npmjs.com/package/brotli-dec-wasm
- Purpose: browser-side Brotli decompression fallback when the native
  `DecompressionStream('brotli')` API is unavailable.
- Vendored files: `assets/brotli_dec_wasm.js` and
  `assets/brotli_dec_wasm_bg.wasm`.
- Size: about 208 KB WASM plus 9 KB JavaScript before transfer compression.
- Licenses: `assets/licenses/brotli-dec-wasm-LICENSE-Apache.txt` and
  `assets/licenses/brotli-dec-wasm-LICENSE-MIT.txt`.

The decoder is loaded only when native Brotli decompression is unavailable. It
does not contact a CDN or network service. The application and renderer are MIT
licensed; the catalog data license is separate and is described in
`ATTRIBUTION.md`.
