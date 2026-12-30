import React, { useEffect, useRef, useState } from 'react';

import { ensureChosenSource } from '../../modules/providers/custom';
import {
  addSourceListFromLink,
  addSourceListFromText,
  AddedList,
  getSourceLists,
  isEmbedKind,
  LISTS_CHANGED,
  ListedSource,
  removeSourceList,
  setListedSourceOn,
  SourceList,
  updateSourceLists,
} from '../../modules/providers/sourceLists';
import { Element, Extra, Group, Switch } from './SettingsKit';

const hostOf = (source: ListedSource) => {
  try {
    return new URL(source.watchUrl.replace(/\{[^}]*\}/g, 'x')).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** Settings > Sources: the lists the sources come from (modules/providers/sourceLists.ts) */
const SourceListsSection: React.FC<{ hybrid: boolean; onSourcesChange: () => void }> = ({
  hybrid,
  onSourcesChange,
}) => {
  const [lists, setLists] = useState(getSourceLists);
  const [link, setLink] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [message, setMessage] = useState<{ error: boolean; text: string; list?: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = () => {
    ensureChosenSource();
    setLists(getSourceLists());
    onSourcesChange();
  };

  // the check for updates got a newer version of a list
  useEffect(() => {
    window.addEventListener(LISTS_CHANGED, refresh);
    return () => window.removeEventListener(LISTS_CHANGED, refresh);
  });

  /** list: the id of the list it's about; the result shows there */
  const run = async (task: () => Promise<{ error: boolean; text: string }>, list?: string) => {
    setBusy(true);
    setMessage(list ? { error: false, text: 'Updating…', list } : null);
    try {
      setMessage({ ...(await task()), list });
    } catch (error: any) {
      setMessage({ error: true, text: error?.message ?? String(error), list });
    }
    setBusy(false);
    refresh();
  };

  const describe = ({ name, count, skipped }: AddedList, verb = 'Added') => ({
    error: false,
    text: `${verb} ${name}: ${count} source${count === 1 ? '' : 's'}.${
      skipped.length ? ` Left out: ${skipped.join('; ')}.` : ''
    }`,
  });

  const addLink = () =>
    link.trim() &&
    run(async () => {
      const added = await addSourceListFromLink(link);
      setLink('');
      return describe(added);
    });

  const addFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) await run(async () => describe(addSourceListFromText(await file.text(), file.name)));
  };

  const update = () =>
    run(async () => {
      const failed = await updateSourceLists();
      return failed.length
        ? { error: true, text: `Could not update: ${failed.join(', ')}` }
        : { error: false, text: 'Source lists are up to date.' };
    });

  const updateOne = (list: SourceList) =>
    run(async () => describe(await addSourceListFromLink(list.link!), 'Updated'), list.id);

  const tag = (source: ListedSource) => {
    if (isEmbedKind(source.reader)) return hybrid ? 'Hybrid' : 'Embedded';
    return source.player === 'embedded' ? 'Embedded' : 'Native';
  };

  return (
    <>
      <Group
        title="Source lists"
        hint="Hoshi comes without sources. Add a list by link or from a file."
        keywords="import json add repo github update"
      >
        <Extra>
          <div className="custom-source-form">
            <label>
              <span>Link to a list (https://…/list.json, or gh:user/repo)</span>
              <input
                type="text"
                placeholder="gh:user/repo"
                value={link}
                onChange={(event) => setLink(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && addLink()}
              />
            </label>
            {message && !message.list && (
              <p
                className={message.error ? 'custom-source-error' : 'custom-sources-help'}
                style={{ margin: 0 }}
                role="status"
              >
                {message.text}
              </p>
            )}
            <div className="custom-source-actions">
              <button disabled={busy || !link.trim()} onClick={addLink}>
                {busy ? 'Working…' : 'Add list'}
              </button>
              <button disabled={busy} onClick={() => fileRef.current?.click()}>
                Import a file
              </button>
              {lists.some((list) => list.link) && (
                <button disabled={busy} onClick={update}>
                  Update all
                </button>
              )}
              <input
                ref={fileRef}
                className="source-list-file"
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={addFile}
              />
            </div>
          </div>
        </Extra>
      </Group>

      {lists.map((list) => (
        <Group
          key={list.id}
          title={list.name}
          hint={`${list.link ?? 'From a file'} · ${new Date(list.updatedAt).toLocaleDateString()}`}
          keywords="source list"
          actions={
            <div className="custom-source-actions">
              {list.link && (
                <button disabled={busy} onClick={() => updateOne(list)}>
                  Update
                </button>
              )}
              <button
                className="danger"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(`Remove "${list.name}" and its ${list.sources.length} sources?`)) return;
                  removeSourceList(list.id);
                  refresh();
                }}
              >
                Remove
              </button>
            </div>
          }
        >
          {message?.list === list.id && (
            <Extra>
              <p
                className={message.error ? 'custom-source-error' : 'custom-sources-help'}
                style={{ margin: 0, padding: '14px 18px' }}
                role="status"
              >
                {message.text}
              </p>
            </Extra>
          )}
          {list.sources.map((source) => {
            const on = !list.off.includes(source.id);
            return (
              <Element
                key={source.id}
                label={source.name}
                hint={`${tag(source)} · ${hostOf(source)}`}
              >
                <Switch
                  label={`Use ${source.name}`}
                  checked={on}
                  onChange={() => {
                    setListedSourceOn(list.id, source.id, !on);
                    refresh();
                  }}
                />
              </Element>
            );
          })}
        </Group>
      ))}
    </>
  );
};

export default SourceListsSection;
