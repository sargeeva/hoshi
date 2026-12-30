import React, { useState } from 'react';

import {
  checkForUpdates,
  isUpdateCheckOn,
  setUpdateCheckOn,
  startUpdate,
  UpdateState,
  useUpdateState,
} from '../../modules/updates';
import Changelog, { ReleaseNotes } from './Changelog';
import { CheckboxElement, Element, Extra, Group } from './SettingsKit';

const isAndroid = (process as any).platform === 'android';
// eslint-disable-next-line global-require
const VERSION: string = require('../../../package.json').version;

const describe = ({ status, version, percent, error }: UpdateState) => {
  switch (status) {
    case 'checking':
      return 'Checking…';
    case 'current':
      return 'You have the latest version.';
    case 'available':
      return isAndroid
        ? `Version ${version} is available. Your browser downloads it; open the download to install.`
        : `Version ${version} is available.`;
    case 'downloading':
      return `Downloading version ${version}… ${percent ?? 0}%`;
    case 'ready':
      return `Version ${version} is downloaded. Hoshi closes to install it, then opens again.`;
    case 'unset':
      return "This copy of Hoshi has no place to look for updates yet.";
    case 'error':
      return `Couldn't check or download: ${error}`;
    default:
      return 'The version you have.';
  }
};

/** Settings > General: the version, a newer one, and whether to look for it */
const UpdatesSection: React.FC = () => {
  const update = useUpdateState();
  const [auto, setAuto] = useState<boolean>(isUpdateCheckOn);
  const [showChangelog, setShowChangelog] = useState(false);
  const found = update.status === 'available' || update.status === 'ready';
  const busy = update.status === 'checking' || update.status === 'downloading';
  const button = { available: isAndroid ? 'Download' : 'Update', ready: 'Restart and install' }[
    update.status as 'available' | 'ready'
  ];
  return (
    <Group title="Updates" keywords="update version new changelogs history">
      <Element label={`Hoshi ${VERSION}`} hint={[describe(update), update.lists].filter(Boolean).join(' ')}>
        <div className="custom-source-actions">
          <button className={found ? 'primary' : ''} disabled={busy} onClick={found ? startUpdate : checkForUpdates}>
            {button ?? 'Check for updates'}
          </button>
        </div>
      </Element>
      {found && update.notes?.trim() && (
        <Extra>
          <div className="update-notes">
            <b>What&apos;s new</b>
            <ReleaseNotes text={update.notes} />
          </div>
        </Extra>
      )}
      <Element label="Version history" hint="What changed in each version." keywords="changelogs">
        <div className="custom-source-actions">
          <button aria-expanded={showChangelog} onClick={() => setShowChangelog(!showChangelog)}>
            {showChangelog ? 'Hide changelogs' : 'Changelogs'}
          </button>
        </div>
      </Element>
      {showChangelog && (
        <Extra>
          <Changelog current={VERSION} />
        </Extra>
      )}
      <CheckboxElement
        label="Automatic updates"
        hint="Looks for a new version when Hoshi starts and every hour, and keeps source lists added by link up to date. Nothing is installed without asking."
        keywords="look check by itself"
        checked={auto}
        onChange={() => {
          setUpdateCheckOn(!auto);
          setAuto(!auto);
        }}
      />
    </Group>
  );
};

export default UpdatesSection;
