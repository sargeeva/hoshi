// The HDR filter's math, shared by every canvas that draws the picture last
// (HdrLayer for the plain video, Anime4K's and Frame gen's final shaders).
// On an extended-range canvas (rgba16float, toneMapping 'extended'), values
// above 1.0 come out brighter than SDR white on an HDR screen.

/** WGSL: `hdrExpand(rgb)` lifts highlights to `peak` x SDR white (peak <= 1: unchanged) */
export const hdrWgsl = (peak: number) => /* wgsl */ `
const HDR_PEAK: f32 = ${Math.max(1, peak).toFixed(4)};
const HDR_KNEE: f32 = 0.55;

fn hdrToLinear(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}

// extended sRGB: the same curve, carried on past 1.0
fn hdrToSrgb(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}

fn hdrExpand(rgb: vec3f) -> vec3f {
  if (HDR_PEAK <= 1.0) { return rgb; }
  let lin = hdrToLinear(clamp(rgb, vec3f(0.0), vec3f(1.0)));
  let y = dot(lin, vec3f(0.2126, 0.7152, 0.0722));
  // f(knee) = knee, f'(knee) = 1, f(1) = peak: shadows and midtones untouched
  let t = clamp((y - HDR_KNEE) / (1.0 - HDR_KNEE), 0.0, 1.0);
  return hdrToSrgb(lin * (1.0 + (HDR_PEAK - 1.0) * t * t));
}
`;

/** sets up a canvas for SDR (peak <= 1) or HDR output; returns the texture format to render to */
export const configureOutput = (context: GPUCanvasContext, device: GPUDevice, peak: number): GPUTextureFormat => {
  if (peak > 1) {
    context.configure({
      device,
      format: 'rgba16float',
      alphaMode: 'opaque',
      colorSpace: 'srgb',
      toneMapping: { mode: 'extended' },
    } as GPUCanvasConfiguration);
    if ((context.getConfiguration?.() as any)?.toneMapping?.mode !== 'extended')
      throw new Error('this version of Hoshi cannot output HDR');
    return 'rgba16float';
  }
  const format = (navigator as any).gpu.getPreferredCanvasFormat() as GPUTextureFormat;
  context.configure({ device, format, alphaMode: 'opaque' });
  return format;
};
