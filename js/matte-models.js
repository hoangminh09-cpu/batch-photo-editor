/** Files in models/, with exact sizes for the progress bar and to spot broken downloads. */
export const CACHE = 're-photoroom-models-v1'; // change when a model file changes
export const RUNTIME = [{ file: 'ort-wasm-simd-threaded.wasm', size: 14848852 }];
/** Can also use the graphics card, but is twice the download. Goes with ort.webgpu.bundle.min.js. */
export const GPU_RUNTIME = [{ file: 'ort-wasm-simd-threaded.asyncify.wasm', size: 28747738 }];
export const MODELS = {
  best: {
    side: 512,
    logits: true,
    parts: [
      { file: 'birefnet-lite-512.onnx.0', size: 18449517 },
      { file: 'birefnet-lite-512.onnx.1', size: 18449517 },
      { file: 'birefnet-lite-512.onnx.2', size: 18449517 },
      { file: 'birefnet-lite-512.onnx.3', size: 18449517 },
      { file: 'birefnet-lite-512.onnx.4', size: 18449514 },
    ],
  },
  small: { side: 320, logits: false, parts: [{ file: 'u2netp.onnx', size: 4574861 }] },
};
/** For AI enhance in Studio. */
export const ENHANCER = { parts: [{ file: 'realesr-general-x4v3.onnx', size: 4866420 }] };
/** For tapping on things in the cutout editor. */
export const PICKER = {
  side: 1024,
  encoder: [{ file: 'slimsam-77-encoder.onnx', size: 9878781 }],
  decoder: [{ file: 'slimsam-77-decoder.onnx', size: 4903810 }],
};
