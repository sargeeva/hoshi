import { useEffect, useState } from 'react';

import { getAniListWait } from '../../modules/requests';

/** "Loading..." that says so when AniList's request limit is the reason */
const AniListWait: React.FC<{ text: string }> = ({ text }) => {
  const [seconds, setSeconds] = useState(getAniListWait);

  useEffect(() => {
    const timer = setInterval(() => setSeconds(getAniListWait()), 500);
    return () => clearInterval(timer);
  }, []);

  return (
    <p className="anilist-wait">
      {seconds > 0 ? `AniList's request limit was reached. Continuing in ${seconds} s...` : text}
    </p>
  );
};

export default AniListWait;
