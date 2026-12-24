// Frame generation (PC): RIFE 4.25 lite works out the motion between two
// frames of the video at a small size on the native DirectML runtime; a
// WebGPU shader then moves the full-size pixels along it to draw the frames
// in between, at the screen's refresh rate (capped at 60 or 120 fps).
//
// The picture runs a little behind the <video> (an in-between frame needs
// the next real frame first); audioDelay.ts holds the sound back to match.
//
// Deband and Anime4K run on each real frame before the in-between ones are
// made from it: full quality, at the video's 24 fps instead of the screen's.
import { setAudioDelay } from './audioDelay';
import { configureOutput, hdrWgsl } from './hdrShader';
import { PictureChain, ditherWgsl, shownSize } from '../../../modules/pictureChain';
import { ANIME4K_PRESETS, UpscaleMode } from '../../../modules/upscaler';

export type FrameGenTarget = 60 | 120;

export interface FrameGenStats {
  modelMs: number; // last RIFE run
  shownFps: number; // frames drawn per second
  sourceFps: number;
  size: string; // motion resolution
  slow: boolean; // below the frame rate asked for
  copyMs: number; // getting a small copy of the picture back from the GPU
}

/** the filters applied to each real frame */
export interface PictureFilters {
  upscale: UpscaleMode;
  deband: boolean;
}

export interface FrameGen {
  setFilters: (filters: PictureFilters) => void;
  setTarget: (fps: FrameGenTarget) => void;
  destroy: () => void;
}

const SHADER = /* wgsl */ `
struct U { t: f32, mode: f32, modelW: f32, modelH: f32 };
@group(0) @binding(0) var frame0: texture_2d<f32>;
@group(0) @binding(1) var frame1: texture_2d<f32>;
@group(0) @binding(2) var flowTex: texture_2d<f32>;
@group(0) @binding(3) var maskTex: texture_2d<f32>;
@group(0) @binding(4) var samp: sampler;
@group(0) @binding(5) var<uniform> u: U;

struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f };

@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: V;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}

// 32-bit float textures can't be filtered: blend the four nearest by hand
fn bilinear(tex: texture_2d<f32>, uv: vec2f) -> vec4f {
  let size = vec2f(textureDimensions(tex));
  let p = clamp(uv * size - 0.5, vec2f(0.0), size - 1.0);
  let i = vec2i(floor(p));
  let f = p - floor(p);
  let m = vec2i(size) - 1;
  let a = textureLoad(tex, min(i, m), 0);
  let b = textureLoad(tex, min(i + vec2i(1, 0), m), 0);
  let c = textureLoad(tex, min(i + vec2i(0, 1), m), 0);
  let d = textureLoad(tex, min(i + vec2i(1, 1), m), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

@fragment fn fs(v: V) -> @location(0) vec4f {
  if (u.mode < 0.5) {
    return vec4f(ditherOut(hdrExpand(textureSampleLevel(frame0, samp, v.uv, 0.0).rgb), v.pos.xy), 1.0);
  }
  let t = u.t;
  // RIFE's motion is for the halfway point; other moments scale it
  // (steady motion between two frames)
  let flow = bilinear(flowTex, v.uv);
  let model = vec2f(u.modelW, u.modelH);
  let uv0 = v.uv + flow.xy * (2.0 * t) / model;
  let uv1 = v.uv + flow.zw * (2.0 * (1.0 - t)) / model;
  let m = bilinear(maskTex, v.uv).r;
  let w0 = m * (1.0 - t) / max(m * (1.0 - t) + (1.0 - m) * t, 1e-5);
  let c0 = textureSampleLevel(frame0, samp, uv0, 0.0).rgb;
  let c1 = textureSampleLevel(frame1, samp, uv1, 0.0).rgb;
  return vec4f(ditherOut(hdrExpand(mix(c1, c0, w0)), v.pos.xy), 1.0);
}
`;

