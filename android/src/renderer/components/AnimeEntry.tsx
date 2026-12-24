import './styles/AnimeEntry.css';

import { faCalendar, faCircleDot } from '@fortawesome/free-regular-svg-icons';
import {
  faClosedCaptioning,
  faMicrophone,
  faTv,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useEffect, useRef, useState } from 'react';
import Skeleton from 'react-loading-skeleton';

import {
  getAvailableEpisodes,
  getParsedFormat,
  getParsedSeasonYear,
  getTitle,
} from '../../modules/utils';
import { ListAnimeData } from '../../types/anilistAPITypes';
import AnimeModal from './modals/AnimeModal';
import { openCardMenu } from './CardMenu';
import { getAnimeInfo } from '../../modules/anilist/anilistApi';
import {
  EpisodeCounts,
  getCachedEpisodeCounts,
  getEpisodeCounts,
} from '../../modules/episodeCounts';
import { Media } from '../../types/anilistGraphQLTypes';
import { matureLabel } from '../../modules/adultContent';

/** sub / dub / total episode badges on the cover (loads when on screen) */
const EpisodeBadges: React.FC<{ media: Media }> = ({ media }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [counts, setCounts] = useState<EpisodeCounts | null>(() =>
    getCachedEpisodeCounts(media),
  );

  useEffect(() => {
    if (counts || !ref.current || media.status === 'NOT_YET_RELEASED')
      return undefined;
    let cancelled = false;
    const observer = new IntersectionObserver(
      (observed) => {
        if (!observed.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        getEpisodeCounts(media)
          .then((result) => !cancelled && setCounts(result))
          .catch(() => {});
      },
      { rootMargin: '200px' },
    );
    // watch the cover: the badge box itself is hidden while empty, and
    // hidden elements never count as "on screen"
    observer.observe(ref.current.parentElement ?? ref.current);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [media.id]);

  const show = counts && (counts.sub || counts.dub || counts.total);
  return (
    <div ref={ref} className="episode-badges">
      {show && (
        <>
          {!!counts!.sub && (
            <span className="badge sub" title="Subbed episodes">
              <FontAwesomeIcon icon={faClosedCaptioning} />
              {counts!.sub}
            </span>
          )}
          {!!counts!.dub && (
            <span className="badge dub" title="Dubbed episodes">
              <FontAwesomeIcon icon={faMicrophone} />
              {counts!.dub}
            </span>
          )}
          {!!counts!.total && (
            <span className="badge total" title="Total episodes">
              {counts!.total}
            </span>
          )}
        </>
      )}
    </div>
  );
};

const StatusDot: React.FC<{
  listAnimeData?: ListAnimeData | undefined;
}> = ({ listAnimeData }) => {
  return (
    <>
      {(listAnimeData?.media.mediaListEntry?.status == 'CURRENT' ||
        listAnimeData?.media.mediaListEntry?.status == 'REPEATING') &&
      listAnimeData.media.mediaListEntry.progress !==
        getAvailableEpisodes(listAnimeData.media) ? (
        <span className="up-to-date">
          <FontAwesomeIcon
            className="i"
            icon={faCircleDot}
            style={{ marginRight: 5 }}
          />
        </span>
      ) : (
        listAnimeData?.media.status === 'RELEASING' && (
          <span className="releasing">
            <FontAwesomeIcon
              className="i"
              icon={faCircleDot}
              style={{ marginRight: 5 }}
            />
          </span>
        )
      )}
      {listAnimeData?.media.status === 'NOT_YET_RELEASED' && (
        <span className="not-yet-released">
          <FontAwesomeIcon
            className="i"
            icon={faCircleDot}
            style={{ marginRight: 5 }}
          />
        </span>
      )}
    </>
  );
};

/** keys that follow the anime, so a card keeps its own badges and page when the order changes */
export const entryKeys = (list: (ListAnimeData | undefined)[]) => {
  const seen = new Map<number, number>();
  return list.map((item, index) => {
    const id = item?.media?.id;
    if (!id) return `empty-${index}`;
    const count = seen.get(id) ?? 0;
    seen.set(id, count + 1);
    return `${id}-${count}`;
  });
};

const AnimeEntry: React.FC<{
  listAnimeData?: ListAnimeData;
  onClick?: () => any;
  onClosed?: () => any;
}> = ({ listAnimeData, onClick, onClosed }) => {
  // wether the modal is shown or not
  const [showModal, setShowModal] = useState<boolean>(false);
  // wether the modal has been opened at least once (used to fetch episodes info only once when opening it)
  const [hasModalBeenShowed, setHasModalBeenShowed] = useState<boolean>(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const modalRef = useRef(null);
  // search results only carry card data; the page needs the full details
  const [fullData, setFullData] = useState<ListAnimeData | undefined>();
  const [opening, setOpening] = useState<boolean>(false);
  // another season picked from the page's season dropdown (until closed)
  const [switchedData, setSwitchedData] = useState<ListAnimeData | undefined>();
  const modalData = switchedData ?? fullData ?? listAnimeData;

  const switchAnime = async (animeId: number) => {
    try {
      const media = await getAnimeInfo(animeId);
      if (media) setSwitchedData({ id: null, mediaId: null, progress: null, media });
    } catch (error) {
      console.log('Switching season failed:', error);
    }
  };

  const openModal = async () => {
    const media = listAnimeData?.media;
    if (!media) return;
    // opens right away with what the card knows; the rest fills in
    setShowModal(true);
    setHasModalBeenShowed(true);
    onClick && onClick();
    if (!opening && media.id && media.relations === undefined && !fullData) {
      setOpening(true);
      try {
        const full = await getAnimeInfo(media.id);
        if (full)
          setFullData({
            ...listAnimeData!,
            media: { ...full, mediaListEntry: media.mediaListEntry ?? full.mediaListEntry },
          });
      } catch (error) {
        console.log('Loading full anime details failed:', error);
      }
      setOpening(false);
    }
  };

  return (
    <>
      {modalData && hasModalBeenShowed && (
        <AnimeModal
          key={modalData.media.id ?? 0}
          ref={modalRef}
          listAnimeData={modalData}
          show={showModal}
          detailsLoading={opening && !switchedData}
          onSwitchAnime={switchAnime}
          onClose={() => {
            setShowModal(false);
            onClosed && onClosed();
            // back to the card's own anime next time, once the page has slid away
            if (switchedData) setTimeout(() => setSwitchedData(undefined), 400);
          }}
        />
      )}
      <div
        className={`anime-entry show ${listAnimeData ? '' : 'skeleton'}`}
        onClick={openModal}
        onContextMenu={(event) => openCardMenu(event, listAnimeData?.media)}
      >
        {listAnimeData && listAnimeData.media ? (
          <div
            className="anime-cover"
            style={{
              backgroundColor: !imageLoaded
                ? listAnimeData.media.coverImage?.color
                : 'transparent',
            }}
          >
            <img
              src={listAnimeData.media.coverImage?.large}
              alt="anime cover"
              onLoad={() => {
                setImageLoaded(true);
              }}
            />
            <EpisodeBadges media={listAnimeData.media} />
            {matureLabel(listAnimeData.media) && (
              <span className="adult-badge" title="18+ content">
                {matureLabel(listAnimeData.media)}
              </span>
            )}
          </div>
        ) : (
          <Skeleton className="anime-cover" />
        )}

        <div className="anime-content">
          <div className="anime-title">
            {listAnimeData && listAnimeData.media ? (
              <>
                <StatusDot listAnimeData={listAnimeData} />
                {getTitle(listAnimeData.media)}
              </>
            ) : (
              <Skeleton count={2} />
            )}
          </div>

          <div className="anime-info">
            <div className="season-year">
              {listAnimeData && listAnimeData.media && (
                <FontAwesomeIcon
                  className="i"
                  icon={faCalendar}
                  style={{ marginRight: 5 }}
                />
              )}
              {listAnimeData && listAnimeData.media ? (
                getParsedSeasonYear(listAnimeData?.media)
              ) : (
                <Skeleton />
              )}
            </div>
            <div className="episodes">
              {listAnimeData && listAnimeData.media ? (
                getParsedFormat(listAnimeData?.media.format)
              ) : (
                <Skeleton />
              )}
              {listAnimeData && listAnimeData.media && (
                <FontAwesomeIcon
                  className="i"
                  icon={faTv}
                  style={{ marginLeft: 5 }}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export default AnimeEntry;
