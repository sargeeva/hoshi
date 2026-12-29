import { continueWatching } from '../modules/continueWatching';
import { startDownloads } from '../modules/downloads';
import { installDragScroll } from '../modules/dragScroll';
import { installFullTitles } from '../modules/fullTitle';
import '..//styles/components.css';
import { mirrorActive, startListMirror, usesLocalList } from '../modules/listMirror';
import '../styles/animations.css';
import '../styles/style.css';
import 'react-loading-skeleton/dist/skeleton.css';

import { ipcRenderer, IpcRendererEvent } from 'electron';
import Store from 'electron-store';
import { createContext, useEffect, useState, useRef } from 'react';
import { SkeletonTheme } from 'react-loading-skeleton';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';

import {
  getAnimeInfo,
  getMostPopularAnime,
  getCurrentlyAiringAnime,
  getTrendingAnime,
  getViewerId,
  getViewerInfo,
  getViewerList,
  getViewerLists,
} from '../modules/anilist/anilistApi';
import {
  getAnimeHistory,
  getHistoryEntries,
  setAnimeHistory,
} from '../modules/history';
import { withoutHentai } from '../modules/adultContent';
import { OS } from '../modules/os';
import { setDefaultStoreVariables } from '../modules/storeVariables';
import { animeDataToListAnimeData } from '../modules/utils';
import { ListAnimeData, UserInfo } from '../types/anilistAPITypes';
import UpdateNotice from './components/UpdateNotice';
import PlayerHost from './components/player/PlayerHost';
import Toasts from './components/Toasts';
import InfoPageHost from './components/modals/InfoPageHost';
import CardMenu from './components/CardMenu';
import MainNavbar from './MainNavbar';
import {
  getLocalEntry,
  getLocalListAnime,
  hasLocalList,
  listChangedAt,
} from '../modules/localList';
import Tab1 from './tabs/Tab1';
import Tab2 from './tabs/Tab2';
import Tab3 from './tabs/Tab3';
import { closeInfoPages } from '../modules/infoPage';
import { shrinkPlayer } from '../modules/playerSession';
import { watchForUpdates } from '../modules/updates';
import Tab4 from './tabs/Tab4';
import Tab5 from './tabs/Tab5';
import Tab6 from './tabs/Tab6';
import Tab7 from './tabs/Tab7';
import Tab8 from './tabs/Tab8';
import WindowControls from './WindowControls';

ipcRenderer.on('console-log', (event, toPrint) => {
  console.log(toPrint);
});

const STORE = new Store();
/** genre / tag links on info pages: go to Search with that filter */
const SearchLinkListener = () => {
  const navigate = useNavigate();
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent).detail ?? {};
      navigate('/tab3', { state: { ...detail, nonce: Date.now() } });
    };
    const openSettings = (event: Event) => {
      shrinkPlayer();
      closeInfoPages();
      navigate('/tab4', { state: { ...(event as CustomEvent).detail } });
    };
    window.addEventListener('open-search', open);
    window.addEventListener('open-settings', openSettings);
    return () => {
      window.removeEventListener('open-search', open);
      window.removeEventListener('open-settings', openSettings);
    };
  }, [navigate]);
  return null;
};

export const AuthContext = createContext<boolean>(false);
export const ViewerIdContext = createContext<number | null>(null);

installDragScroll();
installFullTitles();
watchForUpdates();
startDownloads();

