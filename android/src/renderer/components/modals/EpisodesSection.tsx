import Store from 'electron-store';
import { useEffect, useState } from 'react';

import { FranchiseEntry, getFranchise } from '../../../modules/anilist/franchise';
import { titleText } from '../../../modules/titles';
import { getAnimeHistory } from '../../../modules/history';
import { getAvailableEpisodes, parseAirdate } from '../../../modules/utils';
import { ListAnimeData } from '../../../types/anilistAPITypes';
import { EpisodeInfo } from '../../../types/types';
import { EpisodeDownload, EpisodeDownloadProgress } from '../Downloads';
import Select from '../Select';
import EpisodeEntry from './EpisodeEntry';

const store = new Store();
interface EpisodesSectionProps {
  episodesInfo?: EpisodeInfo[];
  episodesInfoHasFetched: boolean;
  listAnimeData: ListAnimeData;
  loading?: boolean;
  onPlay: (episode: number) => void;
  /** open another season / movie / special of the same franchise */
  onSwitchAnime?: (animeId: number) => Promise<void> | void;
}

const EpisodesSection: React.FC<EpisodesSectionProps> = ({
  episodesInfo,
  episodesInfoHasFetched,
  listAnimeData,
  loading,
  onPlay,
  onSwitchAnime,
}) => {
  const [franchise, setFranchise] = useState<FranchiseEntry[]>([]);
  const [switching, setSwitching] = useState<boolean>(false);
  const currentId = listAnimeData.media.id as number;

  useEffect(() => {
    if (!currentId || !onSwitchAnime) return undefined;
    let cancelled = false;
    getFranchise(currentId)
      .then((entries) => !cancelled && setFranchise(entries))
      .catch((error) => console.log('Loading seasons failed:', error));
    return () => {
      cancelled = true;
    };
  }, [currentId]);

  const seasonSelect = franchise.length > 1 && franchise.some((e) => e.id === currentId) && (
    <Select
      className={`season-select${switching ? ' switching' : ''}`}
      zIndex={2}
      options={franchise.map((entry) => ({
        label: entry.label.replace(entry.title, () => titleText(entry.titles) || entry.title),
        value: entry.id,
      }))}
      selectedValue={currentId}
      onChange={(id: number) => {
        if (id === currentId || switching || !onSwitchAnime) return;
        setSwitching(true);
        Promise.resolve(onSwitchAnime(id)).finally(() => setSwitching(false));
      }}
      width={200}
    />
  );

  const [activeSection, setActiveSection] = useState<number>(0);
  const [searchValue, setSearchValue] = useState<string>('');
  const [widenInput, setWidenInput] = useState<boolean>(false);
  const episodes = getAvailableEpisodes(listAnimeData.media) ?? 0;
  const history_entry = getAnimeHistory(
    (listAnimeData.media.id ||
      (listAnimeData.media.mediaListEntry &&
        listAnimeData.media.mediaListEntry.id)) as number,
  );

  const getEpisodesArray = () => {
    const EPISODES_PER_PAGE = store.get('episodes_per_page') as number;
    const total_pages: number = Math.ceil(episodes / EPISODES_PER_PAGE);
    const episodesArray: number[][] = [];

    for (let page = 0; page < total_pages; page++) {
      const start_index: number = page * EPISODES_PER_PAGE;
      const end_index: number = Math.min(
        start_index + EPISODES_PER_PAGE,
        episodes,
      );
      const page_episodes: number[] = Array.from(
        { length: end_index - start_index },
        (_, index) => start_index + index + 1,
      );
      episodesArray.push(page_episodes);
    }

    return episodesArray;
  };

  const pages = getEpisodesArray();

  const handleChange = (value: any) => {
    setActiveSection(value);
  };

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setSearchValue(value);
  };

  return (
    <div className="episodes-section">
      <div className="episodes-scroller">
        {(pages.length !== 0 || seasonSelect) && (
          <>
            <div className="episodes-options">
              {seasonSelect}
              <div className="right">
                {episodes > (store.get('episodes_per_page') as number) && (
                  <Select
                    zIndex={1}
                    options={[
                      ...pages.map((page, index) => ({
                        label: `${page[0]} - ${page.slice(-1)}`,
                        value: index,
                      })),
                    ]}
                    selectedValue={activeSection}
                    onChange={handleChange}
                    width={140}
                  />
                )}
              </div>
            </div>
            <div className="episodes">
              {(pages[activeSection] ?? []).map((episode, index) => {
                const entry = history_entry?.history[episode];
                const duration = entry?.duration ?? 0;
                const episode_progress =
                  (entry !== undefined ? entry.time / duration : 0) * 100;

                return (
                  <EpisodeEntry
                    onPress={() => {
                      onPlay(episode);
                    }}
                    progress={episode_progress}
                    key={index}
                    hasInfoLoaded={episodesInfoHasFetched}
                    number={episodesInfo ? `Ep: ${episode} - ` : ''}
                    cover={
                      episodesInfo
                        ? (episodesInfo[episode]?.image ??
                          listAnimeData.media.bannerImage ??
                          '')
                        : (listAnimeData.media.bannerImage ?? '')
                    }
                    title={
                      episodesInfo && episodesInfo[episode]?.title
                        ? (episodesInfo[episode]?.title?.en ??
                          `Episode ${episode}`)
                        : `Episode ${episode}`
                    }
                    description={
                      episodesInfo
                        ? (episodesInfo[episode]?.summary ??
                          'No description available.')
                        : 'No description available.'
                    }
                    releaseDate={
                      episodesInfo
                        ? (parseAirdate(episodesInfo[episode]?.airdate || '') ??
                          '')
                        : ''
                    }
                    duration={
                      episodesInfo ? `${episodesInfo[episode]?.length}min` : ''
                    }
                    loading={loading}
                    action={<EpisodeDownload media={listAnimeData.media} episode={episode} />}
                    footer={<EpisodeDownloadProgress media={listAnimeData.media} episode={episode} />}
                  />
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default EpisodesSection;

{
  /* <div className="search-bar">
<div className="wrapper">
  <div className="i-wrapper" onClick={() => {setSearchValue('')}}>
    <FontAwesomeIcon
      icon={faSearch}
      // icon={searchValue !== '' ? faXmark : faSearch}
      className="i"
      style={{ marginRight: 7 }}
    />
  </div>
  <input
    onFocus={() => {
      setWidenInput(true);
    }}
    onBlur={() => {
      setWidenInput(false);
      setSearchValue('');
    }}
    placeholder='Search...'
    style={{ width: widenInput ? 300 : 75 }}
    type="text"
    value={searchValue}
    onChange={handleSearchChange}
  />
</div>
</div> */
}
