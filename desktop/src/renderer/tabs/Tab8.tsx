import './styles/Profile.css';

import { faArrowUpRightFromSquare, faCheck, faCircleUser, faCopy } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { ipcRenderer } from 'electron';
import React, { useEffect, useMemo, useState } from 'react';
import { Dots } from 'react-activity';

import { LIST_CHANGED_EVENT } from '../../modules/localList';
import { lastProfile, loadProfile, Profile, WatchDay, watchDays } from '../../modules/profile';
import { drawProfileCard } from '../../modules/profileCard';
import { UserInfo } from '../../types/anilistAPITypes';
import AnimeSection from '../components/AnimeSection';

const DAYS = 30;

const STATUSES: [string, string][] = [
  ['CURRENT', 'Watching'],
  ['REPEATING', 'Rewatching'],
  ['COMPLETED', 'Completed'],
  ['PAUSED', 'Paused'],
  ['DROPPED', 'Dropped'],
  ['PLANNING', 'Planning'],
];

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

/** 95 -> "1 h 35 min" */
const time = (minutes: number) => {
  const all = Math.round(minutes);
  const hours = Math.floor(all / 60);
  if (!hours) return `${all} min`;
  return all % 60 && hours < 100 ? `${hours} h ${all % 60} min` : `${hours.toLocaleString()} h`;
};

/** 5000 -> "3 days 11 h" */
const longTime = (minutes: number) => {
  const hours = Math.round(minutes / 60);
  if (hours < 24) return time(minutes);
  return `${plural(Math.floor(hours / 24), 'day')}${hours % 24 ? ` ${hours % 24} h` : ''}`;
};

const Tile: React.FC<{ label: string; value: string; note?: string }> = ({ label, value, note }) => (
  <div className="profile-tile">
    <span className="tile-label">{label}</span>
    <strong>{value}</strong>
    {note && <span className="tile-note">{note}</span>}
  </div>
);

/** columns with a value that shows on hover or focus */
const Columns: React.FC<{
  label: string;
  items: { key: string; value: number; tip: string; axis?: string; top?: string }[];
}> = ({ label, items }) => {
  const most = Math.max(...items.map((item) => item.value), 1);
  return (
    <div className="profile-columns" role="list" aria-label={label}>
      {items.map((item) => (
        <div className="profile-column" role="listitem" aria-label={item.tip} tabIndex={0} key={item.key}>
          <span className="tip">{item.tip}</span>
          <div className="plot">
            {item.top && <span className="top">{item.top}</span>}
            {item.value > 0 && <div className="fill" style={{ height: `${Math.max(2, (item.value / most) * 100)}%` }} />}
          </div>
          <span className="axis">{item.axis}</span>
        </div>
      ))}
    </div>
  );
};

const Rows: React.FC<{
  items: { key: string; name: string; value: number; text: string; onClick?: () => void }[];
}> = ({ items }) => {
  const most = Math.max(...items.map((item) => item.value), 1);
  return (
    <div className="profile-rows">
      {items.map((item) => {
        const content = (
          <>
            <span className="name">{item.name}</span>
            <span className="profile-track">
              <span className="fill" style={{ width: `${Math.max(1, (item.value / most) * 100)}%` }} />
            </span>
            <span className="value">{item.text}</span>
          </>
        );
        return item.onClick ? (
          <button type="button" key={item.key} title={`Search ${item.name}`} onClick={item.onClick}>
            {content}
          </button>
        ) : (
          <div className="row" key={item.key}>
            {content}
          </div>
        );
      })}
    </div>
  );
};

const sum = (days: WatchDay[]) => days.reduce((total, day) => total + day.minutes, 0);

