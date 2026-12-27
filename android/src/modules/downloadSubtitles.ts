import Store from 'electron-store';

/** Which subtitles a download keeps (the download menu and Settings > Experiments) */

const STORE = new Store();
const KEY = 'downloads_subtitles';

/** name, then its codes, then what else sources call it */
const LANGUAGES: [string, string[], string[]?][] = [
  ['English', ['en', 'eng']],
  ['Spanish', ['es', 'spa'], ['espanol', 'castellano', 'castilian']],
  ['Portuguese', ['pt', 'por'], ['portugues', 'brazilian']],
  ['French', ['fr', 'fre', 'fra'], ['francais']],
  ['German', ['de', 'ger', 'deu'], ['deutsch']],
  ['Italian', ['it', 'ita'], ['italiano']],
  ['Arabic', ['ar', 'ara'], ['العربية']],
  ['Russian', ['ru', 'rus'], ['русский']],
  ['Japanese', ['ja', 'jpn', 'jp'], ['日本語']],
  ['Chinese', ['zh', 'chi', 'zho', 'cn'], ['中文', 'mandarin', 'cantonese']],
  ['Korean', ['ko', 'kor'], ['한국어']],
  ['Indonesian', ['id', 'ind'], ['indonesia']],
  ['Malay', ['ms', 'may', 'msa'], ['melayu']],
  ['Vietnamese', ['vi', 'vie'], ['tieng viet']],
  ['Thai', ['th', 'tha'], ['ไทย']],
  ['Filipino', ['fil', 'tl', 'tgl'], ['tagalog']],
  ['Hindi', ['hi', 'hin'], ['हिन्दी', 'हिंदी']],
  ['Turkish', ['tr', 'tur'], ['turkce']],
  ['Polish', ['pl', 'pol'], ['polski']],
  ['Dutch', ['nl', 'dut', 'nld'], ['nederlands']],
  ['Swedish', ['sv', 'swe'], ['svenska']],
  ['Norwegian', ['no', 'nor', 'nb', 'nob'], ['norsk']],
  ['Danish', ['da', 'dan'], ['dansk']],
  ['Finnish', ['fi', 'fin'], ['suomi']],
  ['Czech', ['cs', 'cze', 'ces'], ['cestina']],
  ['Hungarian', ['hu', 'hun'], ['magyar']],
  ['Romanian', ['ro', 'rum', 'ron'], ['romana']],
  ['Greek', ['el', 'gre', 'ell'], ['ελληνικα']],
  ['Ukrainian', ['uk', 'ukr'], ['українська']],
  ['Hebrew', ['he', 'heb'], ['עברית']],
];
export const SUBTITLE_LANGUAGES = LANGUAGES.map(([name]) => name);

/** without accents and capitals */
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** "English (US)", "CR_English", "en-US", "Español (Latinoamérica)"...; null when the label doesn't say */
export const subtitleLanguage = (label: string): string | null => {
  const words = plain(label).split(/[^\p{L}]+/u).filter(Boolean);
  const text = ` ${words.join(' ')} `;
  const named = LANGUAGES.find(([name, , others = []]) =>
    [name, ...others].map(plain).some((word) =>
      // 简体中文 has no spaces to go by
      /^[a-z ]+$/.test(word) ? text.includes(` ${word} `) : text.includes(word),
    ),
  );
  return (named ?? LANGUAGES.find(([, codes]) => codes.includes(words[0])))?.[0] ?? null;
};

/** null: all of them; an empty list: none */
export type SubtitleChoice = string[] | null;

export const getDownloadSubtitles = (): SubtitleChoice => {
  const saved = STORE.get(KEY, null);
  return Array.isArray(saved) ? saved.filter((name) => SUBTITLE_LANGUAGES.includes(name)) : null;
};
export const setDownloadSubtitles = (choice: SubtitleChoice) => STORE.set(KEY, choice);

export const subtitleChoiceText = (choice: SubtitleChoice) => {
  if (!choice) return 'All';
  if (!choice.length) return 'None';
  return choice.length <= 2 ? choice.join(', ') : `${choice.length} languages`;
};
