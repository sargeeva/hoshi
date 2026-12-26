import axios from 'axios';

import { UPDATE_REPO } from './updateRepo';

/** what changed in each version: the notes of the releases on GitHub */
export interface VersionNotes {
  version: string;
  name: string;
  date: number;
  notes: string;
}

const KEEP = 60 * 60 * 1000;
let saved: { at: number; list: VersionNotes[] } | null = null;

export const getChangelog = async (): Promise<VersionNotes[]> => {
  if (saved && Date.now() - saved.at < KEEP) return saved.list;
  const { data } = await axios.get(`https://api.github.com/repos/${UPDATE_REPO}/releases?per_page=100`, { timeout: 20000 });
  const list = (Array.isArray(data) ? data : [])
    .filter((release: any) => !release.draft)
    .map((release: any) => ({
      version: String(release.tag_name ?? '').replace(/^v/i, ''),
      name: String(release.name || release.tag_name || ''),
      date: Date.parse(release.published_at) || 0,
      notes: String(release.body ?? '').trim(),
    }))
    .sort((a, b) => b.date - a.date);
  saved = { at: Date.now(), list };
  return list;
};
