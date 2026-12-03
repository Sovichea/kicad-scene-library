let wasmPromise = null;

function nativeSupported() {
  try {
    new DecompressionStream('brotli');
    return true;
  } catch {
    return false;
  }
}

async function nativeDecompress(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('brotli'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function loadWasm() {
  if (!wasmPromise) {
    wasmPromise = import('./brotli_dec_wasm.js').then(async module => {
      await module.default();
      return module;
    });
  }
  return wasmPromise;
}

export async function createBrowserBrotli() {
  let useNative = nativeSupported();
  return async bytes => {
    if (useNative) {
      try {
        return await nativeDecompress(bytes);
      } catch {
        useNative = false;
      }
    }
    const brotli = await loadWasm();
    return brotli.decompress(bytes);
  };
}