/** Profile: watch time, scores, genres and favourites (the avatar in the navbar) */
const Tab8: React.FC<{ viewerId: number | null; userInfo?: UserInfo }> = ({ viewerId, userInfo }) => {
  const [profile, setProfile] = useState<Profile | null>(lastProfile);
  const [changes, setChanges] = useState<number>(0);
  const days = useMemo(() => watchDays(DAYS), [changes]);

  useEffect(() => {
    let open = true;
    loadProfile(viewerId).then((result) => open && setProfile(result));
    return () => {
      open = false;
    };
  }, [viewerId]);

  useEffect(() => {
    const onChange = () => setChanges((n) => n + 1);
    window.addEventListener(LIST_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(LIST_CHANGED_EVENT, onChange);
  }, []);

  const name = profile?.name ?? userInfo?.name ?? 'Profile';
  const avatar = profile?.avatar ?? userInfo?.avatar?.medium;
  const stats = profile?.stats;
  const week = days.slice(-7);
  const month = sum(days);
  const active = days.filter((day) => day.minutes > 0).length;
  const statuses = STATUSES.filter(([key]) => stats?.statuses[key]);

  const [copying, setCopying] = useState<'' | 'busy' | 'done' | 'failed'>('');
  const copyCard = async () => {
    if (!profile || copying === 'busy') return;
    setCopying('busy');
    try {
      const { stats: numbers } = profile;
      const picture = await drawProfileCard(profile, avatar, {
        name: profile.name ?? userInfo?.name ?? 'My anime stats',
        tiles: [
          { label: 'Time watched', value: longTime(numbers.minutes) },
          { label: 'Episodes', value: numbers.episodes.toLocaleString() },
          { label: 'Completed', value: (numbers.statuses.COMPLETED ?? 0).toLocaleString() },
          { label: 'Average score', value: numbers.meanScore ? `${numbers.meanScore.toFixed(1)} / 10` : '–' },
        ],
        genres: numbers.genres.slice(0, 5).map((genre) => ({
          name: genre.name,
          value: genre.minutes,
          text: time(genre.minutes),
        })),
      });
      setCopying((await ipcRenderer.invoke('copy-image', picture)) ? 'done' : 'failed');
    } catch (error) {
      console.log('Copy card failed', error);
      setCopying('failed');
    }
    setTimeout(() => setCopying(''), 2500);
  };

  return (
    <div className="body-container show-tab">
      <div className="main-container lifted">
        <main className="profile-page">
          <header
            className={profile?.banner ? 'with-banner' : ''}
            style={profile?.banner ? { backgroundImage: `url("${profile.banner}")` } : undefined}
          >
            <div className="who">
              {avatar ? <img src={avatar} alt="" /> : <FontAwesomeIcon className="no-avatar" icon={faCircleUser} />}
              <div>
                <h1>{name}</h1>
                {profile?.since && <p>On AniList since {profile.since}</p>}
              </div>
              <div className="actions">
                {profile && (
                  <button
                    type="button"
                    title="Copy a picture of your stats to share"
                    disabled={copying === 'busy'}
                    onClick={copyCard}
                  >
                    <FontAwesomeIcon icon={copying === 'done' ? faCheck : faCopy} />{' '}
                    {{ '': 'Copy card', busy: 'Copying…', done: 'Copied', failed: "Couldn't copy" }[copying]}
                  </button>
                )}
                {profile?.url && (
                  <a href={profile.url} target="_blank" rel="noreferrer">
                    <FontAwesomeIcon icon={faArrowUpRightFromSquare} /> AniList
                  </a>
                )}
              </div>
            </div>
          </header>

          {!stats ? (
            <div className="profile-loading">
              <Dots />
            </div>
          ) : (
            <>
              {!profile.fromAniList && (
                <p className="profile-note">AniList can&apos;t be reached. These numbers come from the copy of your list on this device.</p>
              )}
              <div className="profile-tiles">
                <Tile label="Time watched" value={longTime(stats.minutes)} note={stats.minutes >= 1440 ? `${Math.round(stats.minutes / 60).toLocaleString()} hours in total` : undefined} />
                <Tile label="Episodes" value={stats.episodes.toLocaleString()} />
                <Tile label="Completed" value={(stats.statuses.COMPLETED ?? 0).toLocaleString()} note="anime" />
                <Tile label="Average score" value={stats.meanScore ? stats.meanScore.toFixed(1) : '–'} note="out of 10" />
                <Tile label="This week" value={time(sum(week))} note="last 7 days in Hoshi" />
              </div>

              <section className="profile-card">
                <h2>Watched in Hoshi</h2>
                <p>
                  {month > 0
                    ? `${time(month)} on ${plural(active, 'day')} in the last ${DAYS} days`
                    : `Nothing in the last ${DAYS} days`}
                </p>
                {month > 0 && (
                  <Columns
                    label="Watch time per day"
                    items={days.map((day, index) => ({
                      key: day.date.toDateString(),
                      value: day.minutes,
                      tip: `${day.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}: ${
                        day.minutes > 0 ? `${time(day.minutes)}, ${plural(day.episodes, 'episode')}` : 'nothing'
                      }`,
                      axis:
                        index === DAYS - 1
                          ? 'Today'
                          : (DAYS - 1 - index) % 7 === 0
                            ? day.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                            : '',
                    }))}
                  />
                )}
              </section>

              <div className="profile-cards">
                {stats.genres.length > 0 && (
                  <section className="profile-card">
                    <h2>Top genres</h2>
                    <p>By time watched</p>
                    <Rows
                      items={stats.genres.slice(0, 8).map((genre) => ({
                        key: genre.name,
                        name: genre.name,
                        value: genre.minutes,
                        text: time(genre.minutes),
                        onClick: () =>
                          window.dispatchEvent(new CustomEvent('open-search', { detail: { genre: genre.name } })),
                      }))}
                    />
                  </section>
                )}
                {statuses.length > 0 && (
                  <section className="profile-card">
                    <h2>Your list</h2>
                    <p>{plural(statuses.reduce((total, [key]) => total + stats.statuses[key], 0), 'title')}</p>
                    <Rows
                      items={statuses.map(([key, label]) => ({
                        key,
                        name: label,
                        value: stats.statuses[key],
                        text: stats.statuses[key].toLocaleString(),
                      }))}
                    />
                  </section>
                )}
                {stats.scores.some(({ count }) => count > 0) && (
                  <section className="profile-card">
                    <h2>Scores you gave</h2>
                    <p>{plural(stats.scores.reduce((total, { count }) => total + count, 0), 'title')} rated</p>
                    <Columns
                      label="Titles per score"
                      items={stats.scores.map(({ label, count }) => ({
                        key: label,
                        value: count,
                        tip: `Score ${label}: ${plural(count, 'title')}`,
                        top: count ? count.toLocaleString() : undefined,
                        axis: label,
                      }))}
                    />
                  </section>
                )}
              </div>

              {profile.favourites.length > 0 && (
                <div className="section-container">
                  <AnimeSection title="Favourites" animeData={profile.favourites} />
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
};

export default Tab8;
