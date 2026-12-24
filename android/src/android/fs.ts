/** Android: no direct file access from the page (files go through Capacitor) */
const unsupported = () => {
  throw new Error('Reading files directly is not available on Android.');
};
export const readFileSync = unsupported;
export const writeFileSync = unsupported;
export const existsSync = () => false;
export const stat = unsupported;
export default { readFileSync, writeFileSync, existsSync, stat };
