// The picture filters that work on one frame, run in order on the GPU:
// video -> deband -> Anime4K. Shared by the upscaler and frame generation,
// so turning on one filter never switches another off. Everything in between
// is 16-bit float: 8-bit steps would bring the colour bands back.
import type { Anime4KPipeline } from 'anime4k-webgpu';

/** WGSL: `ditherOut(rgb, pos)`: noise of one 8-bit step, so smooth gradients survive an 8-bit screen canvas */
export const ditherWgsl = (on: boolean) => /* wgsl */ `
fn ditherOut(rgb: vec3f, pos: vec2f) -> vec3f {
  if (!${on}) { return rgb; }
  let n = fract(52.9829189 * fract(dot(floor(pos), vec2f(0.06711056, 0.00583715))));
  return rgb + (n - 0.5) / 255.0;
}
`;

const FULLSCREEN = /* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: V;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
`;

// The shader of the video-deband library (MIT), which debands the plain
// video, in WGSL with the same settings: the look is the same either way.
const DEBAND = /* wgsl */ `
${FULLSCREEN}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> seed: vec4f;

const THRESHOLD: f32 = 88.0;
const RANGE: f32 = 17.0;
const GRAIN: f32 = 12.0;

fn mod289(x: f32) -> f32 { return x - floor(x / 289.0) * 289.0; }
fn permute(x: f32) -> f32 { return mod289((34.0 * x + 1.0) * x); }
fn rand(x: f32) -> f32 { return fract(x / 41.0); }

@fragment fn fs(v: V) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(src));
  var h = permute(permute(permute(v.uv.x + 1.0) + v.uv.y + 1.0) + seed.x + 1.0);
  var col = textureSampleLevel(src, samp, v.uv, 0.0).rgb;
  for (var i = 1; i <= 4; i++) {
    let dist = rand(h) * f32(i) * RANGE;
    h = permute(h);
    let dir = rand(h) * 6.2831853;
    h = permute(h);
    let pt = dist / size;
    let o = vec2f(cos(dir), sin(dir));
    let avg = (textureSampleLevel(src, samp, v.uv + pt * vec2f(o.x, o.y), 0.0).rgb
      + textureSampleLevel(src, samp, v.uv + pt * vec2f(-o.y, o.x), 0.0).rgb
      + textureSampleLevel(src, samp, v.uv + pt * vec2f(-o.x, -o.y), 0.0).rgb
      + textureSampleLevel(src, samp, v.uv + pt * vec2f(o.y, -o.x), 0.0).rgb) * 0.25;
    // the average, unless it differs enough to be real detail
    col = mix(avg, col, step(vec3f(THRESHOLD / (f32(i) * 16384.0)), abs(col - avg)));
  }
  var noise: vec3f;
  noise.x = rand(h); h = permute(h);
  noise.y = rand(h); h = permute(h);
  noise.z = rand(h);
  return vec4f(col + (GRAIN / 8192.0) * (noise - 0.5), 1.0);
}
`;

const COPY = /* wgsl */ `
${FULLSCREEN}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@fragment fn fs(v: V) -> @location(0) vec4f {
  return vec4f(textureSampleLevel(src, samp, v.uv, 0.0).rgb, 1.0);
}
`;

const MAX_TARGET_SIDE = 3840;

