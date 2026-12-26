import './styles/Slideshow.css';

import { faArrowUpRightFromSquare, faPlay } from '@fortawesome/free-solid-svg-icons';
import axios from 'axios';
import DOMPurify from 'dompurify';
import React, { useEffect, useRef, useState } from 'react';
import Skeleton from 'react-loading-skeleton';

import { EPISODES_INFO_URL } from '../../constants/utils';
import { closePlayer, openPlayer, updatePlayer } from '../../modules/playerSession';
import { getSourceFromProvider } from '../../modules/providers/api';
import {
  capitalizeFirstLetter,
  getAvailableEpisodes,
  getParsedSeasonYear,
  getTitle,
  parseDescription,
} from '../../modules/utils';
import { ListAnimeData } from '../../types/anilistAPITypes';
import { EpisodeInfo } from '../../types/types';
import { ButtonMain } from './Buttons';
import AnimeModal from './modals/AnimeModal';
import AutomaticProviderSearchModal from './modals/AutomaticProviderSearchModal';
import { useBannerDrag } from './useBannerDrag';

interface SlideProps {
  listAnimeData: ListAnimeData;
  index: number;
  isVisible: boolean;
  /** a click on the piece of it that shows beside the current one */
  onGoTo: () => void;
}

const Slide: React.FC<SlideProps> = ({ listAnimeData, index, isVisible, onGoTo }) => {
  const style = getComputedStyle(document.body);

  const owner = useRef({}).current; // of the player (modules/playerSession.ts)

  // before player: search provider matching
  const [showAutomaticProviderSerchModal, setShowAutomaticProviderSerchModal] =
    useState<boolean>(false);

  // whether the modal is shown or not
  const [showModal, setShowModal] = useState<boolean>(false);
  // whether the modal has been opened at least once (used to fetch episodes info only once when opening it)
  const [hasModalBeenShowed, setHasModalBeenShowed] = useState<boolean>(false);

  const [shadowAnimationClasses, setShadowAnimationClasses] =
    useState<string>('');
  const [contentAnimationClasses, setContentAnimationClasses] =
    useState<string>('show-slideshow-content');
  const [bannerAnimationClasses, setBannerAnimationClasses] = useState<string>(
    'dwindle-slideshow-banner',
  );
  const [isFirstActivation, setIsFirstActivation] = useState(true);

  // smoother transitions between slides
  useEffect(() => {
    if (isVisible && !isFirstActivation) {
      setShadowAnimationClasses('show-slide-opacity');

      setTimeout(() => {
        setContentAnimationClasses('show-slideshow-content');
        setBannerAnimationClasses('dwindle-slideshow-banner');
      }, 500);
    } else if (!isVisible) {
      setShadowAnimationClasses('show-slide-opacity hide-opacity-long');
      setTimeout(() => {
        setShadowAnimationClasses('hide-opacity-long');
      }, 400);

      setContentAnimationClasses('hide-slideshow-content');
      setBannerAnimationClasses('enlarge-slideshow-banner');
    }

    setIsFirstActivation(false);
  }, [isVisible]);

  const fetchEpisodesInfo = (): Promise<EpisodeInfo[] | undefined> =>
    axios
      .get(`${EPISODES_INFO_URL}${listAnimeData.media.id}`)
      .then((data) => data.data?.episodes)
      .catch(() => undefined);

  const searchMatch = async () => {
    setShowAutomaticProviderSerchModal(true);
  };

  const playAttempt = useRef(0);
  const playEpisode = async (providerAnimeId: string) => {
    const attempt = ++playAttempt.current;
    const cancel = () => {
      playAttempt.current++;
    };
    openPlayer(owner, {
      source: null,
      listAnimeData,
      animeEpisodeNumber: 1,
      loading: true,
      onLocalProgressChange: () => {}, // no need to local update anything in slideshow
      onClose: () => {
        cancel();
        closePlayer(owner);
      },
      onCancelLoad: cancel,
    });
    updatePlayer(owner, { episodesInfo: await fetchEpisodesInfo() });
    const video = await getSourceFromProvider(providerAnimeId, 1);
    if (attempt !== playAttempt.current) return; // closed, or another source was picked
    updatePlayer(owner, video ? { source: video, loading: false } : { loading: false });
  };

  return (
    <>
      <AutomaticProviderSearchModal
        show={showAutomaticProviderSerchModal}
        onClose={() => {
          setShowAutomaticProviderSerchModal(false);
        }}
        listAnimeData={listAnimeData}
        episode={1}
        onPlay={playEpisode}
      />

      {listAnimeData && hasModalBeenShowed && (
        <AnimeModal
          listAnimeData={listAnimeData}
          show={showModal}
          onClose={() => setShowModal(false)}
        />
      )}
      <div
        className={`slide ${isVisible ? '' : 'beside'}`}
        onClickCapture={(event) => {
          if (isVisible) return;
          event.stopPropagation(); // not its (invisible) buttons
          onGoTo();
        }}
      >
        <div
          className={`shadow-overlay ${shadowAnimationClasses}`}
          // style={{ display: isVisible ? 'block' : 'none' }}
        >
          <div
            className={`content ${contentAnimationClasses}`}
            // className={`content ${isVisible ? 'show-slideshow-content' : 'hide-slideshow-content'}`}
          >
            <div className="anime-info">
              <div className="anime-format">{listAnimeData.media.format}</div>
              <div className="bullet">•</div>
              <div className="anime-year">
                {capitalizeFirstLetter(listAnimeData.media.season ?? '?')}{' '}
                {getParsedSeasonYear(listAnimeData.media)}
              </div>
              <div className="bullet">•</div>
              <div className="anime-episodes">
                {getAvailableEpisodes(listAnimeData.media)} Episodes
              </div>
            </div>
            <div className="anime-title">{getTitle(listAnimeData.media)}</div>
            <div
              className="anime-description"
              dangerouslySetInnerHTML={{
                __html: DOMPurify.sanitize(
                  parseDescription(listAnimeData.media.description ?? ''),
                ),
              }}
            ></div>
            <div className="buttons">
              <ButtonMain
                text="Watch now"
                icon={faPlay}
                tint="primary"
                shadow
                onClick={searchMatch}
              />
              <ButtonMain
                text="More info"
                icon={faArrowUpRightFromSquare}
                tint="empty"
                shadow
                onClick={() => {
                  setShowModal(true);
                  if (!hasModalBeenShowed) setHasModalBeenShowed(true);
                }}
              />
              {/* <IsInListButton listAnimeData={listAnimeData} /> */}
            </div>
          </div>
        </div>
        <img
          key={index}
          src={listAnimeData.media.bannerImage}
          alt={`Slide ${index}`}
          className={
            bannerAnimationClasses
            // isVisible ? 'dwindle-slideshow-banner' : 'enlarge-slideshow-banner'
          }
        />
      </div>
    </>
  );
};

