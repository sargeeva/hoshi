import path from 'path';
import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const shim = (name: string) => path.resolve(__dirname, 'src/android', name);

/**
 * The shared desktop code uses CommonJS require('x') in a few places; turn
 * each into an import so the browser build can bundle it.
 */
const requireToImport = (): Plugin => ({
  name: 'require-to-import',
  enforce: 'pre',
  transform(code, id) {
    const file = id.split(String.fromCharCode(92)).join('/');
    if (!/\/src\/.*\.(t|j)sx?$/.test(file) || !code.includes('require(')) return null;
    const imports: string[] = [];
    const names = new Map<string, string>();
    const out = code.replace(/\brequire\(\s*(['"])([^'"]+)\1\s*\)/g, (_m, _q, spec: string) => {
      if (!names.has(spec)) {
        const name = `__req${names.size}`;
        names.set(spec, name);
        imports.push(`import * as ${name}_ns from ${JSON.stringify(spec)};`);
        imports.push(`const ${name} = (${name}_ns as any).default ?? ${name}_ns;`);
      }
      return names.get(spec)!;
    });
    if (!names.size) return null;
    return { code: `${imports.join('\n')}\n${out}`, map: null };
  },
});

export default defineConfig({
  root: '.',
  base: './',
  plugins: [requireToImport(), react()],
  resolve: {
    alias: {
      'electron-store': shim('electron-store.ts'),
      electron: shim('electron.ts'),
      os: shim('os.ts'),
      fs: shim('fs.ts'),
      zlib: shim('zlib.ts'),
    },
  },
  define: {
    global: 'globalThis',
  },
  build: {
    outDir: 'dist',
    target: 'es2020',
    // Android WebView is Chrome: keep standard CSS (backdrop-filter) instead of Safari-only prefixes
    cssTarget: 'chrome111',
    // the CSS minifier drops standard backdrop-filter when a -webkit- copy follows (Android needs it)
    cssMinify: false,
    chunkSizeWarningLimit: 4000,
  },
  server: { port: 5199 },
});
