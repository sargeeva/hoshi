export const GENRES = [
  { value: '', label: 'Any' },
  { value: 'Action', label: 'Action' },
  { value: 'Adventure', label: 'Adventure' },
  { value: 'Comedy', label: 'Comedy' },
  { value: 'Drama', label: 'Drama' },
  { value: 'Ecchi', label: 'Ecchi' }, // Note: Consider filtering based on user preferences due to mature content
  { value: 'Fantasy', label: 'Fantasy' },
  { value: 'Horror', label: 'Horror' },
  { value: 'Mahou Shoujo', label: 'Mahou Shoujo' }, // Magical Girl
  { value: 'Mecha', label: 'Mecha' }, // Giant robots
  { value: 'Music', label: 'Music' },
  { value: 'Mystery', label: 'Mystery' }, // Misspelled in previous response
  { value: 'Psychological', label: 'Psychological' },
  { value: 'Romance', label: 'Romance' },
  { value: 'Sci-Fi', label: 'Sci-Fi' },
  { value: 'Slice of Life', label: 'Slice of Life' },
  { value: 'Sports', label: 'Sports' },
  { value: 'Supernatural', label: 'Supernatural' },
  { value: 'Thriller', label: 'Thriller' },
];

export const SEASONS = [
  { value: '', label: 'Any' },
  { value: 'WINTER', label: 'Winter' },
  { value: 'SPRING', label: 'Spring' },
  { value: 'SUMMER', label: 'Summer' },
  { value: 'FALL', label: 'Fall' },
];

export const FORMATS = [
  { value: '', label: 'Any' },
  { value: 'TV', label: 'TV Show' },
  { value: 'TV_SHORT', label: 'TV Short' },
  { value: 'MOVIE', label: 'Movie' },
  { value: 'SPECIAL', label: 'Special' },
  { value: 'OVA', label: 'OVA' },
  { value: 'ONA', label: 'ONA' },
  { value: 'MUSIC', label: 'Music' },
  // not an AniList format: searches the Hentai genre (18+ only, see Tab3)
  { value: 'HENTAI', label: 'Hentai' },
];

export const RELEASE_STATUSES = [
  { value: '', label: 'Any' },
  { value: 'RELEASING', label: 'Releasing' },
  { value: 'FINISHED', label: 'Finished' },
  { value: 'NOT_YET_RELEASED', label: 'Not Yet Released' },
  { value: 'HIATUS', label: 'On Hiatus' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export const SORTS = [
  { value: '', label: 'Any' },
  { value: 'START_DATE_DESC', label: 'Release Date' },
  { value: 'SCORE_DESC', label: 'Score' },
  { value: 'POPULARITY_DESC', label: 'Popularity' },
  { value: 'TRENDING_DESC', label: 'Trending' },
];

/** where anime comes from (AniList's countryOfOrigin) */
export const COUNTRIES = [
  { value: 'JP', label: 'Japan' },
  { value: 'CN', label: 'China' },
  { value: 'KR', label: 'South Korea' },
  { value: 'TW', label: 'Taiwan' },
];

export const countryName = (code: string) => {
  const known = COUNTRIES.find((country) => country.value === code);
  if (known) return known.label;
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
};
