import Store from 'electron-store';

/**
 * Recolor themes: an accent colour (buttons, active tabs, highlights) and a
 * background palette. Applied as CSS variables on <html>, so every stylesheet
 * that uses var(--color-important) / var(--color-0..4) follows along.
 */

const STORE = new Store();
const ACCENT_KEY = 'theme_accent';
const BACKGROUND_KEY = 'theme_background';
export const THEME_EVENT = 'theme-changed';

export interface Accent {
  id: string;
  name: string;
  color: string;
}

export const ACCENTS: Accent[] = [
  { id: 'teal', name: 'Teal', color: '#11a99a' },
  { id: 'sakura', name: 'Sakura', color: '#ff456d' },
  { id: 'ocean', name: 'Ocean', color: '#3d8bfd' },
  { id: 'violet', name: 'Violet', color: '#8b5cf6' },
  { id: 'sunset', name: 'Sunset', color: '#f97316' },
  { id: 'lime', name: 'Lime', color: '#22c55e' },
  { id: 'gold', name: 'Gold', color: '#eab308' },
  { id: 'crimson', name: 'Crimson', color: '#e11d48' },
];

export interface Background {
  id: string;
  name: string;
  /** --color-0 (darkest) .. --color-4 */
  colors: [string, string, string, string, string];
}

export const BACKGROUNDS: Background[] = [
  { id: 'default', name: 'Graphite', colors: ['#0f1115', '#1a1d24', '#22252e', '#2c2e3a', '#32333f'] },
  { id: 'midnight', name: 'Midnight', colors: ['#0a0e19', '#121a2b', '#1a2337', '#232f47', '#2a3752'] },
  { id: 'oled', name: 'OLED black', colors: ['#000000', '#0c0c0e', '#16161a', '#212126', '#29292f'] },
  { id: 'mocha', name: 'Mocha', colors: ['#13100f', '#1e1916', '#28221e', '#332b26', '#3a312b'] },
  { id: 'forest', name: 'Forest', colors: ['#0c1210', '#141d1a', '#1b2622', '#24312c', '#2b3833'] },
];

const hexToRgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

const toHex = (rgb: number[]) =>
  `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);

const luminance = ([r, g, b]: number[]) => {
  const ch = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
};

export const getAccentId = () => (STORE.get(ACCENT_KEY, 'teal') as string) || 'teal';
export const getBackgroundId = () => (STORE.get(BACKGROUND_KEY, 'default') as string) || 'default';

/** sets the CSS variables for the saved (or given) theme */
export const applyTheme = (accentId = getAccentId(), backgroundId = getBackgroundId()) => {
  const accent = ACCENTS.find((a) => a.id === accentId) ?? ACCENTS[0];
  const background = BACKGROUNDS.find((b) => b.id === backgroundId) ?? BACKGROUNDS[0];
  const root = document.documentElement.style;

  const rgb = hexToRgb(accent.color);
  root.setProperty('--color-important', accent.color);
  root.setProperty('--color-important-rgb', rgb.join(', '));
  root.setProperty('--color-important-light', toHex(mix(rgb, [255, 255, 255], 0.5)));
  // text on the accent: near-black tinted with the accent on bright colours,
  // white on dark ones
  root.setProperty(
    '--color-on-important',
    luminance(rgb) > 0.28 ? toHex(mix(rgb, [0, 0, 0], 0.82)) : '#ffffff',
  );

  const [c0, c1, c2, c3, c4] = background.colors;
  root.setProperty('--color-0', c0);
  root.setProperty('--color-0-rgb', hexToRgb(c0).join(', '));
  root.setProperty('--color-1', c1);
  root.setProperty('--color-1b', `${c1}ea`);
  root.setProperty('--color-2', c2);
  root.setProperty('--color-3', c3);
  root.setProperty('--color-4', c4);
};

export const setAccent = (id: string) => {
  STORE.set(ACCENT_KEY, id);
  applyTheme();
  window.dispatchEvent(new CustomEvent(THEME_EVENT));
};

export const setBackground = (id: string) => {
  STORE.set(BACKGROUND_KEY, id);
  applyTheme();
  window.dispatchEvent(new CustomEvent(THEME_EVENT));
};
