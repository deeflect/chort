// Local 2.5D depth estimation running onnx-community/depth-anything-v2-small in the browser via WebGPU (WASM fallback).
// Runtime & weights are lazy-downloaded once by Chort's local server and served strictly same-origin from /models/depth-anything-v2-small/.

export const DEPTH_MODEL_BASE = '/models/depth-anything-v2-small/';

type OrtTensor = { data: Float32Array; dims: number[]; dispose?: () => void };
type OrtSession = {
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>;
  release?: () => Promise<void>;
  inputNames: string[];
  outputNames: string[];
};
type OrtModule = {
  env: {
    wasm: {
      wasmPaths?: string | Record<string, string>;
      numThreads?: number;
      proxy?: boolean;
    };
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => OrtTensor;
  InferenceSession: {
    create(url: string, options: { executionProviders: string[]; graphOptimizationLevel?: string }): Promise<OrtSession>;
  };
};

type LoadedSession = {
  ort: OrtModule;
  session: OrtSession;
  provider: 'webgpu' | 'wasm';
};

let sessionPromise: Promise<LoadedSession> | null = null;
let forceWasm = false;

async function hasUsableWebGpu(): Promise<boolean> {
  if (forceWasm || typeof navigator === 'undefined') return false;
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown | null> } }).gpu;
  if (!gpu || typeof gpu.requestAdapter !== 'function') return false;
  try {
    return Boolean(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function loadSession(): Promise<LoadedSession> {
  if (sessionPromise) return sessionPromise;
  sessionPromise = (async () => {
    // Dynamic same-origin ESM import of the locally cached onnxruntime-web bundle (strict CSP safe, no eval).
    const url = `${DEPTH_MODEL_BASE}ort.webgpu.min.mjs`;
    const ort = (await import(/* @vite-ignore */ url)) as OrtModule;
    ort.env.wasm.wasmPaths = DEPTH_MODEL_BASE;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;

    const modelUrl = `${DEPTH_MODEL_BASE}model_fp16.onnx`;
    if (await hasUsableWebGpu()) {
      try {
        const session = await ort.InferenceSession.create(modelUrl, {
          executionProviders: ['webgpu'],
          graphOptimizationLevel: 'all',
        });
        return { ort, session, provider: 'webgpu' as const };
      } catch {
        // Fall through to single-threaded SIMD WASM when WebGPU adapter or FP16 shaders fail.
      }
    }
    const session = await ort.InferenceSession.create(modelUrl, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    return { ort, session, provider: 'wasm' as const };
  })().catch(error => {
    sessionPromise = null;
    throw error;
  });
  return sessionPromise;
}

// Depth Anything V2 (ViT-S/14) requires dimensions divisible by 14; preserve aspect up to 518 px long edge.
function targetSize(natW: number, natH: number, maxEdge = 518): [number, number] {
  const scale = Math.min(1, maxEdge / Math.max(natW, natH, 1));
  const snap = (n: number) => Math.max(56, Math.min(maxEdge, Math.round((n * scale) / 14) * 14));
  return [snap(natW), snap(natH)];
}

async function runInference(input: Float32Array, w: number, h: number): Promise<{ depth: Float32Array; outW: number; outH: number; provider: 'webgpu' | 'wasm' }> {
  const loaded = await loadSession();
  const inputName = loaded.session.inputNames[0] ?? 'pixel_values';
  const tensor = new loaded.ort.Tensor('float32', input, [1, 3, h, w]);
  let outputs: Record<string, OrtTensor> | undefined;
  try {
    outputs = await loaded.session.run({ [inputName]: tensor });
    const outName = loaded.session.outputNames[0] ?? 'predicted_depth';
    const depthTensor = outputs[outName];
    if (!depthTensor?.data?.length) throw new Error('Depth model returned empty output');
    const dims = depthTensor.dims;
    const outH = dims.length >= 3 ? dims[dims.length - 2] : h;
    const outW = dims.length >= 2 ? dims[dims.length - 1] : w;
    if (!(outW > 0 && outH > 0 && outW * outH <= depthTensor.data.length)) {
      throw new Error('Depth model returned invalid output dimensions');
    }
    // Copy out before disposing GPU/WASM-backed output tensors.
    const depth = new Float32Array(depthTensor.data.subarray(0, outW * outH));
    return { depth, outW, outH, provider: loaded.provider };
  } catch (error) {
    if (loaded.provider === 'webgpu') {
      forceWasm = true;
      sessionPromise = null;
      await loaded.session.release?.().catch(() => {});
      return runInference(input, w, h);
    }
    throw error;
  } finally {
    tensor.dispose?.();
    if (outputs) {
      for (const t of Object.values(outputs)) t?.dispose?.();
    }
  }
}

export async function estimateDepth(imageUrl: string): Promise<{ dataUrl: string; provider: 'webgpu' | 'wasm'; width: number; height: number; ms: number }> {
  const start = performance.now();
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = imageUrl;
  await img.decode();
  const natW = img.naturalWidth || 1, natH = img.naturalHeight || 1;
  const [w, h] = targetSize(natW, natH, 518);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable for depth preprocessing');
  ctx.drawImage(img, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;

  // ImageNet mean/std normalization in NCHW [1, 3, H, W].
  const pixels = w * h;
  const input = new Float32Array(3 * pixels);
  const mean0 = 0.485, mean1 = 0.456, mean2 = 0.406;
  const inv0 = 1 / 0.229, inv1 = 1 / 0.224, inv2 = 1 / 0.225;
  for (let i = 0; i < pixels; i++) {
    const p = i * 4;
    input[i] = (rgba[p] / 255 - mean0) * inv0;
    input[pixels + i] = (rgba[p + 1] / 255 - mean1) * inv1;
    input[pixels * 2 + i] = (rgba[p + 2] / 255 - mean2) * inv2;
  }

  const { depth, outW, outH, provider } = await runInference(input, w, h);
  const count = outW * outH;

  // Robust 0.5%–99.5% percentile normalization keeps dynamic range crisp without single-pixel outlier crushing.
  const stride = Math.max(1, Math.floor(count / 4096));
  const sample: number[] = [];
  for (let i = 0; i < count; i += stride) {
    const v = depth[i];
    if (Number.isFinite(v)) sample.push(v);
  }
  if (!sample.length) throw new Error('Depth model returned non-finite depth values');
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.005)];
  const hi = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.995))];
  const flat = hi - lo < 1e-6;
  const span = Math.max(hi - lo, 1e-6);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(outW, outH);
  const dst = outImg.data;
  for (let i = 0; i < count; i++) {
    const raw = depth[i];
    const byte = flat ? 128 : Math.round((Number.isFinite(raw) ? Math.min(1, Math.max(0, (raw - lo) / span)) : 0) * 255);
    const p = i * 4;
    dst[p] = byte;
    dst[p + 1] = byte;
    dst[p + 2] = byte;
    dst[p + 3] = 255;
  }
  outCtx.putImageData(outImg, 0, 0);
  return {
    dataUrl: outCanvas.toDataURL('image/png'),
    provider,
    width: outW,
    height: outH,
    ms: Math.round(performance.now() - start),
  };
}
