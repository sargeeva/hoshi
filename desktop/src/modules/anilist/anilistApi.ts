import axios from 'axios';
import { app } from 'electron';
import Store from 'electron-store';

import {
  AnimeData,
  CurrentListAnime,
  ListAnimeData,
  MostPopularAnime,
  TrendingAnime,
} from '../../types/anilistAPITypes';
import { AiringPage, AiringSchedule, Media, MediaListStatus} from '../../types/anilistGraphQLTypes';
import { getClientData } from '../anilistClient';
import { adultQueryFilter } from '../adultContent';
import isAppImage from '../packaging/isAppImage';
import { getOptions, makeRequest } from '../requests';

const STORE: any = new Store();
const PAGES: number = 20;
const METHOD: string = 'POST';
const GRAPH_QL_URL: string = 'https://graphql.anilist.co';
const HEADERS: Object = {
  'Content-Type': 'application/json',
  Accept: 'application/json',
};
const RECOMMEND_DATA: string = `
        recommendations(sort:RATING_DESC) {
          nodes {
            id
            rating
            mediaRecommendation {
              id
              idMal
              type
              title {
                  romaji
                  english
                  native
                  userPreferred
              }
              format
              status
              description
              startDate {
                  year
                  month
                  day
              }
              endDate {
                  year
                  month
                  day
              }
              season
              seasonYear
              episodes
              duration
              coverImage {
                  large
                  extraLarge
                  color
              }
              bannerImage
              genres
              synonyms
              averageScore
              meanScore
              popularity
              favourites
              isAdult
              nextAiringEpisode {
                  id
                  timeUntilAiring
                  episode
                  airingAt
              }
              mediaListEntry {
                  id
                  mediaId
                  status
                  score(format:POINT_10)
                  progress
              }
              siteUrl
              trailer {
                  id
                  site
                  thumbnail
              }
            }
          }
        }`
/**
 * Just what an anime card (poster grid) needs. Much smaller than MEDIA_DATA
 * (~140 KB instead of ~3.3 MB for 50 results); the full details are fetched
 * when a card is opened (see AnimeEntry). Cards with this data have no
 * `relations` field, which is how AnimeEntry knows to fetch the rest.
 */
export const CARD_DATA: string = `
        id
        idMal
        type
        title {
            romaji
            english
            native
            userPreferred
        }
        format
        status
        startDate {
            year
            month
            day
        }
        season
        seasonYear
        episodes
        duration
        coverImage {
            large
            extraLarge
            color
        }
        bannerImage
        genres
        synonyms
        averageScore
        meanScore
        popularity
        isAdult
        nextAiringEpisode {
            id
            timeUntilAiring
            episode
            airingAt
        }
        mediaListEntry {
            id
            mediaId
            status
            score(format:POINT_10)
            progress
        }
        tags {
            name
            rank
            isAdult
        }
`;

export const MEDIA_DATA: string = `
        id
        idMal
        type
        title {
            romaji
            english
            native
            userPreferred
        }
        format
        status
        description
        startDate {
            year
            month
            day
        }
        endDate {
            year
            month
            day
        }
        season
        seasonYear
        episodes
        duration
        coverImage {
            large
            extraLarge
            color
        }
        bannerImage
        genres
        synonyms
        tags {
            name
            rank
            isAdult
        }
        averageScore
        meanScore
        popularity
        favourites
        isAdult
        nextAiringEpisode {
            id
            timeUntilAiring
            episode
            airingAt
        }
        airingSchedule {
          edges {
            node {
              episode
            }
          }
        }
        mediaListEntry {
            id
            mediaId
            status
            score(format:POINT_10)
            progress
        }
        siteUrl
        trailer {
            id
            site
            thumbnail
        }
        relations {
          edges {
            id
            relationType(version: 2)
            node {
              id
              idMal
              type
              title {
                  romaji
                  english
                  native
                  userPreferred
              }
              format
              status
              description
              startDate {
                  year
                  month
                  day
              }
              endDate {
                  year
                  month
                  day
              }
              season
              seasonYear
              episodes
              duration
              coverImage {
                  large
                  extraLarge
                  color
              }
              bannerImage
              genres
              synonyms
              averageScore
              meanScore
              popularity
              favourites
              isAdult
              nextAiringEpisode {
                  id
                  timeUntilAiring
                  episode
              }
              airingSchedule {
                edges {
                  node {
                    episode
                  }
                }
              }
              mediaListEntry {
                  id
                  mediaId
                  status
                  score(format:POINT_10)
                  progress
              }
              siteUrl
              trailer {
                  id
                  site
                  thumbnail
              }
            }
          }
        }
        ${RECOMMEND_DATA}
    `;

