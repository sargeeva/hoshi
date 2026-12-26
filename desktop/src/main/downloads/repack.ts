import {
  ALL_FORMATS,
  Conversion,
  FilePathSource,
  FilePathTarget,
  HLS_FORMATS,
  Input,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';

/** the downloaded pieces -> one MP4; picture and sound are copied as they are */
export const repack = async (from: string, to: string): Promise<{ seconds: number }> => {
  // (it finds a playlist's folder by its forward slashes)
  const input = new Input({ source: new FilePathSource(from.replace(/\\/g, '/')), formats: [...new Set([...HLS_FORMATS, ...ALL_FORMATS])] });
  try {
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new FilePathTarget(to) });
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      copy: { mode: 'forced', shiftTolerance: Infinity },
      showWarnings: false,
    });
    const lost = conversion.discardedTracks.filter((t) => t.track.type === 'video' || t.track.type === 'audio');
    if (!conversion.isValid || lost.length)
      throw new Error(`This stream can't be saved as a file (${lost.map((t) => t.reason).join(', ') || 'unknown format'})`);
    await conversion.execute();
  } finally {
    input.dispose();
  }
  const made = new Input({ source: new FilePathSource(to), formats: ALL_FORMATS });
  try {
    return { seconds: await made.computeDuration() };
  } finally {
    made.dispose();
  }
};
