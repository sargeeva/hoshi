import { configureOutput, hdrWgsl } from '../renderer/components/player/hdrShader';
import { PictureChain, ditherWgsl, shownSize } from './pictureChain';
import {
  ModeA,
  ModeAA,
  ModeB,
  ModeBB,
  ModeC,
  ModeCA,
} from 'anime4k-webgpu';

/**
 * Real-time Anime4K upscaling (WebGPU) from the <video> onto a canvas laid
 * over it. Its own small renderer instead of the library's `render()`, which
 * can't be stopped and breaks when the stream's resolution changes.
 */

export type UpscaleMode = 'off' | 'A' | 'B' | 'C' | 'AA' | 'BB' | 'CA';

export const UPSCALE_MODES: { value: UpscaleMode; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'Plain video' },
  { value: 'A', label: 'Mode A', hint: 'Best for most anime (1080p and 720p sources)' },
  { value: 'B', label: 'Mode B', hint: 'Softer, for blurry or low quality sources' },
  { value: 'C', label: 'Mode C', hint: 'For already sharp sources, upscale only' },
  { value: 'AA', label: 'Mode A+A', hint: 'Stronger Mode A, needs a fast GPU' },
  { value: 'BB', label: 'Mode B+B', hint: 'Stronger Mode B, needs a fast GPU' },
  { value: 'CA', label: 'Mode C+A', hint: 'Mode C then A, needs a fast GPU' },
];

export const UPSCALE_STORE_KEY = 'upscale_mode';
export const UPSCALE_EVENT = 'upscale-mode-changed';

export const isWebGPUAvailable = () => !!(navigator as any).gpu;

export const ANIME4K_PRESETS: Record<Exclude<UpscaleMode, 'off'>, any> = {
  A: ModeA,
  B: ModeB,
  C: ModeC,
  AA: ModeAA,
  BB: ModeBB,
  CA: ModeCA,
};

// fullscreen triangle that samples the upscaled texture onto the canvas
const SHADER = `
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};
@vertex fn vert_main(@builtin(vertex_index) i: u32) -> VOut {
  var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(-1.0, 1.0), vec2f(3.0, 1.0));
  var o: VOut;
  o.pos = vec4f(p[i], 0.0, 1.0);
  o.uv = vec2f((p[i].x + 1.0) * 0.5, (1.0 - p[i].y) * 0.5);
  return o;
}
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var tex: texture_2d<f32>;
@fragment fn frag_main(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
  return vec4f(ditherOut(hdrExpand(textureSample(tex, samp, uv).rgb), pos.xy), 1.0);
}
`;

export class Upscaler {
  private video: HTMLVideoElement;
  private canvas: HTMLCanvasElement;
  private mode: Exclude<UpscaleMode, 'off'>;
  private onError: (error: unknown) => void;
  private hdrPeak: number;

  private device: any = null;
  private context: any = null;
  private format: any = null;
  private renderPipeline: any = null;
  private sampler: any = null;

  private deband: boolean;
  private chain: PictureChain | null = null;
  private bindGroup: any = null;
  private built = { w: 0, h: 0, tw: 0, th: 0, mode: '', deband: false };

