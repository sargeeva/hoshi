/**
 * Android stand-in for electron-store: the same synchronous get / set API,
 * kept in the WebView's localStorage (one entry per key). A named store
 * (`new Store({ name })`, like electron-store's separate file) gets its own
 * key space, so its keys and clear() never touch the main settings.
 */

const MAIN_PREFIX = 'hoshi:';
let PREFIX = MAIN_PREFIX;

const read = (key: string): unknown => {
  const raw = localStorage.getItem(PREFIX + key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

const write = (key: string, value: unknown) => {
  if (value === undefined) localStorage.removeItem(PREFIX + key);
  else localStorage.setItem(PREFIX + key, JSON.stringify(value));
};

// dotted paths ("a.b") reach into objects, like electron-store
const splitKey = (key: string) => {
  const [root, ...rest] = key.split('.');
  return { root, rest };
};

export default class Store {
  private prefix: string;

  constructor(options?: { name?: string }) {
    const name = options?.name;
    this.prefix = name && name !== 'config' ? `hoshi-${name}:` : MAIN_PREFIX;
  }

  /** runs fn with this store's key space (the helpers above use PREFIX) */
  private within<T>(fn: () => T): T {
    const saved = PREFIX;
    PREFIX = this.prefix;
    try {
      return fn();
    } finally {
      PREFIX = saved;
    }
  }

  get(key: string, defaultValue?: unknown): any {
    return this.within(() => this.getHere(key, defaultValue));
  }

  private getHere(key: string, defaultValue?: unknown): any {
    const { root, rest } = splitKey(key);
    let value: any = read(root);
    for (const part of rest) value = value?.[part];
    return value === undefined ? defaultValue : value;
  }

  set(key: string | Record<string, unknown>, value?: unknown) {
    this.within(() => this.setHere(key, value));
  }

  private setHere(key: string | Record<string, unknown>, value?: unknown) {
    if (typeof key === 'object') {
      Object.entries(key).forEach(([k, v]) => this.setHere(k, v));
      return;
    }
    const { root, rest } = splitKey(key);
    if (!rest.length) {
      write(root, value);
      return;
    }
    const base: any = read(root) ?? {};
    let node = base;
    rest.slice(0, -1).forEach((part) => {
      if (typeof node[part] !== 'object' || node[part] === null) node[part] = {};
      node = node[part];
    });
    node[rest[rest.length - 1]] = value;
    write(root, base);
  }

  has(key: string) {
    return this.get(key) !== undefined;
  }

  delete(key: string) {
    this.within(() => this.deleteHere(key));
  }

  private deleteHere(key: string) {
    const { root, rest } = splitKey(key);
    if (!rest.length) {
      write(root, undefined);
      return;
    }
    const base: any = read(root);
    if (!base) return;
    let node = base;
    rest.slice(0, -1).forEach((part) => {
      node = node?.[part];
    });
    if (node) delete node[rest[rest.length - 1]];
    write(root, base);
  }

  clear() {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(this.prefix))
      .forEach((k) => localStorage.removeItem(k));
  }

  get store(): Record<string, unknown> {
    return this.within(() => {
      const all: Record<string, unknown> = {};
      Object.keys(localStorage)
        .filter((k) => k.startsWith(this.prefix))
        .forEach((k) => {
          all[k.slice(this.prefix.length)] = read(k.slice(this.prefix.length));
        });
      return all;
    });
  }
}
