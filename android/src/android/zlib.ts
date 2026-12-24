import { Buffer } from 'buffer';
import { gunzipSync as gunzip } from 'fflate';

/** Android stand-in for zlib.gunzipSync (MAL .xml.gz exports) */
export const gunzipSync = (data: Uint8Array) => Buffer.from(gunzip(new Uint8Array(data)));
export default { gunzipSync };