interface SlideshowProps {
  listAnimeData?: ListAnimeData[];
  maxAmount?: number;
}

const Slideshow: React.FC<SlideshowProps> = ({
  listAnimeData,
  maxAmount = 5,
}) => {
  const [currentIndex, setCurrentIndex] = useState<number>(0);

  const [animeData, setAnimeData] = useState<ListAnimeData[] | undefined>();

  const drag = useBannerDrag(currentIndex, animeData?.length ?? 0, setCurrentIndex);

  useEffect(() => {
    setAnimeData(
      listAnimeData
        ?.filter((animeData) => animeData?.media.bannerImage)
        ?.filter((animeData) => !animeData.media.mediaListEntry)
        .slice(0, maxAmount),
    );
  }, [listAnimeData]);

  useEffect(() => {
    const intervalId = setInterval(() => !drag.dragging.current && goToNext(), 12500);

    return () => clearInterval(intervalId);
  }, [animeData, currentIndex]);

  const goToNext = () => {
    if (!animeData) return;
    const newIndex =
      currentIndex === animeData.length - 1 ? 0 : currentIndex + 1;
    setCurrentIndex(newIndex);
  };

  const goToIndex = (index: number) => {
    setCurrentIndex(index);
  };

  if (listAnimeData?.length === 0) return null;

  return (
    <>
      {/* <h1>Discover</h1> */}
      {listAnimeData ? (
        <div className="slideshow-container">
          <div
            className="slideshow-wrapper show-opacity"
            ref={drag.wrapperRef}
            onPointerDown={drag.onPointerDown}
            onDragStart={(event) => event.preventDefault()}
            style={{ transform: drag.transform }}
          >
            {animeData &&
              animeData.map((listAnimeData, index) => (
                <Slide
                  key={index}
                  listAnimeData={listAnimeData}
                  index={index}
                  isVisible={index === currentIndex}
                  onGoTo={() => goToIndex(index)}
                />
              ))}
          </div>
          <div className="dot-container">
            {animeData &&
              animeData.map((_, index) => (
                <span
                  key={index}
                  className={index === currentIndex ? 'dot active' : 'dot'}
                  onClick={() => goToIndex(index)}
                ></span>
              ))}
          </div>
        </div>
      ) : (
        <div style={{ marginBottom: 25 }}>
          <Skeleton className="slideshow-container" />
        </div>
      )}
    </>
  );
};

export default Slideshow;
