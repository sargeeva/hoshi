import ReactDOM from 'react-dom';
import { Toaster } from 'react-hot-toast';

/** The only place messages are drawn: every <Toaster> shows all of them, so a second one doubles them */
const Toasts: React.FC = () =>
  ReactDOM.createPortal(
    <Toaster
      toastOptions={{
        // file names have no spaces to break at
        style: { maxWidth: 'min(480px, calc(100vw - 32px))', overflowWrap: 'anywhere', whiteSpace: 'pre-line' },
      }}
    />,
    document.body,
  );

export default Toasts;