/** the size the video takes on screen, in real pixels (object-fit: contain, or cover with Fill screen) */
export const shownSize = (video: HTMLVideoElement): [number, number] => {
  const w = video.videoWidth;
  const h = video.videoHeight;
  const dpr = window.devicePixelRatio || 1;
  const boxW = Math.max(1, video.clientWidth * dpr);
  const boxH = Math.max(1, video.clientHeight * dpr);
  const fill = video.parentElement?.classList.contains('fill');
  const fit = fill ? Math.max(boxW / w, boxH / h) : Math.min(boxW / w, boxH / h);
  const scale = Math.min(fit, MAX_TARGET_SIDE / Math.max(w, h));
  return [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
};

type Preset = new (options: any) => Anime4KPipeline;

export interface ChainOptions {
  width: number; // the video's own size
  height: number;
  targetWidth: number; // the size it's shown at
  targetHeight: number;
  deband: boolean;
  preset: Preset | null; // an Anime4K mode (modules/upscaler.ts), null: none
}

export class PictureChain {
  /** the finished frame, after `encode`'s commands have run */
  readonly output: GPUTexture;

  private device: GPUDevice;
  private options: ChainOptions;
  private input: GPUTexture;
  private debanded: GPUTexture | null = null;
  private seed: GPUBuffer | null = null;
  private debandPipeline: GPURenderPipeline | null = null;
  private debandBind: GPUBindGroup | null = null;
  private anime4k: Anime4KPipeline | null = null;
  private copyPipeline: GPURenderPipeline | null = null;
  private copyBind: GPUBindGroup | null = null;
  private sampler: GPUSampler;

  constructor(device: GPUDevice, options: ChainOptions) {
    this.device = device;
    this.options = options;
    const { width, height, targetWidth, targetHeight } = options;
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const texture = () =>
      device.createTexture({
        size: [width, height],
        format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
    this.input = texture();
    let last = this.input;

    if (options.deband) {
      this.debanded = texture();
      this.seed = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.debandPipeline = this.pipeline(DEBAND, 'rgba16float');
      this.debandBind = device.createBindGroup({
        layout: this.debandPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.input.createView() },
          { binding: 1, resource: this.sampler },
          { binding: 2, resource: { buffer: this.seed } },
        ],
      });
      last = this.debanded;
    }

    if (options.preset) {
      const Anime4K = options.preset;
      this.anime4k = new Anime4K({
        device,
        inputTexture: last,
        nativeDimensions: { width, height },
        targetDimensions: { width: targetWidth, height: targetHeight },
      });
      last = this.anime4k.getOutputTexture();
    }
    this.output = last;
  }

  private pipeline(code: string, format: GPUTextureFormat) {
    const module = this.device.createShaderModule({ code });
    return this.device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
  }

  private draw(encoder: GPUCommandEncoder, pipeline: GPURenderPipeline, bind: GPUBindGroup, target: GPUTexture) {
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    pass.draw(3);
    pass.end();
  }

  /** takes the video's current frame; the steps then work on it */
  load(video: HTMLVideoElement) {
    const { width, height } = this.options;
    this.device.queue.copyExternalImageToTexture({ source: video }, { texture: this.input }, [width, height]);
  }

  /** the filters in order: each adds its commands to an encoder. All of them must run before the next `load` */
  steps(): ((encoder: GPUCommandEncoder) => void)[] {
    const steps: ((encoder: GPUCommandEncoder) => void)[] = [];
    if (this.debandPipeline)
      steps.push((encoder) => {
        this.device.queue.writeBuffer(this.seed!, 0, new Float32Array([Math.random(), 0, 0, 0]));
        this.draw(encoder, this.debandPipeline!, this.debandBind!, this.debanded!);
      });
    const { anime4k } = this;
    if (anime4k) {
      const parts: any[] | undefined = (anime4k as any).pipelines;
      if (parts?.length) parts.forEach((part) => steps.push((encoder) => part.pass(encoder)));
      else steps.push((encoder) => anime4k.pass(encoder));
    }
    return steps;
  }

  /** the video's current frame through all filters at once */
  encode(video: HTMLVideoElement, encoder: GPUCommandEncoder) {
    this.load(video);
    this.steps().forEach((step) => step(encoder));
  }

  /** adds a copy of the finished frame into `target` (any size and format) */
  copyTo(target: GPUTexture, encoder: GPUCommandEncoder) {
    if (!this.copyPipeline) {
      this.copyPipeline = this.pipeline(COPY, target.format);
      this.copyBind = this.device.createBindGroup({
        layout: this.copyPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.output.createView() },
          { binding: 1, resource: this.sampler },
        ],
      });
    }
    this.draw(encoder, this.copyPipeline, this.copyBind!, target);
  }

  destroy() {
    this.input.destroy();
    this.debanded?.destroy();
    this.seed?.destroy();
    // every step's own texture, not only the last
    ((this.anime4k as any)?.pipelines ?? []).forEach((step: any) => step.getOutputTexture?.()?.destroy?.());
  }
}
