import './styles/AuthCodeModal.css';

import { faRightToBracket } from '@fortawesome/free-solid-svg-icons';
import { ipcRenderer } from 'electron';
import { useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import { ButtonMain } from '../Buttons';
import { ModalPage, ModalPageShadow, ModalPageSizeableContent } from './Modal';

const modalsRoot = document.getElementById('modals-root');

const AuthCodeModal: React.FC<{ show: boolean; onClose: () => void }> = ({
  show,
  onClose,
}) => {
  const modalRef = useRef<HTMLDivElement>(null);

  const [code, setCode] = useState('');

  const handleCodeChange = (event: any) => {
    setCode(event.target.value);
  };

  return ReactDOM.createPortal(
    <>
      <ModalPageShadow show={show} />
      <ModalPage show={show} modalRef={modalRef} closeModal={onClose}>
        <ModalPageSizeableContent
          width={400}
          closeModal={onClose}
          title="Sign in to AniList"
        >
          <div className="auth-code-modal-content">
            Finish signing in in your browser; Hoshi picks it up when the
            browser comes back. If it doesn't, sign in inside Hoshi, or paste
            the code from the browser's address bar here.
            <ButtonMain
              text={'Sign in inside Hoshi'}
              tint="light"
              icon={faRightToBracket}
              onClick={() => {
                ipcRenderer.send('open-login-window');
                onClose();
              }}
            />
            <input
              type="text"
              id="search-page-filter-title"
              placeholder="Authorization Code.."
              value={code}
              onChange={handleCodeChange}
            />
          </div>
          <div className="log-in-wrapper">
            <ButtonMain
              text={'Log-in'}
              tint="light"
              icon={faRightToBracket}
              onClick={() => {
                ipcRenderer.send('handle-login', code);
              }}
            />
          </div>
        </ModalPageSizeableContent>
      </ModalPage>
    </>,
    modalsRoot!,
  );
};

export default AuthCodeModal;
