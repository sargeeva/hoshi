// HDR filter for the plain video: draws it on an extended-range WebGPU
// canvas through hdrExpand (hdrShader.ts). Anime4K and Frame gen apply the
// same math in their own last pass instead (copying their canvases isn't
// reliable), so this runs only when neither is on.
import { configureOutput, hdrWgsl } from './hdrShader';

const SHADER = (peak: number) => /* wgsl */ `
${hdrWgsl(peak)}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;

struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };

@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VOut;
  o.pos = vec4f(p[i], 0.0, 1.0);
  o.uv = vec2f((p[i].x + 1.0) * 0.5, (1.0 - p[i].y) * 0.5);
  return o;
}

@fragment fn fs(v: VOut) -> @location(0) vec4f {
  return vec4f(hdrExpand(textureSampleLevel(src, samp, v.uv, 0.0).rgb), 1.0);
}
`;

export interface HdrFilter {
  setPeak: (peak: number) => void;
  stop: () => void;
}

export const startHdrFilter = async (
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  peak: number,
): Promise<HdrFilter> => {
  const gpu = (navigator as any).gpu as GPU | undefined;
  if (!gpu) throw new Error('WebGPU is not available');
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('no WebGPU graphics adapter');
  const device = await adapter.requestDevice();
  const context = canvas.getContext('webgpu') as GPUCanvasContext;
  let pipeline: GPURenderPipeline;
  const build = (p: number) => {
    const format = configureOutput(context, device, p);
    const module = device.createShaderModule({ code: SHADER(p) });
    pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
  };
  build(peak);
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  let tex: GPUTexture | null = null;
  let bind: GPUBindGroup | null = null;
  const ensure = (w: number, h: number) => {
    if (tex && tex.width === w && tex.height === h && bind) return;
    tex?.destroy();
    tex = device.createTexture({
      size: [w, h],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: tex.createView() },
        { binding: 1, resource: sampler },
      ],
    });
    canvas.width = w;
    canvas.height = h;
  };

  let stopped = false;
  let raf = 0;
  let lastVideoTime = -1;
  const draw = () => {
    if (stopped) return;
    raf = requestAnimationFrame(draw);
    if (video.readyState < 2 || !video.videoWidth) return;
    // a still picture needs no redraw
    if (video.paused && video.currentTime === lastVideoTime && tex) return;
    lastVideoTime = video.currentTime;
    const w = video.videoWidth;
    const h = video.videoHeight;
    ensure(w, h);
    device.queue.copyExternalImageToTexture({ source: video }, { texture: tex! }, [w, h]);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind!);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  };
  raf = requestAnimationFrame(draw);

  return {
    setPeak: (p: number) => {
      build(p);
      bind = null; // the new pipeline needs a new bind group
      lastVideoTime = -1;
    },
    stop: () => {
      stopped = true;
      cancelAnimationFrame(raf);
      tex?.destroy();
      context.unconfigure();
      device.destroy();
    },
  };
};
