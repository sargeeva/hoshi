import axios from 'axios';

/**
 * Subtitles caught from a site's player (main/sniffer.ts) often have no name,
 * just an address. This looks inside: lists of preview pictures for the seek
 * bar are left out, and the text tells the language.
 */

interface Subtitle {
  url: string;
  lang: string;
}

const NAMED =
  /english|spanish|portuguese|french|german|italian|russian|arabic|japanese|indonesian|turkish|vietnamese|thai|polish|hindi|korean|chinese|malay|dutch|romanian|ukrainian|hebrew|greek|español|português|français|deutsch/i;

/** by letters, most telling first (Japanese has Chinese characters too) */
const SCRIPTS: [string, RegExp][] = [
  ['Japanese', /[\u3040-\u30ff]/g],
  ['Korean', /[\uac00-\ud7af]/g],
  ['Chinese', /[\u4e00-\u9fff]/g],
  ['Thai', /[\u0e00-\u0e7f]/g],
  ['Arabic', /[\u0600-\u06ff]/g],
  ['Hebrew', /[\u0590-\u05ff]/g],
  ['Hindi', /[\u0900-\u097f]/g],
  ['Greek', /[\u0370-\u03ff]/g],
  ['Russian', /[\u0400-\u04ff]/g],
  ['Vietnamese', /[ăđơưạảấầẩậắằặẹẻếềểệịọỏốồổộớờởợụủứừửựỳỹ]/gi],
];

/** by everyday words */
const WORDS: Record<string, string> = {
  English: 'the you and that is to it of what this was have not with are your my for we be',
  Spanish: 'que de no la el es y en lo un por qué una te los se con para mi está',
  Portuguese: 'que não de um é uma você eu isso com para se do da ele mas os em meu está',
  French: 'je de est pas le vous la tu que un il et les en une ce ça pour des qui',
  German: 'ich die das ist du nicht und der sie es ein wir zu mir was den mit ja auf so',
  Italian: 'che di non è la il un per mi ho sono una lo si ma ti con cosa questo del',
  Indonesian: 'aku yang tidak kau dan itu ini kita dia akan untuk apa dengan ada kamu bisa sudah adalah tak dari',
  Malay: 'saya awak yang tidak dan itu ini kita dia akan untuk apa dengan ada boleh sudah ialah tak dari mereka',
  Turkish: 'bir bu ne ve için ben sen o çok da de değil mi var ama gibi daha benim şey evet',
  Polish: 'nie to się w na jest że co z do tak jak mnie ale ja ty mi czy go za',
  Dutch: 'ik je het de een niet is dat van en wat we in ze op te zijn maar hij er',
  Romanian: 'nu să este ce de și în un o la mai cu am că pe din ai asta sunt lui',
};

export const languageOfText = (raw: string): string | null => {
  const text = raw
    .split(/\r?\n/)
    .filter((line) => line && !/-->|^\d+$|^(WEBVTT|NOTE|STYLE|REGION|Kind:|Language:)/.test(line))
    .join(' ')
    .replace(/<[^>]*>|\{[^}]*\}/g, ' ')
    .slice(0, 30000);
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters < 40) return null;
  const script = SCRIPTS.find(([, pattern]) => (text.match(pattern)?.length ?? 0) / letters > 0.06);
  if (script) return script[0];
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const [best, second] = Object.entries(WORDS)
    .map(([language, list]) => {
      const known = new Set(list.split(' '));
      return { language, share: words.filter((w) => known.has(w)).length / words.length };
    })
    .sort((a, b) => b.share - a.share);
  return best.share > 0.12 && best.share > second.share * 1.1 ? best.language : null;
};

/** pictures for the seek bar: every cue is a part of an image */
export const isPictureList = (raw: string) => /#xywh=\d/.test(raw) || /-->[^\n]*\n\s*\S+\.(jpe?g|png|webp)\b/i.test(raw);

export const nameSubtitles = async (subtitles: Subtitle[]): Promise<Subtitle[]> => {
  if (!subtitles.some((s) => !NAMED.test(s.lang))) return subtitles;
  const looked = await Promise.all(
    subtitles.map(async (s) => {
      if (NAMED.test(s.lang)) return { ...s, size: 0 };
      try {
        const { data } = await axios.get(s.url, { timeout: 5000, responseType: 'text' });
        const raw = String(data ?? '');
        if (isPictureList(raw)) return null;
        return { url: s.url, lang: languageOfText(raw) ?? s.lang, size: raw.length };
      } catch {
        return { ...s, size: 0 };
      }
    }),
  );
  const seen = new Map<string, number>();
  return (
    looked
      .filter((s): s is Subtitle & { size: number } => !!s)
      // of two in one language, the longer one has all the lines (not only signs)
      .sort((a, b) => a.lang.localeCompare(b.lang) || b.size - a.size)
      .map(({ url, lang }) => {
        const n = (seen.get(lang) ?? 0) + 1;
        seen.set(lang, n);
        return { url, lang: n > 1 ? `${lang} ${n}` : lang };
      })
  );
};
