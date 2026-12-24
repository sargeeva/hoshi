import { useEffect, useRef, useState } from 'react';

import { getHideDelay } from '../../../modules/playerBehavior';

/** true once the mouse has rested for a moment (Settings > Playback) */
export const useIdle = () => {
  const [idle, setIdle] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  const onMouseMove = () => {
    setIdle(false);
    stop();
    timer.current = setTimeout(() => setIdle(true), getHideDelay());
  };
  return { idle, onMouseMove };
};