/** the video's current frame, small and as planar RGB numbers for RIFE */
const SHRINK = /* wgsl */ `
@group(0) @binding(0) var src: texture_external;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<storage, read_write> planar: array<f32>;
@group(0) @binding(3) var<uniform> size: vec4u;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= size.x || id.y >= size.y) { return; }
  let px = 1.0 / vec2f(size.xy);
  let uv = (vec2f(id.xy) + 0.5) * px;
  let c = (textureSampleBaseClampToEdge(src, samp, uv + px * vec2f(-0.25, -0.25)).rgb
    + textureSampleBaseClampToEdge(src, samp, uv + px * vec2f(0.25, -0.25)).rgb
    + textureSampleBaseClampToEdge(src, samp, uv + px * vec2f(-0.25, 0.25)).rgb
    + textureSampleBaseClampToEdge(src, samp, uv + px * vec2f(0.25, 0.25)).rgb) * 0.25;
  let rgb = clamp(c, vec3f(0.0), vec3f(1.0));
  let n = size.x * size.y;
  let i = id.y * size.x + id.x;
  planar[i] = rgb.r;
  planar[n + i] = rgb.g;
  planar[2u * n + i] = rgb.b;
}
`;

interface Captured {
  slot: number;
  gen: number; // the slot's capture count when this was taken
  time: number; // media time
  ready: boolean; // the filters are done with it
  small: Float32Array | null; // planar RGB for RIFE, null: still on its way from the GPU
}

interface Pair {
  a: Captured;
  b: Captured;
  flowSlot: number | null; // null: no motion (show frame a)
  flowGen: number;
  tried: boolean; // RIFE has had it
}

const SLOTS = 8; // full-size frames kept
const FLOW_SLOTS = 4;

/** the motion resolution (only the motion: the picture keeps its full size) */
const MOTION_WIDTH = 768;
const MOTION_WIDTH_BUSY = 512; // half the work, for a GPU that can't keep up

/** height to match the width (both multiples of 64) */
const modelSize = (mw: number, w: number, h: number) => {
  const mh = Math.max(64, Math.round((mw * h) / w / 64) * 64);
  return [mw, mh];
};

/**
 * RIFE for one size, ready to use. DirectML compiles during the first few
 * runs (up to a second each), so those happen here and not while watching.
 * And one session per size: given another size it runs three times slower.
 * Returns the time of a normal run too.
 */
const createSession = async (ort: any, model: string, deviceId: number, w: number, h: number) => {
  const session = await ort.InferenceSession.create(model, {
    executionProviders: [{ name: 'dml', deviceId }],
    graphOptimizationLevel: 'all',
  });
  const image = () => new ort.Tensor('float32', new Float32Array(3 * w * h), [1, 3, h, w]);
  let ms = Infinity;
  for (let run = 0; run < 8 && !(run > 2 && ms < 60); run += 1) {
    const start = performance.now();
    // eslint-disable-next-line no-await-in-loop
    await session.run({ img0: image(), img1: image(), timestep: new ort.Tensor('float32', new Float32Array([0.5]), [1, 1, 1, 1]) });
    ms = performance.now() - start;
  }
  return { session, ms };
};

/**
 * Which DirectML device is the dedicated graphics card. Windows may list
 * integrated graphics first, so with more than one chip each does a test
 * run and the fastest is remembered (until the hardware changes).
 */
export const pickDevice = async (runtime: string, model: string, count: number): Promise<number> => {
  if (count < 2) return 0;
  const ort = ((window as any).require as NodeRequire)(runtime);
  let best = { id: 0, ms: Infinity };
  for (let id = 0; id < count; id += 1) {
    try {
      const { session, ms } = await createSession(ort, model, id, MOTION_WIDTH_BUSY, 320);
      if (ms < best.ms) best = { id, ms };
      await session.release?.();
    } catch {
      // not a device that can run it
    }
  }
  return best.id;
};

