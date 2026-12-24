import { statSync } from 'fs';
import Store from 'electron-store';

/**
 * electron-store (conf) re-reads and re-parses the whole settings file on
 * every get(). The file holds the watch history, so it's several MB: about
 * 10 ms per read, many times a second while a video plays, all on the main
 * thread. That's enough to drop frames (worst with upscaling on).
 *
 * This keeps the parsed file in memory and only reads it again when its
 * modification time changes (the main process or another window wrote it).
 * get() hands out copies of objects, as before, so code that changes what it
 * got can't change the cache by accident.
 *
 * Imported first in renderer/index.tsx.
 */

type Cached = { path: string; mtime: number; value: any };
const cache = new WeakMap<object, Cached>();

const mtimeOf = (path: string) => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return -1;
  }
};

let installed = false;

export const installStoreCache = () => {
  if (installed) return;
  const proto = Object.getPrototypeOf(Store.prototype);
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'store');
  if (!descriptor?.get || !descriptor.set || typeof proto.get !== 'function') return;
  installed = true;

  Object.defineProperty(proto, 'store', {
    configurable: true,
    enumerable: descriptor.enumerable,
    get(this: any) {
      const path = this.path as string;
      const mtime = mtimeOf(path);
      const hit = cache.get(this);
      if (hit && hit.path === path && hit.mtime === mtime && mtime !== -1) return hit.value;
      const value = descriptor.get!.call(this);
      cache.set(this, { path, mtime, value });
      return value;
    },
    set(this: any, value: any) {
      descriptor.set!.call(this, value);
      cache.set(this, { path: this.path, mtime: mtimeOf(this.path), value });
    },
  });

  const originalGet = proto.get;
  proto.get = function get(this: any, ...args: any[]) {
    const value = originalGet.apply(this, args);
    return value !== null && typeof value === 'object' ? structuredClone(value) : value;
  };
};