export default function App() {
  const [logged] = useState<boolean>(STORE.get('logged') as boolean);
  const [viewerId, setViewerId] = useState<number | null>(null);
  const [hasHistory, setHasHistory] = useState<boolean>(false);
  const sectionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // tab1
  const [userInfo, setUserInfo] = useState<UserInfo>();
  const [currentListAnime, setCurrentListAnime] = useState<ListAnimeData[]>();
  const [trendingAnime, setTrendingAnime] = useState<ListAnimeData[]>();
  const [mostPopularAnime, setMostPopularAnime] = useState<ListAnimeData[]>();
  const [currentlyAiringAnime, setCurrentlyAiringAnime] =
    useState<ListAnimeData[]>();
  // const [nextReleasesAnime, setNextReleasesAnime] = useState<ListAnimeData[]>();
  const [recommendedAnime, setRecommendedAnime] = useState<ListAnimeData[]>();
  // tab2
  const [tab2Click, setTab2Click] = useState<boolean>(false);
  const [planningListAnime, setPlanningListAnimeListAnime] =
    useState<ListAnimeData[]>();

  const style = getComputedStyle(document.body);
  setDefaultStoreVariables();

  useEffect(() => {
    fetchTab1AnimeData();
  }, []);

  // local copy of the list (listMirror.ts): ready for the first time, or
  // changed (by us or pulled from AniList): refresh the home rows from it
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (!usesLocalList()) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        updateHistory().catch(() => {});
        setPlanningListAnimeListAnime(getLocalListAnime('PLANNING'));
      }, 300);
    };
    window.addEventListener('mirror-ready', refresh);
    window.addEventListener('list-changed', refresh);
    return () => {
      window.removeEventListener('mirror-ready', refresh);
      window.removeEventListener('list-changed', refresh);
      if (timer) clearTimeout(timer);
    };
  }, []);

  const updateRecommended = async (history: ListAnimeData[]) => {
    const animeData = history[Math.floor(Math.random() * (history.length - 1))];
    if (!animeData?.media) return; // nothing watched yet

    if (animeData.media.recommendations === undefined) {
      animeData.media = await getAnimeInfo(animeData.media.id);
      const entry = getAnimeHistory(animeData.media.id as number);
      if (entry) {
        entry.data = animeData;
        setAnimeHistory(entry);
      }
    }

    const recommendedList = animeData.media.recommendations?.nodes.map(
      (value) => {
        return {
          id: null,
          mediaId: null,
          progress: null,
          media: value.mediaRecommendation,
        } as ListAnimeData;
      },
    );

    recommendedList?.push(animeData);

    setRecommendedAnime(recommendedList);
  };

  const updateHistory = async () => {
    const entries = getHistoryEntries();
    const historyAvailable = Object.values(entries).length > 0;

    let result: ListAnimeData[] = [];

    if (logged && mirrorActive()) {
      // local copy of the AniList list
      result = withoutHentai(continueWatching(getLocalListAnime('CURRENT', 'REPEATING', 'PAUSED', 'COMPLETED')));
      setCurrentListAnime(result);
      updateRecommended(result);
      return;
    }

    if (!logged && hasLocalList()) {
      // imported list (no login): history items get their list progress
      const historyItems = Object.values(entries)
        .map((value) => value.data)
        .map((item) => {
          const local = getLocalEntry(item.media.id);
          return local
            ? {
                ...item,
                updatedAt: listChangedAt(local),
                progress: local.progress,
                media: {
                  ...item.media,
                  mediaListEntry: {
                    id: item.media.id as number,
                    mediaId: item.media.id as number,
                    status: local.status,
                    score: local.score,
                    progress: local.progress,
                  },
                },
              }
            : item;
        });
      const seen = new Set(historyItems.map((item) => item.media.id));
      result = [
        ...historyItems,
        ...getLocalListAnime('CURRENT', 'REPEATING', 'PAUSED').filter(
          (item) => !seen.has(item.media.id),
        ),
      ];
      setHasHistory(true);
      result = withoutHentai(continueWatching(result));
      setCurrentListAnime(result);
      updateRecommended(result);
      return;
    }

    if (logged) {
      const id = (viewerId as number) || (await getViewerId());
      result = await getViewerLists(id, 'CURRENT', 'REPEATING', 'PAUSED', 'COMPLETED');
      // the local copy got ready meanwhile: it's newer than this answer
      if (mirrorActive()) {
        result = withoutHentai(continueWatching(getLocalListAnime('CURRENT', 'REPEATING', 'PAUSED', 'COMPLETED')));
        setCurrentListAnime(result);
        updateRecommended(result);
        return;
      }
    } else if (historyAvailable) {
      setHasHistory(true);
      result = Object.values(entries)
        .map((value) => value.data);
      result = withoutHentai(continueWatching(result));
      setCurrentListAnime(result);
      updateRecommended(result);
      return;
    }

    if (result.length === 0 && historyAvailable) {
      setHasHistory(true);
      result = Object.values(entries)
        .map((value) => value.data);

      result = withoutHentai(continueWatching(result));
      setCurrentListAnime(result);
      updateRecommended(result);
      return;
    }

    result = withoutHentai(continueWatching(Object.values(result)));
    setCurrentListAnime(result);
    updateRecommended(result);
  };

  useEffect(() => {
    const updateSectionListener = async (
      event: IpcRendererEvent,
      ...sections: string[]
    ) => {
      if (!sections.includes('history')) return;
      // several in a row count as one, and the last one is never skipped
      if (sectionTimer.current) clearTimeout(sectionTimer.current);
      sectionTimer.current = setTimeout(() => {
        updateHistory().catch((error) => console.log('Continue watching error: ' + error));
      }, 400);
    };

    ipcRenderer.on('update-section', updateSectionListener);

    return () => {
      ipcRenderer.removeListener('update-section', updateSectionListener);
    };
  });

  const fetchTab1AnimeData = async () => {
    try {
      var id: number | null = null;

      if (logged) {
        id = await getViewerId();
        setViewerId(id);
        // keep the local copy of the list up to date (listMirror.ts)
        startListMirror(id);
        setUserInfo(await getViewerInfo(id));
      }

      updateHistory().catch((error) => {
        console.log('Continue watching error: ' + error);
        setCurrentListAnime([]);
      });

      if (STORE.get('light_mode') as boolean) {
        setTrendingAnime([]);
        setMostPopularAnime([]);
        setCurrentlyAiringAnime([]);
      } else {
        // loads on its own so a failure here never blocks the other rows
        getCurrentlyAiringAnime(id)
          .then((page) => setCurrentlyAiringAnime(animeDataToListAnimeData(page)))
          .catch((error) => {
            console.log('Currently airing error: ' + error);
            setCurrentlyAiringAnime([]);
          });
        setTrendingAnime(animeDataToListAnimeData(await getTrendingAnime(id)));
        setMostPopularAnime(
          animeDataToListAnimeData(await getMostPopularAnime(id)),
        );
      }
      // setNextReleasesAnime(animeDataToListAnimeData(await getNextReleases(id)));
    } catch (error) {
      console.log('Tab1 error: ' + error);
    }
  };

  const fetchTab2AnimeData = async () => {
    try {
      if (logged && mirrorActive()) {
        setPlanningListAnimeListAnime(getLocalListAnime('PLANNING'));
      } else if (viewerId) {
        const planning = await getViewerList(viewerId, 'PLANNING');
        // the local copy got ready meanwhile: it's newer than this answer
        setPlanningListAnimeListAnime(
          logged && mirrorActive() ? getLocalListAnime('PLANNING') : planning,
        );
      } else if (!logged && hasLocalList()) {
        setPlanningListAnimeListAnime(getLocalListAnime('PLANNING'));
      } else {
        // nothing to show: an empty row hides itself (undefined = loading)
        setPlanningListAnimeListAnime([]);
      }
    } catch (error) {
      console.log('Tab2 error: ' + error);
      setPlanningListAnimeListAnime([]);
    }
  };

  return (
    <AuthContext.Provider value={logged || hasHistory}>
      <ViewerIdContext.Provider value={viewerId}>
        <SkeletonTheme
          baseColor={style.getPropertyValue('--color-3')}
          highlightColor={style.getPropertyValue('--color-4')}
        >
          <UpdateNotice />
          <MemoryRouter>
            <SearchLinkListener />
            {!OS.isMac && (process as any).platform !== 'android' && <WindowControls />}
            <MainNavbar avatar={userInfo?.avatar?.medium} />
            <Routes>
              <Route
                path="/"
                element={
                  <Tab1
                    userInfo={userInfo}
                    currentListAnime={currentListAnime}
                    trendingAnime={trendingAnime}
                    mostPopularAnime={mostPopularAnime}
                    currentlyAiringAnime={currentlyAiringAnime}
                    // nextReleasesAnime={nextReleasesAnime}
                    recommendedAnime={recommendedAnime}
                  />
                }
              />
              {logged && (
                <Route
                  path="/tab2"
                  element={
                    <Tab2
                      currentListAnime={currentListAnime}
                      planningListAnime={planningListAnime}
                      // completedListAnime={completedListAnime}
                      // droppedListAnime={droppedListAnime}
                      // pausedListAnime={pausedListAnime}
                      // repeatingListAnime={RepeatingListAnime}
                      clicked={() => {
                        if (tab2Click) return;
                        setTab2Click(true);
                        fetchTab2AnimeData();
                      }}
                    />
                  }
                />
              )}
              {!logged && (
                <Route
                  path="/tab2"
                  element={
                    <Tab2
                      currentListAnime={currentListAnime}
                      planningListAnime={planningListAnime}
                      clicked={() => {
                        if (tab2Click) return;
                        setTab2Click(true);
                        fetchTab2AnimeData();
                      }}
                    />
                  }
                />
              )}
              <Route path="/tab3" element={<Tab3 />} />
              <Route path="/tab4" element={<Tab4 viewerId={viewerId} />} />
              <Route path="/tab5" element={<Tab5 viewerId={viewerId} />} />
              <Route path="/tab6" element={<Tab6 />} />
              <Route path="/tab7" element={<Tab7 />} />
              {logged && <Route path="/tab8" element={<Tab8 viewerId={viewerId} userInfo={userInfo} />} />}
            </Routes>
            <PlayerHost />
            <InfoPageHost />
            <CardMenu />
            <Toasts />
          </MemoryRouter>
        </SkeletonTheme>
      </ViewerIdContext.Provider>
    </AuthContext.Provider>
  );
}
