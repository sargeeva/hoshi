import Hls from 'hls.js';

/**
 * Some hosts scramble their MPEG-TS segments by XOR-ing every
 * byte with one key. A TS packet always starts with 0x47 and repeats every
 * 188 bytes, so the key is the first byte ^ 0x47 (checked against the next
 * packet before anything is changed). Used as hls.js's fragment loader for
 * sources that set `xorSegments`.
 */
export const XorFragmentLoader = (() => {
  const Base = Hls.DefaultConfig.loader as any;
  return class XorLoader extends Base {
    load(context: any, config: any, callbacks: any) {
      const onSuccess = callbacks.onSuccess;
      super.load(context, config, {
        ...callbacks,
        onSuccess: (response: any, stats: any, ctx: any, details: any) => {
          const { data } = response;
          if (data instanceof ArrayBuffer && data.byteLength > 188) {
            const bytes = new Uint8Array(data);
            const key = bytes[0] ^ 0x47;
            if (key !== 0 && (bytes[188] ^ key) === 0x47)
              for (let i = 0; i < bytes.length; i++) bytes[i] ^= key;
          }
          onSuccess(response, stats, ctx, details);
        },
      });
    }
  } as any;
})();
