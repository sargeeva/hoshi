import './styles/AnimeSection.css';

import { smoothScrollBy } from '../../modules/smoothScroll';
import {
  faArrowLeftLong,
  faArrowRightLong,
} from '@fortawesome/free-solid-svg-icons';
import { useEffect, useRef, useState } from 'react';

import { ListAnimeData } from '../../types/anilistAPITypes';
import AnimeEntry, { entryKeys } from './AnimeEntry';
import { hideAdult } from '../../modules/adultContent';
import { ButtonCircle } from './Buttons';

interface AnimeSectionProps {
  title: string;
  animeData?: ListAnimeData[];
}

/** the same cards in the same places, with their newest data */
const keepOrder = (shown: ListAnimeData[], fresh: ListAnimeData[]) =>
  shown.map((old) => fresh.find((item) => item.media.id === old.media.id) ?? old);

const AnimeSection: React.FC<AnimeSectionProps> = ({ title, animeData: rawAnimeData }) => {
  const fresh = hideAdult(rawAnimeData);
  // while a card's page is open the row stays as it is: its card could
  // move or leave the row (last episode watched), closing the page with it
  const [pageOpen, setPageOpen] = useState<boolean>(false);
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = useRef<ListAnimeData[] | undefined>(undefined);
  const animeData = pageOpen && shown.current ? keepOrder(shown.current, fresh ?? []) : fresh;
  shown.current = animeData;
  const keys = entryKeys(animeData ?? []);

  const handleOpened = () => {
    if (closing.current) clearTimeout(closing.current);
    setPageOpen(true);
  };
  const handleClosed = () => {
    if (closing.current) clearTimeout(closing.current);
    closing.current = setTimeout(() => setPageOpen(false), 450); // once the page has slid away
  };
  useEffect(
    () => () => {
      if (closing.current) clearTimeout(closing.current);
    },
    [],
  );

  const animeListWrapperRef = useRef<HTMLDivElement>(null);
  const animeListRef = useRef<HTMLDivElement>(null);
  const [enableButtons, setEnableButtons] = useState<boolean>(false);
  const [showButtons, setShowButtons] = useState<boolean>(false);

  const hideButtons = () => {
    if (animeListWrapperRef.current && animeListRef.current) {
      setEnableButtons(
        !(
          animeListWrapperRef.current.clientWidth >
          animeListRef.current.scrollWidth
        ),
      );
    }
  };

  const handleMouseEnter = () => {
    setShowButtons(true);
    hideButtons();
  };
  const handleMouseLeave = () => {
    setShowButtons(false);
  };

  const scrollLeft = () => {
    if (animeListWrapperRef.current) {
      smoothScrollBy(animeListWrapperRef.current, -232 * 4);
    }
  };
  const scrollRight = () => {
    if (animeListWrapperRef.current) {
      smoothScrollBy(animeListWrapperRef.current, 232 * 4);
    }
  };

  if (animeData?.length === 0) return null;

  return (
    <section
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      id={`${title.toLowerCase().replace(' ', '-')}-section`}
    >
      <h1>{title}</h1>
      {enableButtons && (
        <div
          className={`scrollers ${
            showButtons ? 'show-opacity' : 'hide-opacity'
          }`}
        >
          <ButtonCircle
            icon={faArrowLeftLong}
            tint="dark"
            small
            onClick={scrollLeft}
          />
          <ButtonCircle
            icon={faArrowRightLong}
            tint="dark"
            small
            onClick={scrollRight}
          />
        </div>
      )}
      <div className="anime-list-wrapper" ref={animeListWrapperRef}>
        <div className="anime-list" ref={animeListRef}>
          {(animeData ?? Array(20).fill(undefined)).map(
            (listAnimeData, index) => (
              <AnimeEntry
                key={keys[index] ?? index}
                listAnimeData={listAnimeData}
                onClick={handleOpened}
                onClosed={handleClosed}
              />
            ),
          )}
        </div>
      </div>
    </section>
  );
};

export default AnimeSection;