const filterAdultMedia = (media?: Media) =>
  media && !media.isAdult;

/**
 * Retrieves the access token for the api
 *
 * @param {*} code
 * @returns access token
 */
export const getAccessToken = async (code: string): Promise<string> => {
  const url = 'https://anilist.co/api/v2/oauth/token';
  const CLIENT_DATA = getClientData();

  const data = {
    grant_type: 'authorization_code',
    client_id: CLIENT_DATA.clientId,
    client_secret: CLIENT_DATA.clientSecret,
    redirect_uri:
      isAppImage || !app.isPackaged
        ? 'https://anilist.co/api/v2/oauth/pin'
        : CLIENT_DATA.redirectUri,
    code: code,
  };

  const respData = await makeRequest(METHOD, url, HEADERS, data);
  return respData.access_token;
};

/**
 * Gets the anilist viewer (user) id
 *
 * @returns viewer id
 */
export const getViewerId = async (): Promise<number> => {
  var query = `
          query {
              Viewer {
                  id
              }
          }
      `;

  var headers = {
    Authorization: 'Bearer ' + STORE.get('access_token'),
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  return respData.data.Viewer.id;
};

/**
 * Gets the viewer (user) info
 *
 * @param {*} viewerId
 * @returns object with viewer info
 */
export const getViewerInfo = async (viewerId: number | null) => {
  var query = `
          query($userId : Int) {
              User(id: $userId, sort: ID) {
                  id
                  name
                  avatar {
                      medium
                  }
                  options {
                    displayAdultContent
                  }
              }
          }
      `;

  var headers = {
    Authorization: 'Bearer ' + STORE.get('access_token'),
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  var variables = {
    userId: viewerId,
  };

  const options = getOptions(query, variables);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  return respData.data.User;
};

/**
 * Gets viewer lists (current, completed...)
 *
 * @param {*} viewerId
 * @param {*} statuses
 * @returns object with anime entries
 */
export const getViewerLists = async (
  viewerId: number,
  ...statuses: MediaListStatus[]
): Promise<CurrentListAnime> => {
  var query = `
          query($userId : Int, $statuses: [MediaListStatus]) {
              MediaListCollection(userId : $userId, type: ANIME, status_in: $statuses, sort: UPDATED_TIME_DESC) {
                  lists {
                      isCustomList
                      name
                      status
                      entries {
                          id
                          mediaId
                          progress
                          updatedAt
                          media {
                              ${MEDIA_DATA}
                          }
                      }
                  }
              }
          }
      `;

  var headers = {
    Authorization: 'Bearer ' + STORE.get('access_token'),
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  var variables = {
    userId: viewerId,
    statuses: statuses
  };

  const options = getOptions(query, variables);

  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  const lists = respData.data.MediaListCollection.lists.length === 0
  ? []
  : (respData.data.MediaListCollection.lists as Array<any>);

  // AniList's dates are in seconds
  return lists
    .map(value => value.entries)
    .flat()
    .map((entry: any) => ({ ...entry, updatedAt: (entry.updatedAt ?? 0) * 1000 || undefined }));
};

/**
 * Gets a viewer list (current, completed...)
 *
 * @param {*} viewerId
 * @param {*} status
 * @returns object with anime entries
 */
export const getViewerList = async (
  viewerId: number,
  status: MediaListStatus,
): Promise<CurrentListAnime> => {
  var query = `
          query($userId : Int) {
              MediaListCollection(userId : $userId, type: ANIME, status : ${status}, sort: UPDATED_TIME_DESC) {
                  lists {
                      isCustomList
                      name
                      entries {
                          id
                          mediaId
                          progress
                          media {
                              ${MEDIA_DATA}
                          }
                      }
                  }
              }
          }
      `;

  var headers = {
    Authorization: 'Bearer ' + STORE.get('access_token'),
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  var variables = {
    userId: viewerId,
  };

  const options = getOptions(query, variables);

  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  return respData.data.MediaListCollection.lists.length === 0
    ? []
    : respData.data.MediaListCollection.lists[0].entries;
};

/** how many anime the viewer has in each list status (one small request) */
export const getViewerListCounts = async (
  viewerId: number,
): Promise<Partial<Record<MediaListStatus, number>>> => {
  const query = `
          query($userId: Int) {
              User(id: $userId) {
                  statistics { anime { statuses { status count } } }
              }
          }
      `;
  const headers = {
    Authorization: 'Bearer ' + STORE.get('access_token'),
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, getOptions(query, { userId: viewerId }));
  const counts: Partial<Record<MediaListStatus, number>> = {};
  (respData?.data?.User?.statistics?.anime?.statuses ?? []).forEach((s: { status: MediaListStatus; count: number }) => {
    counts[s.status] = s.count;
  });
  return counts;
};

// NOT WORKING
export const getFollowingUsers = async (viewerId: any) => {
  var query = `
          query($userId : Int) {
              User(id: $userId, sort: ID) {
                  id
                  name
                  avatar {
                      large
                  }
              }
          }
      `;

  var headers = {
    Authorization: 'Bearer ' + STORE.get('access_token'),
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  var variables = {
    userId: viewerId,
  };

  const options = getOptions(query, variables);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);
};

const sanitizeString = (input: string) => JSON.stringify(input).slice(1, -1).replace(/[{};`\\"'\!]/g, '');

/**
 * Gets a list of anime from a list of titles.
 *
 * @param titles
 * @returns anime list
 */
export const getAnimesFromTitles = async (titles: string[]) => {
  let query_variables: string[] = [];
  let variables: { [key: string]: string } = {};
  let search_text: string[] = [];

  const results: ListAnimeData[] = [];
  const headers: any = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
  };

  for (let index = 0; index < titles.length; index++) {
      const value = titles[index];
      const id: string = `anime${query_variables.length}`;

      query_variables.push(`$${id}: String`);
      search_text.push(`    ${id}: Media(search: $${id}, type: ANIME) { ${MEDIA_DATA} }`);
      variables[id] = sanitizeString(value).replaceAll('Part', '');

      if (query_variables.length > 2 || index === titles.length - 1) {
          const query = `
              query(${query_variables.join(", ")}) {
              ${search_text.join("\n")}
              }
          `;
          try {
            const options = getOptions(query, variables);
            const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

            for (let i = 0; i < query_variables.length; i++) {
                const id = `anime${i}`;
                results.push({
                    id: null,
                    mediaId: null,
                    progress: null,
                    media: respData.data[id],
                });
            }
          } catch (error) {
            console.log('Batch search error:', error);
          }

          query_variables = [];
          variables = {};
          search_text = [];
      }
  }

  return results;
};


/**
 * Gets the info from an anime
 *
 * @param {*} animeId
 * @returns object with anime info
 */
export const getAnimeInfo = (animeId: any): Promise<Media> => {
  const running = infoPending.get(animeId);
  if (running) return running;
  const job = fetchAnimeInfo(animeId).finally(() => infoPending.delete(animeId));
  infoPending.set(animeId, job);
  return job;
};

const infoPending = new Map<any, Promise<Media>>();

const fetchAnimeInfo = async (animeId: any): Promise<Media> => {
  var query = `
          query($id: Int) {
              Media(id: $id, type: ANIME) {
                  ${MEDIA_DATA}
                  ${EXTRAS_DATA}
              }
          }
      `;

      var headers: {[key: string]: string} = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };

      if (STORE.has('access_token'))
        headers.Authorization = 'Bearer ' + STORE.get('access_token');

      var variables = {
        id: animeId,
      };

      const options = getOptions(query, variables);
      const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  const media = respData.data.Media;
  if (media) {
    // the info page's studios and tags came along
    extrasCache.set(media.id, toExtras(media));
    delete media.studios;
  }
  return media as Media;
};

/**
 * get aired anime
 *
 * @param viewerId
 * @param airingAt
 * @returns a list of aired anime
 */

export const getAiredAnime = async (
  viewerId: number | null,
  amount: number = PAGES,
  timeOffset: number = 43200,
  airingAt: number = Date.now() / 1000,
  page: number = 1,
) => {
  airingAt = Math.floor(airingAt);
  const airingAfter = Math.floor(airingAt - timeOffset);

  const query = `
  query {
    Page(page: ${page}, perPage: ${amount}) {
      pageInfo {
        hasNextPage
      },
      airingSchedules(airingAt_greater: ${airingAfter}, airingAt_lesser: ${airingAt}) {
        episode,
        timeUntilAiring,
        airingAt,
        media {
          ${MEDIA_DATA}
        }
      }
    }
  }`;

  if (viewerId) {
    var headers: any = {
      Authorization: 'Bearer ' + STORE.get('access_token'),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  } else {
    var headers: any = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);
  const pageData = respData.data.Page as AiringPage;

  pageData.airingSchedules = pageData.airingSchedules.reverse();

  const adultContent = STORE.get('adult_content') as boolean;
  if (!adultContent)
    pageData.airingSchedules = pageData.airingSchedules.filter((value) => filterAdultMedia(value.media));

  return pageData
};

/**
 * gets airing schedule
 *
 * @param viewerId
 * @returns
 */

export const getAiringSchedule = async (
  viewerId: number | null,
  airingAt: number = Math.floor(Date.now() / 1000)
) => {
  const query = `
  query {
    Page(page: 1, perPage: ${PAGES}) {
      pageInfo {
        hasNextPage
      },
      airingSchedules(airingAt_greater: ${airingAt}) {
        episode,
        timeUntilAiring,
        airingAt,
        media {
          ${MEDIA_DATA}
        }
      }
    }
  }`;

  if (viewerId) {
    var headers: any = {
      Authorization: 'Bearer ' + STORE.get('access_token'),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  } else {
    var headers: any = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);
  const pageData = respData.data.Page as AiringPage;

  const adultContent = STORE.get('adult_content') as boolean;
  if (!adultContent)
    pageData.airingSchedules = pageData.airingSchedules.filter((value) => filterAdultMedia(value.media));

  return pageData.airingSchedules as AiringSchedule[];
};

/**
 * Gets the current trending animes on anilist
 * pass viewerId to make an authenticated request
 *
 * @param {*} viewerId
 * @returns object with trending animes
 */
export const getTrendingAnime = async (
  viewerId: number | null,
): Promise<TrendingAnime> => {
  var query = `
      {
          Page(page: 1, perPage: ${PAGES}) {
              pageInfo {
                  total
                  currentPage
                  hasNextPage
              }
              media(sort: TRENDING_DESC, type: ANIME${adultQueryFilter()}) {
                  ${MEDIA_DATA}
              }
          }
      }
      `;

  if (viewerId) {
    var headers: any = {
      Authorization: 'Bearer ' + STORE.get('access_token'),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  } else {
    var headers: any = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);
  return respData.data.Page;
};

/**
 * Gets anime that are airing right now (TV / web series), most popular first
 *
 * @returns object with currently airing anime
 */
export const getCurrentlyAiringAnime = async (
  viewerId: number | null,
): Promise<MostPopularAnime> => {
  var query = `
      {
          Page(page: 1, perPage: ${PAGES}) {
              pageInfo {
                  total
                  currentPage
                  hasNextPage
              }
              media(status: RELEASING, type: ANIME, format_in: [TV, TV_SHORT, ONA], sort: POPULARITY_DESC${adultQueryFilter()}) {
                  ${MEDIA_DATA}
              }
          }
      }
      `;

  var headers: any = viewerId
    ? {
        Authorization: 'Bearer ' + STORE.get('access_token'),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      }
    : {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  return respData.data.Page;
};

/**
 * Gets the current most popular animes on anilist
 * pass viewerId to make an authenticated request
 *
 * @param {*} viewerId
 * @returns object with most popular animes
 */
export const getMostPopularAnime = async (
  viewerId: number | null,
): Promise<MostPopularAnime> => {
  var query = `
      {
          Page(page: 1, perPage: ${PAGES}) {
              pageInfo {
                  total
                  currentPage
                  hasNextPage
              }
              media(sort: POPULARITY_DESC, type: ANIME${adultQueryFilter()}) {
                  ${MEDIA_DATA}
              }
          }
      }
      `;

  if (viewerId) {
    var headers: any = {
      Authorization: 'Bearer ' + STORE.get('access_token'),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  } else {
    var headers: any = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  return respData.data.Page;
};

/**
 * Gets the next anime releases
 *
 * @returns object with next anime releases
 */
export const getNextReleases = async (viewerId: number | null) => {
  var query = `
      {
          Page(page: 1, perPage: ${PAGES}) {
              pageInfo {
                  total
                  currentPage
                  hasNextPage
              }
              media(status: NOT_YET_RELEASED, sort: POPULARITY_DESC, type: ANIME${adultQueryFilter()}) {
                  ${MEDIA_DATA}
              }
          }
      }
      `;

  if (viewerId) {
    var headers: any = {
      Authorization: 'Bearer ' + STORE.get('access_token'),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  } else {
    var headers: any = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  return respData.data.Page;
};

export interface FoundStudio extends StudioRef {
  isAnimationStudio: boolean;
}

const studioSearchCache = new Map<string, FoundStudio[]>();

/** studios and producers by name; without a name, the most liked ones */
export const searchStudios = async (name: string): Promise<FoundStudio[]> => {
  const key = name.toLowerCase();
  const cached = studioSearchCache.get(key);
  if (cached) return cached;
  const respData = await makeRequest(
    METHOD,
    GRAPH_QL_URL,
    { 'Content-Type': 'application/json', Accept: 'application/json' },
    getOptions(
      `query($search: String, $sort: [StudioSort]) {
        Page(perPage: 30) { studios(search: $search, sort: $sort) { id name isAnimationStudio } }
      }`,
      name ? { search: name, sort: ['SEARCH_MATCH'] } : { sort: ['FAVOURITES_DESC'] },
    ),
  );
  const list: FoundStudio[] | undefined = respData?.data?.Page?.studios;
  if (!list) throw new Error('AniList did not return studios');
  // the exact name first, then names starting with it (the rest keep AniList's order)
  const rank = (studio: FoundStudio) => {
    const text = studio.name.toLowerCase();
    if (text === key) return 0;
    return text.startsWith(key) ? 1 : 2;
  };
  if (key) list.sort((a, b) => rank(a) - rank(b));
  studioSearchCache.set(key, list);
  return list;
};

const studioAnimeCache = new Map<string, Promise<number[]>>();

/**
 * Ids of everything a studio made (mainOnly: as the animation studio), most
 * popular first. AniList's search can't filter by studio, so Search looks
 * these up and passes them as id_in. AniList allows 25 per list and 8 lists
 * per request.
 */
export const getStudioAnimeIds = (studioId: number, mainOnly: boolean): Promise<number[]> => {
  const key = `${studioId}-${mainOnly}`;
  const cached = studioAnimeCache.get(key);
  if (cached) return cached;
  const load = async () => {
    const ids: number[] = [];
    for (let first = 1; first <= 33; first += 8) {
      const lists = Array.from(
        { length: 8 },
        (_, i) =>
          `p${i}: media(sort: POPULARITY_DESC, page: ${first + i}, perPage: 25${mainOnly ? ', isMain: true' : ''}) { pageInfo { hasNextPage } nodes { id } }`,
      ).join('\n');
      const respData = await makeRequest(
        METHOD,
        GRAPH_QL_URL,
        { 'Content-Type': 'application/json', Accept: 'application/json' },
        getOptions(`query($id: Int) { Studio(id: $id) { ${lists} } }`, { id: studioId }),
      );
      const studio = respData?.data?.Studio;
      if (!studio) throw new Error('AniList did not return this studio');
      for (let i = 0; i < 8; i += 1)
        ids.push(...(studio[`p${i}`]?.nodes ?? []).map((node: any) => node.id));
      if (!studio.p7?.pageInfo?.hasNextPage) break;
    }
    return [...new Set(ids)];
  };
  const result = load();
  studioAnimeCache.set(key, result);
  result.catch(() => studioAnimeCache.delete(key));
  return result;
};

/**
 * Gets searched anime with filters
 *
 * @param {*} args
 * @returns object with the searched filtered anime
 */
export const searchFilteredAnime = async (
  args: string,
  viewerId: number | null,
  page: number = 1
): Promise<AnimeData> => {
  var query = `
      {
          Page(page: ${page}, perPage: 50) {
              pageInfo {
                  total
                  currentPage
                  hasNextPage
              }
              media(${args}) {
                  ${CARD_DATA}
              }
          }
      }
      `;

  if (viewerId) {
    var headers: any = {
      Authorization: 'Bearer ' + STORE.get('access_token'),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  } else {
    var headers: any = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  return respData.data.Page;
};

/**
 * Gets the next anime releases
 *
 * @returns object with next anime releases
 */
export const releasingAnimes = async () => {
  var query = `
      {
          Page(page: 1, perPage: ${PAGES}) {
              pageInfo {
                  total
                  currentPage
                  hasNextPage
              }
              media(status: RELEASING, sort: POPULARITY_DESC, type: ANIME${adultQueryFilter()}) {
                  ${MEDIA_DATA}
              }
          }
      }
      `;

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, HEADERS, options);

  return respData.data.Page;
};

/**
 * Gets the current trending animes filtered by a genre
 * pass viewerId to make an authenticated request
 *
 * @param {*} genre
 * @param {*} viewerId
 * @returns object with animes entries filtered by genre
 */
export const getAnimesByGenre = async (genre: any, viewerId: number | null) => {
  var query = `
      {
          Page(page: 1, perPage: ${PAGES}) {
              pageInfo {
                  total
                  currentPage
                  hasNextPage
              }
              media(genre: "${genre}", sort: TRENDING_DESC, type: ANIME${adultQueryFilter()}) {
                  ${MEDIA_DATA}
              }
          }
      }
      `;

  if (viewerId) {
    var headers: any = {
      Authorization: 'Bearer ' + STORE.get('access_token'),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  } else {
    var headers: any = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  return respData.data.Page;
};

/**
 * Gets anime entries from a search query
 *
 * @param {*} input
 * @returns object with searched animes
 */
export const getSearchedAnimes = async (input: any) => {
  var query = `
      {
          Page(page: 1, perPage: ${PAGES}) {
              pageInfo {
                  total
                  currentPage
                  lastPage
                  hasNextPage
                  perPage
              }
              media(search: "${input}", type: ANIME, sort: SEARCH_MATCH${adultQueryFilter()}) {
                  ${MEDIA_DATA}
              }
          }
      }
      `;

  const options = getOptions(query);
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, HEADERS, options);

  return respData.data.Page.media;
};

/* MUTATIONS */

/**
 * Updates a media entry list
 *
 * @param mediaId
 * @param status
 * @param scoreRaw
 * @param progress
 * @returns media list entry id
 */
/** same event as the local list's (localList.ts), for AniList accounts */
const listChanged = (detail: { mediaId?: number; entryId?: number; status?: string | null }) => {
  try {
    window.dispatchEvent(new CustomEvent('list-changed', { detail }));
  } catch {
    /* not in a window */
  }
};

export const updateAnimeFromList = async (
  mediaId: any,
  status?: any,
  scoreRaw?: any,
  progress?: any,
): Promise<number | null> => {
  try {
    var query = `
          mutation($mediaId: Int${progress ? ', $progress: Int' : ''}${scoreRaw ? ', $scoreRaw: Int' : ''}${status ? ', $status: MediaListStatus' : ''}) {
              SaveMediaListEntry(mediaId: $mediaId${progress ? ', progress: $progress' : ''}${scoreRaw ? ', scoreRaw: $scoreRaw' : ''}${status ? ', status: $status' : ''}) {
                  id
              }
          }
      `;

    var headers = {
      Authorization: 'Bearer ' + STORE.get('access_token'),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };

    var variables: any = {
      mediaId: mediaId,
    };

    if (status !== undefined) variables.status = status;
    if (scoreRaw !== undefined) variables.scoreRaw = scoreRaw;
    if (progress !== undefined) variables.progress = progress;

    const options = getOptions(query, variables);
    const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

    console.log(
      `Anime list updated (status: ${status},score: ${scoreRaw},progress: ${progress}) for list ${mediaId}`,
    );

    // status changes: open pages (Library) refresh (progress-only saves don't move cards)
    if (status !== undefined) listChanged({ mediaId, status });
    return respData.data.SaveMediaListEntry.id;
  } catch (error) {
    console.log(error);
    return null;
  }
};

export const deleteAnimeFromList = async (id: any): Promise<boolean> => {
  try {
    var query = `
          mutation($id: Int){
              DeleteMediaListEntry(id: $id){
                  deleted
              }
          }
      `;

    console.log('delte: ', id);

    var headers = {
      Authorization: 'Bearer ' + STORE.get('access_token'),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };

    var variables = {
      id: id,
    };

    const options = getOptions(query, variables);
    const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, options);
    listChanged({ entryId: id, status: null });
    return respData
  } catch (error) {
    console.log(error);
    return false;
  }
};

/**
 * Updates the progress of an anime on list
 *
 * @param {*} mediaId
 * @param {*} progress
 */
export const updateAnimeProgress = async (
  mediaId: number,
  progress: number,
) => {
  var query = `
          mutation($mediaId: Int, $progress: Int) {
              SaveMediaListEntry(mediaId: $mediaId, progress: $progress) {
                  id
                  progress
              }
          }
      `;

  var headers = {
    Authorization: 'Bearer ' + STORE.get('access_token'),
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  var variables = {
    mediaId: mediaId,
    progress: progress,
  };

  const options = getOptions(query, variables);
  await makeRequest(METHOD, GRAPH_QL_URL, headers, options);

  console.log(`Progress updated (${progress}) for anime ${mediaId}`);
};

/* --------------------------- release calendar --------------------------- */

export interface CalendarEpisode {
  id: number;
  episode: number;
  airingAt: number; // unix seconds
  media: Media;
}

export interface AiringRangeProgress {
  episodes: CalendarEpisode[];
  /** seconds AniList asked us to wait (rate limit), 0 when not waiting */
  waiting: number;
}

/**
 * Every episode airing between two times (unix seconds), oldest first.
 * Pages through AniList 50 at a time with a time limit per request, waits
 * (and reports it) when AniList rate-limits, and stops when cancelled.
 */
export const getAiringRange = async (
  start: number,
  end: number,
  onProgress?: (progress: AiringRangeProgress) => void,
  isCancelled: () => boolean = () => false,
): Promise<CalendarEpisode[]> => {
  const query = `
    query ($start: Int, $end: Int, $page: Int) {
      Page(page: $page, perPage: 50) {
        pageInfo { hasNextPage }
        airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
          id
          episode
          airingAt
          media { ${CARD_DATA} }
        }
      }
    }`;
  const headers: { [key: string]: string } = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (STORE.get('logged') && STORE.get('access_token'))
    headers.Authorization = 'Bearer ' + STORE.get('access_token');

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const all: CalendarEpisode[] = [];
  let page = 1;
  let failures = 0;
  while (page <= 40) {
    if (isCancelled()) throw new Error('cancelled');
    let response: any;
    try {
      // eslint-disable-next-line no-await-in-loop
      response = await axios.post(
        GRAPH_QL_URL,
        { query, variables: { start: Math.floor(start) - 1, end: Math.floor(end), page } },
        { headers, timeout: 15000, validateStatus: () => true },
      );
    } catch (error) {
      // timeout / network: retry this page a couple of times
      failures += 1;
      if (failures > 2) throw error;
      // eslint-disable-next-line no-await-in-loop
      await sleep(1500);
      continue;
    }
    if (response.status === 429) {
      let wait = Math.min(Math.max(Number(response.headers?.['retry-after']) || 30, 2), 65);
      while (wait > 0) {
        if (isCancelled()) throw new Error('cancelled');
        onProgress?.({ episodes: all, waiting: wait });
        // eslint-disable-next-line no-await-in-loop
        await sleep(1000);
        wait -= 1;
      }
      continue;
    }
    if (response.status < 200 || response.status >= 300)
      throw new Error(`AniList answered HTTP ${response.status}`);
    failures = 0;
    const pageData = response.data?.data?.Page;
    all.push(...(pageData?.airingSchedules ?? []).filter((s: any) => s?.media));
    onProgress?.({ episodes: [...all], waiting: 0 });
    if (!pageData?.pageInfo?.hasNextPage) break;
    page += 1;
  }
  return all;
};

export interface StudioRef {
  id: number;
  name: string;
}

export interface AnimeExtras {
  studios: StudioRef[];
  producers: StudioRef[];
  /** country code: JP, CN, KR... */
  country: string;
  /** best-ranked first, spoiler tags left out */
  tags: { name: string; rank: number; isAdult: boolean }[];
}

const extrasCache = new Map<number, AnimeExtras>();

const EXTRAS_DATA = `
        countryOfOrigin
        studios { edges { isMain node { id name } } }
        tags { name rank isAdult isMediaSpoiler isGeneralSpoiler }
`;

const toExtras = (media: any): AnimeExtras => {
  const edges: any[] = media.studios?.edges ?? [];
  const unique = (list: any[]): StudioRef[] => [
    ...new Map(list.filter((s) => s?.id && s.name).map((s) => [s.name, { id: s.id, name: s.name }])).values(),
  ];
  return {
    studios: unique(edges.filter((e) => e.isMain).map((e) => e.node)),
    producers: unique(edges.filter((e) => !e.isMain).map((e) => e.node)),
    country: media.countryOfOrigin ?? '',
    tags: (media.tags ?? [])
      .filter((t: any) => !t.isMediaSpoiler && !t.isGeneralSpoiler)
      .sort((a: any, b: any) => (b.rank ?? 0) - (a.rank ?? 0))
      .map((t: any) => ({ name: t.name, rank: t.rank ?? 0, isAdult: !!t.isAdult })),
  };
};

/** studios (main = animation studio, the rest = producers) and tags with
 *  spoiler flags, for the info page. Small separate query, cached. */
export const getAnimeExtras = async (animeId: number): Promise<AnimeExtras> => {
  // the full details are on their way: they bring these along
  await infoPending.get(animeId)?.catch(() => {});
  const cached = extrasCache.get(animeId);
  if (cached) return cached;
  const query = `query($id: Int) { Media(id: $id, type: ANIME) { ${EXTRAS_DATA} } }`;
  const headers: { [key: string]: string } = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (STORE.has('access_token')) headers.Authorization = 'Bearer ' + STORE.get('access_token');
  const respData = await makeRequest(METHOD, GRAPH_QL_URL, headers, getOptions(query, { id: animeId }));
  const extras = toExtras(respData?.data?.Media ?? {});
  extrasCache.set(animeId, extras);
  return extras;
};
