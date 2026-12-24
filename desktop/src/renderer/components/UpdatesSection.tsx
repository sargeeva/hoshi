import React, { useState } from 'react';

import {
  checkForUpdates,
  isUpdateCheckOn,
  setUpdateCheckOn,
  startUpdate,
  UpdateState,
  useUpdateState,
} from '../../modules/updates';
import { CheckboxElement, Element, Extra, Group } from './SettingsKit';

const isAndroid = (process as any).platform === 'android';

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
  const found = update.status === 'available' || update.status === 'ready';
  const busy = update.status === 'checking' || update.status === 'downloading';
  const button = { available: isAndroid ? 'Download' : 'Update', ready: 'Restart and install' }[
    update.status as 'available' | 'ready'
  ];
  return (
    <Group title="Updates" keywords="update version new">
      {/* eslint-disable-next-line global-require */}
      <Element label={`Hoshi ${require('../../../package.json').version}`} hint={describe(update)}>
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
            <p>{update.notes.trim()}</p>
          </div>
        </Extra>
      )}
      <CheckboxElement
        label="Look for updates by itself"
        hint="When Hoshi starts and every few hours. Nothing is installed without asking."
        keywords="automatic"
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
