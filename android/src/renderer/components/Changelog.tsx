import React, { useEffect, useState } from 'react';

import { getChangelog, VersionNotes } from '../../modules/changelog';

/** **bold** and `code` */
const inline = (text: string) =>
  text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, index) => {
    // eslint-disable-next-line react/no-array-index-key
    if (/^\*\*.+\*\*$/.test(part)) return <b key={index}>{part.slice(2, -2)}</b>;
    // eslint-disable-next-line react/no-array-index-key
    if (/^`.+`$/.test(part)) return <code key={index}>{part.slice(1, -1)}</code>;
    return part;
  });

/** release notes: headings, lists and paragraphs, written in simple Markdown */
export const ReleaseNotes: React.FC<{ text: string }> = ({ text }) => {
  const blocks: React.ReactNode[] = [];
  let items: string[] = [];
  const endList = () => {
    if (!items.length) return;
    const list = items;
    items = [];
    blocks.push(
      <ul key={blocks.length}>
        {list.map((item) => (
          <li key={item}>{inline(item)}</li>
        ))}
      </ul>,
    );
  };
  text.split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    const item = /^[-*]\s+(.*)$/.exec(line);
    if (item) {
      items.push(item[1]);
      return;
    }
    endList();
    const heading = /^#+\s+(.*)$/.exec(line) ?? /^\*\*([^*]+)\*\*$/.exec(line);
    if (heading) blocks.push(<h4 key={blocks.length}>{heading[1]}</h4>);
    else if (line) blocks.push(<p key={blocks.length}>{inline(line)}</p>);
  });
  endList();
  return <div className="release-notes">{blocks}</div>;
};

/** Settings > General > Updates > Changelogs: every version, newest first */
const Changelog: React.FC<{ current: string }> = ({ current }) => {
  const [list, setList] = useState<VersionNotes[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    getChangelog()
      .then(setList)
      .catch((error) => {
        console.log('Loading the changelogs failed', error);
        setFailed(true);
      });
  };
  useEffect(load, []);

  if (failed)
    return (
      <div className="changelog">
        <p className="changelog-note">Couldn&apos;t load the changelogs. Check your internet connection.</p>
        <button onClick={load}>Try again</button>
      </div>
    );
  if (!list) return <p className="changelog-note">Loading…</p>;
  if (!list.length) return <p className="changelog-note">No changelogs yet.</p>;
  return (
    <div className="changelog">
      {list.map(({ version, name, date, notes }, index) => (
        <details key={version} open={index === 0}>
          <summary>
            <span className="changelog-name">{name}</span>
            {version === current && <span className="changelog-current">Your version</span>}
            {date > 0 && (
              <time>{new Date(date).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}</time>
            )}
          </summary>
          {notes ? <ReleaseNotes text={notes} /> : <p className="changelog-note">No notes for this version.</p>}
        </details>
      ))}
    </div>
  );
};

export default Changelog;
