/**
 * The phone's Node is built without ICU: its TextDecoder refuses the "fatal"
 * option (fail on broken text), which mediabunny uses. Import this first.
 */
const Plain = globalThis.TextDecoder;

const lacksFatal = () => {
  try {
    return !new Plain('utf-8', { fatal: true });
  } catch {
    return true;
  }
};

if (lacksFatal())
  globalThis.TextDecoder = class extends Plain {
    private strict: boolean;

    constructor(label?: string, options: TextDecoderOptions = {}) {
      const { fatal = false, ...rest } = options;
      super(label, rest);
      this.strict = fatal;
    }

    get fatal() {
      return this.strict;
    }

    decode(input?: any, options?: TextDecodeOptions) {
      const text = super.decode(input, options);
      // broken bytes turn into this character
      if (this.strict && text.includes('\ufffd')) throw new TypeError('The encoded data was not valid');
      return text;
    }
  } as typeof TextDecoder;
