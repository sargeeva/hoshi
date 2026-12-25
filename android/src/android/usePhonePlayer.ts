import { registerPlugin } from '@capacitor/core';
import { useEffect, useRef } from 'react';

/**
 * The player outside the app (PlayerPlugin.java): a floating window when
 * Hoshi is left while a video plays, and the notification while casting.
 * Tells Android what is playing and carries out the buttons pressed there.
 */

interface PhonePlayerPlugin {
  update(state: object): Promise<void>;
  addListener(event: 'action', run: (data: { name: string; value: number }) => void): Promise<{ remove: () => void }>;
  addListener(event: 'floating', run: (data: { on: boolean; closed: boolean }) => void): Promise<{ remove: () => void }>;
}

const Player = registerPlugin<PhonePlayerPlugin>('HoshiPlayer');

interface PhonePlayer {
  videoRef: React.RefObject<HTMLVideoElement>;
  show: boolean;
  casting: boolean;
  /** a web player: Hoshi can't tell whether it plays, and can't press its buttons */
  embed: 'open' | 'waiting' | null;
  title: string;
  episode: string;
  image?: string;
  onPlay: () => void;
  onPause: () => void;
  onNext?: () => void;
  onStopCast: () => void;
}

const EVENTS = ['play', 'pause', 'seeked', 'durationchange', 'loadedmetadata', 'ratechange', 'timeupdate', 'emptied', 'ended', 'loadeddata'];

export const usePhonePlayer = (player: PhonePlayer) => {
  const ref = useRef(player);
  ref.current = player;
  const last = useRef({ key: '', position: 0, at: 0 });

  const report = () => {
    const { videoRef, show, casting, embed, title, episode, image, onNext } = ref.current;
    const video = videoRef.current;
    const playing = embed ? show && embed === 'open' : show && !!video && !video.paused && !video.ended;
    const position = video?.currentTime || 0;
    const rate = video?.playbackRate || 1;
    const state = {
      casting: show && casting,
      // (not a video that failed or is still loading)
      floats: show && !casting && (embed ? embed === 'open' : (video?.readyState ?? 0) >= 2),
      buttons: !embed,
      playing,
      title,
      episode,
      image,
      rate,
      hasNext: !!onNext,
      duration: Number.isFinite(video?.duration) ? video!.duration : 0,
      width: embed ? 16 : video?.videoWidth || 0,
      height: embed ? 9 : video?.videoHeight || 0,
    };
    const key = JSON.stringify(state);
    // Android counts along by itself; only the notification has a seek bar
    const expected = last.current.position + (playing ? ((performance.now() - last.current.at) / 1000) * rate : 0);
    if (key === last.current.key && (!state.casting || Math.abs(position - expected) < 2)) return;
    last.current = { key, position, at: performance.now() };
    Player.update({ ...state, position }).catch(() => {});
  };

  useEffect(report);

  useEffect(() => {
    const video = player.videoRef.current;
    if (!video) return undefined;
    EVENTS.forEach((name) => video.addEventListener(name, report));
    return () => EVENTS.forEach((name) => video.removeEventListener(name, report));
  }, [player.show]);

  useEffect(() => {
    const skip = (seconds: number) => {
      const video = ref.current.videoRef.current;
      if (video) video.currentTime = Math.max(0, video.currentTime + seconds);
    };
    const listeners = [
      Player.addListener('action', ({ name, value }) => {
        const video = ref.current.videoRef.current;
        if (name === 'play') ref.current.onPlay();
        else if (name === 'pause') ref.current.onPause();
        else if (name === 'back') skip(-10);
        else if (name === 'forward') skip(10);
        else if (name === 'next') ref.current.onNext?.();
        else if (name === 'seek' && video) video.currentTime = value;
        else if (name === 'stop-cast') ref.current.onStopCast();
      }),
      Player.addListener('floating', ({ on, closed }) => {
        document.documentElement.classList.toggle('floating', on);
        if (closed) ref.current.onPause();
      }),
    ];
    return () => {
      document.documentElement.classList.remove('floating');
      listeners.forEach((listener) => listener.then((l) => l.remove()).catch(() => {}));
      Player.update({ casting: false, floats: false, playing: false }).catch(() => {});
    };
  }, []);
};
