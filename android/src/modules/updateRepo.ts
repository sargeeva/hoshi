/**
 * The GitHub repo ("owner/name") whose releases Hoshi updates from (empty:
 * none, and the app says so). A release needs the tag
 * v<version> with the PC installer, its latest.yml and .blockmap, and the APK.
 */
export const UPDATE_REPO: string = 'sargeeva/hoshi';

/** is version a (1.2.3) newer than b? */
export const isNewer = (version: string, than: string) => {
  const parts = (v: string) => v.split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
  const [a, b] = [parts(version), parts(than)];
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
};