export const startFrameGen = async (
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  options: {
    runtime: string; // folder of onnxruntime-node (framegen.ts in main)
    model: string;
    target: FrameGenTarget;
    onStats?: (stats: FrameGenStats) => void;
    hdrPeak?: number; // > 1: the HDR filter in the last pass (hdrShader.ts)
    filters?: PictureFilters;
    dmlDevice?: number; // the graphics card RIFE runs on (pickDevice)
    displayHz?: number; // the screen's real refresh rate
    /** it can't keep up: upscaling was left out, or it should be turned off */
    onLimit?: (what: 'upscale' | 'off', stats: FrameGenStats) => void;
  },
): Promise<FrameGen> => {
  const nodeRequire = (window as any).require as NodeRequire;
  const ort = nodeRequire(options.runtime);
  const sessions = new Map<string, any>(); // by size, ready to use
  const prepare = async (w: number, h: number) => {
    const key = `${w}x${h}`;
    if (sessions.has(key)) return;
    const { session } = await createSession(ort, options.model, options.dmlDevice ?? 0, w, h);
    if (destroyed || sessions.has(key)) session.release?.().catch?.(() => {});
    else sessions.set(key, session);
  };
  let destroyed = false;
  const [firstW, firstH] = modelSize(MOTION_WIDTH, video.videoWidth || 16, video.videoHeight || 9);
  await prepare(firstW, firstH);

  const adapter = await (navigator as any).gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU is not available');
  const device: GPUDevice = await adapter.requestDevice();
  const context = canvas.getContext('webgpu') as GPUCanvasContext;
  const format = configureOutput(context, device, options.hdrPeak ?? 0);

  const module = device.createShaderModule({
    code: hdrWgsl(options.hdrPeak ?? 0) + ditherWgsl((options.hdrPeak ?? 0) <= 1) + SHADER,
  });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  let target = options.target;
  let filters: PictureFilters = options.filters ?? { upscale: 'off', deband: false };
  let chain: PictureChain | null = null; // null: no filters, frames are plain copies
  let width = 0;
  let height = 0;
  let shownW = 0; // size of the kept frames and the canvas
  let shownH = 0;
  let motionWidth = MOTION_WIDTH;
  let slowSeconds = 0; // in a row, below the frame rate asked for
  let skipUpscale = false; // too heavy here: left out until the filters change
  let gaveUp = false;
  let preparing = false; // the smaller motion size is being compiled
  let settling = 2; // seconds not to judge (just started or rebuilt)
  let mw = 0;
  let mh = 0;
  let frames: GPUTexture[] = [];
  const frameGen: number[] = new Array(SLOTS).fill(0);
  let flows: GPUTexture[] = [];
  let masks: GPUTexture[] = [];
  const flowGen: number[] = new Array(FLOW_SLOTS).fill(0);
  let nextSlot = 0;
  let nextFlow = 0;
  let captured: Captured[] = [];
  let pairs: Pair[] = [];
  let busy = false;
  let lastMeta: { mediaTime: number; at: number } | null = null;
  const intervals: number[] = [];
  let modelMs = 0;
  let copyMs = 0;
  // Small copies come back from the GPU on their own time: waiting for one
  // would hold up the whole player whenever the GPU has filters queued.
  const shrinkPipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: SHRINK }), entryPoint: 'main' },
  });
  let planarBuffer: GPUBuffer | null = null;
  let sizeBuffer: GPUBuffer | null = null;
  let staging: GPUBuffer[] = [];
  let freeStaging: GPUBuffer[] = [];
  let spare: Float32Array[] = []; // arrays to use again
  let epoch = 0; // counts rebuilds: copies from before one are dropped
  let drawn = 0;
  let drawnSince = performance.now();
  let lastTick = 0;
  let lastDrawAt = 0;
  const refreshGaps: number[] = [];

  const freeTextures = () => {
    [...frames, ...flows, ...masks].forEach((t) => t.destroy());
    chain?.destroy();
    chain = null;
    epoch += 1;
    [planarBuffer, sizeBuffer, ...staging].forEach((b) => b?.destroy());
    planarBuffer = null;
    sizeBuffer = null;
    staging = [];
    freeStaging = [];
    spare = [];
    frames = [];
    flows = [];
    masks = [];
    work = null;
  };

  const setup = (w: number, h: number) => {
    freeTextures();
    width = w;
    height = h;
    [mw, mh] = modelSize(motionWidth, w, h);
    const preset = filters.upscale === 'off' || skipUpscale ? null : ANIME4K_PRESETS[filters.upscale];
    [shownW, shownH] = preset ? shownSize(video) : [w, h];
    if (preset || filters.deband)
      chain = new PictureChain(device, {
        width: w,
        height: h,
        targetWidth: shownW,
        targetHeight: shownH,
        deband: filters.deband,
        preset,
      });
    // another shape of video (rare): plain frames until its model is ready
    if (!sessions.has(`${mw}x${mh}`)) prepare(mw, mh).catch((error) => console.log('Frame generation: RIFE failed', error));
    canvas.width = shownW;
    canvas.height = shownH;
    for (let i = 0; i < SLOTS; i += 1)
      frames.push(
        device.createTexture({
          size: [shownW, shownH],
          // 10 bits a colour keep the debanded gradients smooth
          format: chain ? 'rgb10a2unorm' : 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
        }),
      );
    for (let i = 0; i < FLOW_SLOTS; i += 1) {
      flows.push(device.createTexture({ size: [mw, mh], format: 'rgba32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }));
      masks.push(device.createTexture({ size: [mw, mh], format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }));
    }
    const bytes = 3 * mw * mh * 4;
    planarBuffer = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    sizeBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(sizeBuffer, 0, new Uint32Array([mw, mh, 0, 0]));
    for (let i = 0; i < 4; i += 1)
      staging.push(device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    freeStaging = [...staging];
    captured = [];
    pairs = [];
  };

  const reset = () => {
    captured = [];
    pairs = [];
    lastMeta = null;
  };

  /** the source frame rate, from the gaps between frames */
  const frameInterval = () => {
    if (intervals.length < 3) return 1 / 24;
    const sorted = [...intervals].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };

  /** starts the small copy of the current frame; `frame.small` fills in later */
  const shrink = (frame: Captured) => {
    const buffer = freeStaging.pop();
    if (!buffer) return; // the GPU is far behind: this one goes without motion
    const mine = epoch;
    const started = performance.now();
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(shrinkPipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: shrinkPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: device.importExternalTexture({ source: video }) },
          { binding: 1, resource: sampler },
          { binding: 2, resource: { buffer: planarBuffer! } },
          { binding: 3, resource: { buffer: sizeBuffer! } },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(mw / 8), Math.ceil(mh / 8));
    pass.end();
    encoder.copyBufferToBuffer(planarBuffer!, 0, buffer, 0, buffer.size);
    device.queue.submit([encoder.finish()]);
    buffer
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        if (destroyed || mine !== epoch) return;
        const values = new Float32Array(buffer.getMappedRange());
        const small = spare.pop() ?? new Float32Array(values.length);
        small.set(values);
        buffer.unmap();
        freeStaging.push(buffer);
        copyMs = performance.now() - started;
        frame.small = small;
        findMotion();
      })
      .catch(() => {}); // rebuilt or closed meanwhile
  };

  // A frame's filters can take longer than one screen refresh, and the GPU
  // draws nothing meanwhile: a step at a time, spread over the refreshes until
  // the next frame of the video.
  let work: {
    frame: Captured;
    steps: ((encoder: GPUCommandEncoder) => void)[];
    total: number;
    startedAt: number;
  } | null = null;
  const runSteps = (count: number) => {
    if (!work) return;
    const encoder = device.createCommandEncoder();
    work.steps.splice(0, count).forEach((step) => step(encoder));
    if (!work.steps.length) {
      work.frame.ready = true;
      work = null;
    }
    device.queue.submit([encoder.finish()]);
  };

  let running: Pair | null = null;
  const interpolate = async (pair: Pair) => {
    busy = true;
    running = pair;
    pair.tried = true;
    try {
      const dims = [1, 3, mh, mw];
      const start = performance.now();
      const result = await sessions.get(`${mw}x${mh}`).run({
        img0: new ort.Tensor('float32', pair.a.small!, dims),
        img1: new ort.Tensor('float32', pair.b.small!, dims),
        timestep: new ort.Tensor('float32', new Float32Array([0.5]), [1, 1, 1, 1]),
      });
      modelMs = performance.now() - start;
      if (destroyed || !pairs.includes(pair)) return;
      const flowData = result.flow.data as Float32Array;
      const maskData = result.mask.data as Float32Array;
      // planar (4 x H x W) to RGBA texels
      const n = mw * mh;
      const texels = new Float32Array(n * 4);
      for (let i = 0; i < n; i += 1) {
        texels[i * 4] = flowData[i];
        texels[i * 4 + 1] = flowData[n + i];
        texels[i * 4 + 2] = flowData[2 * n + i];
        texels[i * 4 + 3] = flowData[3 * n + i];
      }
      const slot = nextFlow;
      nextFlow = (nextFlow + 1) % FLOW_SLOTS;
      flowGen[slot] += 1;
      device.queue.writeTexture({ texture: flows[slot] }, texels, { bytesPerRow: mw * 16 }, [mw, mh]);
      device.queue.writeTexture({ texture: masks[slot] }, maskData, { bytesPerRow: mw * 4 }, [mw, mh]);
      pair.flowSlot = slot;
      pair.flowGen = flowGen[slot];
    } catch (error) {
      if (!destroyed) console.log('Frame generation: RIFE failed', error);
    } finally {
      busy = false;
      running = null;
      if (!destroyed) findMotion();
    }
  };

  /** RIFE on the newest pair that's ready; one run at a time, a pair that has to wait too long shows without motion */
  const findMotion = () => {
    if (busy || video.paused || !sessions.has(`${mw}x${mh}`)) return;
    const pair = pairs[pairs.length - 1];
    if (pair && !pair.tried && pair.a.small && pair.b.small) interpolate(pair);
  };

  const capture = (time: number, shownAt: number) => {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) return;
    if (w !== width || h !== height) setup(w, h);

    const previous = captured[captured.length - 1];
    if (previous) {
      const gap = time - previous.time;
      // a seek or a jump: start over
      if (gap <= 0 || gap > 0.5) reset();
      else {
        intervals.push(gap);
        if (intervals.length > 30) intervals.shift();
      }
    }
    lastMeta = { mediaTime: time, at: shownAt };

    const slot = nextSlot;
    nextSlot = (nextSlot + 1) % SLOTS;
    frameGen[slot] += 1;
    const frame: Captured = { slot, gen: frameGen[slot], time, small: null, ready: !chain };
    try {
      shrink(frame); // ahead of this frame's filters
      if (chain) {
        runSteps(Infinity); // the previous frame, if it isn't done yet
        chain.load(video);
      } else {
        device.queue.copyExternalImageToTexture({ source: video }, { texture: frames[slot] }, [w, h]);
      }
    } catch (error) {
      console.log('Frame generation: frame copy failed', error);
      return;
    }
    if (chain) {
      const current = chain;
      const steps = [...current.steps(), (encoder: GPUCommandEncoder) => current.copyTo(frames[slot], encoder)];
      work = { frame, steps, total: steps.length, startedAt: performance.now() };
      if (video.paused || captured.length === 0) runSteps(Infinity); // nothing else to show
    }
    captured.push(frame);
    if (captured.length > 4) {
      const old = captured.shift()!;
      if (old.small && running?.a !== old && running?.b !== old && spare.length < 4) spare.push(old.small);
      old.small = null;
    }

    const last = captured[captured.length - 2];
    if (last && last !== frame) {
      const pair: Pair = { a: last, b: frame, flowSlot: null, flowGen: 0, tried: false };
      pairs.push(pair);
      if (pairs.length > 6) pairs.shift();
      findMotion();
    }
  };

  const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
    if (destroyed) return;
    video.requestVideoFrameCallback(onFrame);
    capture(meta.mediaTime, meta.expectedDisplayTime || performance.now());
  };

  /** new filters or a new size on screen: start over from the current frame (also while paused) */
  const rebuild = () => {
    if (destroyed || !width || video.readyState < 2) return;
    setup(video.videoWidth, video.videoHeight);
    slowSeconds = 0;
    settling = 2; // new filters take a moment to compile
    lastMeta = null;
    capture(video.currentTime, performance.now());
  };

  // Anime4K works at the size on screen (waits until a window drag is over)
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  const resizeObserver = new ResizeObserver(() => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (filters.upscale === 'off' || skipUpscale || !video.videoWidth) return;
      const [w, h] = shownSize(video);
      if (w !== shownW || h !== shownH) rebuild();
    }, 250);
  });
  resizeObserver.observe(video);

  const alive = (c: Captured) => c.ready && frameGen[c.slot] === c.gen;

  const draw = (a: Captured, b: Captured | null, t: number, pair: Pair | null) => {
    const useFlow = !!(pair && b && pair.flowSlot !== null && flowGen[pair.flowSlot] === pair.flowGen);
    const fs = useFlow ? pair!.flowSlot! : 0;
    device.queue.writeBuffer(uniform, 0, new Float32Array([t, useFlow ? 1 : 0, mw, mh]));
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: frames[a.slot].createView() },
        { binding: 1, resource: frames[(b ?? a).slot].createView() },
        { binding: 2, resource: flows[fs].createView() },
        { binding: 3, resource: masks[fs].createView() },
        { binding: 4, resource: sampler },
        { binding: 5, resource: { buffer: uniform } },
      ],
    });
    const encoder = device.createCommandEncoder();
    const passEncoder = encoder.beginRenderPass({
      colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    });
    passEncoder.setPipeline(pipeline);
    passEncoder.setBindGroup(0, bind);
    passEncoder.draw(3);
    passEncoder.end();
    device.queue.submit([encoder.finish()]);
    drawn += 1;
  };

  let raf = 0;
  const loop = (now: number) => {
    if (destroyed) return;
    raf = requestAnimationFrame(loop);
    if (!captured.length || !lastMeta) return;
    // the cap: every k-th screen refresh, the lowest even rate that still
    // reaches the target (a 144 Hz screen: 72 fps for 60, 144 for 120)
    if (lastTick) {
      refreshGaps.push(now - lastTick);
      if (refreshGaps.length > 60) refreshGaps.shift();
    }
    lastTick = now;
    const gaps = [...refreshGaps].sort((a, b) => a - b);
    const refreshHz = gaps.length > 10 ? 1000 / gaps[Math.floor(gaps.length / 5)] : 60;
    if (work) {
      // Taking turns with RIFE: both at once hold the screen up for longer
      // than either. One step per refresh; more only when time runs out.
      const spent = (now - work.startedAt) / 1000 / frameInterval();
      if (video.paused) runSteps(Infinity);
      else if (!busy || spent > 0.6) runSteps(spent > 0.8 ? 2 : 1);
    }
    const every = Math.max(1, Math.floor(refreshHz / target + 0.05));
    // by time, not by counting: after a missed refresh, draw at the very next one
    if (now - lastDrawAt < ((every - 0.5) * 1000) / refreshHz) return;
    lastDrawAt = now;

    const interval = frameInterval();
    const delay = interval + 0.05; // one frame + time for RIFE
    setAudioDelay(video, video.paused ? 0 : delay);

    const latest = captured[captured.length - 1];
    if (video.paused || video.seeking) {
      drawn = 0;
      drawnSince = now;
      if (alive(latest)) draw(latest, null, 0, null);
      return;
    }
    const clock = lastMeta.mediaTime + ((now - lastMeta.at) / 1000) * video.playbackRate - delay;
    const pair = pairs.find((p) => p.a.time <= clock && clock < p.b.time && alive(p.a) && alive(p.b));
    if (pair) {
      const t = (clock - pair.a.time) / (pair.b.time - pair.a.time);
      draw(pair.a, pair.b, t, pair);
    } else {
      // nothing to blend: the newest frame not past the clock
      const shown = [...captured].reverse().find((c) => c.time <= clock && alive(c)) ?? captured.find(alive);
      if (shown) draw(shown, null, 0, null);
    }

    if (now - drawnSince > 1000) {
      const elapsed = now - drawnSince;
      const shownFps = (drawn * 1000) / elapsed;
      drawn = 0;
      drawnSince = now;
      // a much longer second: the window was hidden, not slow
      if (elapsed > 2500 || document.visibilityState === 'hidden') return;
      if (settling > 0) {
        settling -= 1;
        return;
      }
      // against the screen's own rate: the measured one drops along with
      // everything else when the PC can't keep up
      const slow = shownFps < Math.min(target, options.displayHz || 60) * 0.85;
      const source = video.playbackRate / interval;
      const stats: FrameGenStats = {
        modelMs: Math.round(modelMs),
        copyMs: Math.round(copyMs),
        shownFps: Math.round(shownFps),
        sourceFps: Math.round((1 / interval) * 100) / 100,
        size: `${mw}x${mh}`,
        slow,
      };
      options.onStats?.(stats);
      slowSeconds = slow ? slowSeconds + 1 : 0;
      const bad = shownFps < source * 1.1; // no better than without it
      if (gaveUp || preparing || slowSeconds < (bad ? 2 : 3)) return;
      // one step lighter at a time
      if (motionWidth > MOTION_WIDTH_BUSY) {
        console.log(`Frame generation: ${stats.shownFps} fps, motion at a smaller size from now on`);
        preparing = true;
        prepare(...(modelSize(MOTION_WIDTH_BUSY, width, height) as [number, number]))
          .then(() => {
            motionWidth = MOTION_WIDTH_BUSY;
            rebuild();
          })
          .catch((error) => console.log('Frame generation: RIFE failed', error))
          .finally(() => {
            preparing = false;
          });
      } else if (filters.upscale !== 'off' && !skipUpscale && shownFps < source * 1.5) {
        skipUpscale = true;
        options.onLimit?.('upscale', stats);
        rebuild();
      } else if (bad && slowSeconds >= 5) {
        // (not for a short burst of something else using the GPU)
        gaveUp = true;
        options.onLimit?.('off', stats);
      }
    }
  };

  const onSeeking = () => reset();
  video.addEventListener('seeking', onSeeking);
  video.requestVideoFrameCallback(onFrame);
  raf = requestAnimationFrame(loop);

  return {
    setFilters: (next) => {
      if (next.upscale === filters.upscale && next.deband === filters.deband) return;
      filters = next;
      motionWidth = MOTION_WIDTH; // the load changed: try the full size again
      skipUpscale = false;
      rebuild();
    },
    setTarget: (fps) => {
      target = fps;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      if (resizeTimer) clearTimeout(resizeTimer);
      video.removeEventListener('seeking', onSeeking);
      setAudioDelay(video, 0);
      freeTextures();
      uniform.destroy();
      sessions.forEach((session) => session.release?.().catch?.(() => {}));
      device.destroy();
    },
  };
};
