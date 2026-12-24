import { faRotateRight } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import React, { useEffect, useState } from 'react';
import { Dots } from 'react-activity';

import { buildRecommendations, RecommendationBasis, RecommendationRow } from '../../modules/recommendations';
import AnimeSection from '../components/AnimeSection';
import Heading from '../components/Heading';

const INTRO: Record<RecommendationBasis, string> = {
  ratings: 'Based on the anime you rated 8 or higher.',
  completed: 'Based on the anime you completed. Rating some of them makes these more personal.',
  both: 'Based on your ratings and the anime you completed.',
  history: 'Based on what you watched recently. Completing or rating anime makes these more personal.',
};

/** Recommended: rows from ratings and completed titles, or from history until there are any */
const Tab7: React.FC = () => {
  const [rows, setRows] = useState<RecommendationRow[] | null>(null);
  const [basis, setBasis] = useState<RecommendationBasis>('both');
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);

  const load = async (force = false) => {
    setLoading(true);
    setError('');
    if (force) setRows(null);
    try {
      const result = await buildRecommendations(force);
      setRows(result.rows);
      setBasis(result.basis);
    } catch (err) {
      console.log('Recommendations failed:', err);
      setRows((current) => current ?? []);
      setError('Could not load recommendations from AniList.');
    }
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="body-container show-tab">
      <div className="main-container lifted">
        <main className="recommended-page">
          <Heading text="Recommended" />
          <div className="recommended-intro">
            <p>
              {INTRO[basis]}
              {(basis === 'ratings' || basis === 'both') && ' Titles similar to ones you rated 4 or lower are left out.'}
            </p>
            <button disabled={loading} onClick={() => load(true)} title="Rebuild recommendations">
              <FontAwesomeIcon icon={faRotateRight} spin={loading} /> Refresh
            </button>
          </div>

          {rows === null && (
            <div className="recommended-loading">
              <Dots />
            </div>
          )}
          {error && <p className="recommended-empty error">{error}</p>}
          {rows !== null && !error && rows.length === 0 && (
            <p className="recommended-empty">
              Nothing to recommend yet. Complete an anime, or rate one with the
              stars under its title, and similar shows will show up here.
            </p>
          )}

          <div className="section-container">
            {(rows ?? []).map((row) => (
              <AnimeSection key={row.title} title={row.title} animeData={row.items} />
            ))}
          </div>
        </main>
      </div>
    </div>
  );
};

export default Tab7;
