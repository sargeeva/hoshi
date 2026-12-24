/** Android stand-in for Node's os module (only what the UI shows) */
export const platform = () => 'android';
export const arch = () => 'arm64';
export const release = () => (navigator.userAgent.match(/Android ([\d.]+)/)?.[1] ?? '');
export const type = () => 'Android';
export const homedir = () => '/';
export const hostname = () => 'android';
export const EOL = '\n';
export default { platform, arch, release, type, homedir, hostname, EOL };
