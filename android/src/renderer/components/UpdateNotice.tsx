import './styles/UpdateNotice.css';

import { faCloudArrowDown, faXmark } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import React, { useState } from 'react';

import { useUpdateState } from '../../modules/updates';

/** phone: tells about a new version when the app starts; opens Settings > General */
const UpdateNotice: React.FC = () => {
  const update = useUpdateState();
  // the version that was closed: a newer one shows again
  const [closed, setClosed] = useState<string | undefined>();
  if (update.status !== 'available' || closed === update.version) return null;
  return (
    <div className="update-notice" role="status">
      <button
        className="open"
        onClick={() => {
          setClosed(update.version);
          window.dispatchEvent(new CustomEvent('open-settings', { detail: { page: 'General' } }));
        }}
      >
        <FontAwesomeIcon className="icon" icon={faCloudArrowDown} />
        <span>
          <b>Update available</b>
          <small>Hoshi {update.version} · tap to update</small>
        </span>
      </button>
      <button className="close" aria-label="Not now" onClick={() => setClosed(update.version)}>
        <FontAwesomeIcon icon={faXmark} />
      </button>
    </div>
  );
};

export default UpdateNotice;