  private frameHandle: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private stopped = false;
  private sizeDirty = true;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    video: HTMLVideoElement,
    canvas: HTMLCanvasElement,
    mode: Exclude<UpscaleMode, 'off'>,
    onError: (error: unknown) => void,
    hdrPeak = 0, // > 1: HDR filter in the last pass (hdrShader.ts)
    deband = false, // deband the frame before upscaling it
  ) {
    this.deband = deband;
    this.hdrPeak = hdrPeak;
    this.video = video;
    this.canvas = canvas;
    this.mode = mode;
    this.onError = onError;
  }

  async start() {
    const gpu = (navigator as any).gpu;
    if (!gpu) throw new Error('WebGPU is not available');
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No compatible GPU found');
    this.device = await adapter.requestDevice();
    if (this.stopped) {
      this.device.destroy();
      return;
    }
    this.device.lost.then((info: any) => {
      if (!this.stopped) this.fail(new Error(`GPU device lost: ${info?.message ?? ''}`));
    });

    this.context = this.canvas.getContext('webgpu');
    this.format = configureOutput(this.context, this.device, this.hdrPeak);

    const module = this.device.createShaderModule({
      // an HDR canvas is 16-bit: nothing to dither
      code: hdrWgsl(this.hdrPeak) + ditherWgsl(this.hdrPeak <= 1) + SHADER,
    });
    this.renderPipeline = this.device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vert_main' },
      fragment: { module, entryPoint: 'frag_main', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.sampler = this.device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

    // fullscreen / window resizes need a new target size, even while paused
    // (debounced: dragging the window would otherwise rebuild every frame;
    // meanwhile the canvas just stretches)
    this.resizeObserver = new ResizeObserver(() => {
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        this.sizeDirty = true;
        this.draw();
      }, 250);
    });
    this.resizeObserver.observe(this.video);

    this.draw();
    this.scheduleFrame();
  }

  setMode(mode: Exclude<UpscaleMode, 'off'>) {
    this.mode = mode;
    this.draw();
  }

  setDeband(deband: boolean) {
    this.deband = deband;
    this.draw();
  }

  stop() {
    this.stopped = true;
    if (this.frameHandle !== null && (this.video as any).cancelVideoFrameCallback)
      (this.video as any).cancelVideoFrameCallback(this.frameHandle);
    this.frameHandle = null;
    this.resizeObserver?.disconnect();
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.destroyTextures();
    try {
      this.context?.unconfigure();
    } catch {
      /* already gone */
    }
    this.device?.destroy();
    this.device = null;
  }

  private fail(error: unknown) {
    this.stop();
    this.onError(error);
  }

  private scheduleFrame() {
    if (this.stopped) return;
    this.frameHandle = (this.video as any).requestVideoFrameCallback(() => {
      this.draw();
      this.scheduleFrame();
    });
  }

  private destroyTextures() {
    try {
      this.chain?.destroy();
    } catch {
      /* ignore */
    }
    this.chain = null;
    this.bindGroup = null;
  }

  /** (re)builds the preset when the source size, display size or mode changes */
  private ensurePipeline(): boolean {
    const w = this.video.videoWidth;
    const h = this.video.videoHeight;
    if (!w || !h) return false;

    const [tw, th] = shownSize(this.video);

    const b = this.built;
    const sameSource =
      this.chain && b.w === w && b.h === h && b.mode === this.mode && b.deband === this.deband;
    if (sameSource && (!this.sizeDirty || (b.tw === tw && b.th === th))) {
      this.sizeDirty = false;
      return true;
    }
    this.sizeDirty = false;

    this.destroyTextures();
    this.canvas.width = tw;
    this.canvas.height = th;

    this.chain = new PictureChain(this.device, {
      width: w,
      height: h,
      targetWidth: tw,
      targetHeight: th,
      deband: this.deband,
      preset: ANIME4K_PRESETS[this.mode],
    });
    this.bindGroup = this.device.createBindGroup({
      layout: this.renderPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.sampler },
        { binding: 1, resource: this.chain.output.createView() },
      ],
    });
    this.built = { w, h, tw, th, mode: this.mode, deband: this.deband };
    return true;
  }

  private draw() {
    if (this.stopped || !this.device) return;
    if (this.video.readyState < 2) return; // no picture yet; its first frame draws
    try {
      if (!this.ensurePipeline()) return;
      const encoder = this.device.createCommandEncoder();
      this.chain!.encode(this.video, encoder);
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: this.context.getCurrentTexture().createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.setPipeline(this.renderPipeline);
      pass.setBindGroup(0, this.bindGroup);
      pass.draw(3);
      pass.end();
      this.device.queue.submit([encoder.finish()]);
    } catch (error) {
      this.fail(error);
    }
  }
}
