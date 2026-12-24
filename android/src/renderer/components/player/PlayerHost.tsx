import { useEffect } from 'react';

import { closeInfoPages } from '../../../modules/infoPage';
import { leavePlayer, setPlayerMini, shrinkPlayer, updatePlayer, usePlayerSession } from '../../../modules/playerSession';
import { stopTorrent, TORRENT_CANCEL_EVENT } from '../../../modules/providers/torrent';
import { ErrorBoundary } from '../ErrorScreen';
import VideoPlayer from './VideoPlayer';

/** shows the player above whatever page is open (modules/playerSession.ts) */
const PlayerHost: React.FC = () => {
  const session = usePlayerSession();

  // "Choose a torrent" popup closed without a pick: close the player
  useEffect(() => {
    const onCancel = () => {
      stopTorrent();
      leavePlayer();
    };
    window.addEventListener(TORRENT_CANCEL_EVENT, onCancel);
    return () => window.removeEventListener(TORRENT_CANCEL_EVENT, onCancel);
  }, []);

  // the sidebar stays beside the player (MainNavbar.css); using it shrinks the player first
  const full = !!session && !session.mini;
  useEffect(() => {
    document.documentElement.classList.toggle('player-full', full);
    if (!full) return undefined;
    // a search box on the page behind must not get the player's keys
    (document.activeElement as HTMLElement | null)?.blur?.();
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest?.('nav.main') || !target.closest('a, li, .img-wrapper')) return;
      shrinkPlayer();
      // info pages would cover the tab that was asked for
      closeInfoPages();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [full]);

  if (!session) return null;
  const { props } = session;
  return (
    <ErrorBoundary
      key={session.id}
      title="The video player crashed"
      backLabel="Close player"
      onBack={props.onClose}
      context={{
        anime: props.listAnimeData.media.title?.english,
        anilistId: props.listAnimeData.media.id,
        episode: props.animeEpisodeNumber,
        providerAnimeId: props.providerAnimeId,
      }}
    >
      <VideoPlayer
        {...props}
        show
        mini={session.mini}
        resumed={session.resumed}
        onMini={setPlayerMini}
        onChangeLoading={(loading) => updatePlayer(session.owner, { loading })}
      />
    </ErrorBoundary>
  );
};

export default PlayerHost;
