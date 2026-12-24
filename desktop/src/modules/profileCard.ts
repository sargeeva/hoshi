import { Profile } from './profile';

/** The picture "Copy card" on the profile page makes: 1200 x 630, in the colours of the theme. */

const WIDTH = 1200;
const HEIGHT = 630;
const PAD = 48;

/** fetched as a file first: drawing straight from another site locks the canvas */
const loadPicture = async (url?: string) => {
  if (!url) return null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    return response.ok ? await createImageBitmap(await response.blob()) : null;
  } catch {
    return null; // the card works without it
  }
};

/** fills the box like CSS background-size: cover */
const drawCover = (ctx: CanvasRenderingContext2D, picture: ImageBitmap, x: number, y: number, w: number, h: number) => {
  const scale = Math.max(w / picture.width, h / picture.height);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(picture, (picture.width - sw) / 2, (picture.height - sh) / 2, sw, sh, x, y, w, h);
};

export interface CardTexts {
  name: string;
  tiles: { label: string; value: string }[];
  genres: { name: string; value: number; text: string }[];
}

export const drawProfileCard = async (profile: Profile, avatarUrl: string | undefined, texts: CardTexts) => {
  const [banner, avatar] = await Promise.all([loadPicture(profile.banner), loadPicture(avatarUrl), document.fonts.ready]);
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(name).trim();
  const family = getComputedStyle(document.body).fontFamily;

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d')!;

  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    ink: string,
    { weight = 500, right = false, max = WIDTH }: { weight?: number; right?: boolean; max?: number } = {},
  ) => {
    ctx.font = `${weight} ${size}px ${family}`;
    ctx.fillStyle = color(ink);
    ctx.textAlign = right ? 'right' : 'left';
    let shown = value;
    while (shown.length > 1 && ctx.measureText(shown).width > max) shown = `${shown.replace(/…$/, '').slice(0, -1)}…`;
    ctx.fillText(shown, x, y);
  };
  const box = (x: number, y: number, w: number, h: number, radius: number | number[], fill: string) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fillStyle = color(fill);
    ctx.fill();
  };

  ctx.fillStyle = color('--color-1');
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // the top: banner (or a plain strip) fading into the card
  const top = 250;
  if (banner) drawCover(ctx, banner, 0, 0, WIDTH, top);
  else {
    ctx.fillStyle = color('--color-2');
    ctx.fillRect(0, 0, WIDTH, top);
  }
  const rgb = color('--color-0-rgb');
  const fade = ctx.createLinearGradient(0, 0, 0, top);
  fade.addColorStop(0, `rgba(${rgb}, 0)`);
  fade.addColorStop(0.75, `rgba(${rgb}, ${banner ? 0.92 : 0.3})`);
  fade.addColorStop(1, `rgba(${rgb}, ${banner ? 0.92 : 0.3})`);
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, WIDTH, top);

  const size = 112;
  const avatarY = top - size - 24;
  if (avatar) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(PAD + size / 2, avatarY + size / 2, size / 2, 0, Math.PI * 2);
    ctx.clip();
    drawCover(ctx, avatar, PAD, avatarY, size, size);
    ctx.restore();
  }
  const nameX = avatar ? PAD + size + 26 : PAD;
  text(texts.name, nameX, avatarY + 58, 46, '--font-1', { weight: 700, max: WIDTH - nameX - 200 });
  if (profile.since) text(`On AniList since ${profile.since}`, nameX, avatarY + 94, 23, '--font-2');
  text('Hoshi', WIDTH - PAD, avatarY + 94, 30, '--color-important', { weight: 700, right: true });

  // the numbers
  const gap = 16;
  const tileWidth = (WIDTH - 2 * PAD - gap * (texts.tiles.length - 1)) / texts.tiles.length;
  texts.tiles.forEach(({ label, value }, index) => {
    const x = PAD + index * (tileWidth + gap);
    box(x, top + 24, tileWidth, 108, 14, '--color-2');
    text(label, x + 20, top + 60, 20, '--font-2', { weight: 600, max: tileWidth - 40 });
    text(value, x + 20, top + 104, 34, '--font-1', { weight: 700, max: tileWidth - 40 });
  });

  // the genres
  if (texts.genres.length) {
    const y = top + 176;
    text('Top genres', PAD, y, 22, '--font-2', { weight: 600 });
    const most = Math.max(...texts.genres.map((genre) => genre.value), 1);
    const barX = PAD + 190;
    const barWidth = WIDTH - PAD - 150 - barX;
    texts.genres.forEach((genre, index) => {
      const line = y + 42 + index * 34;
      text(genre.name, PAD, line, 22, '--font-1', { max: 175 });
      box(barX, line - 15, Math.max(4, (genre.value / most) * barWidth), 14, [0, 5, 5, 0], '--color-important');
      text(genre.text, WIDTH - PAD, line, 21, '--font-2', { right: true });
    });
  }

  return canvas.toDataURL('image/png');
};
