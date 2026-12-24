import './styles/MainNavbar.css';

import {
  faBookmark,
  faCalendar,
  faCircleUser,
  faClock,
  faCompass,
  faThumbsUp,
  IconDefinition,
} from '@fortawesome/free-regular-svg-icons';
import {
  faBookmark as faBookmarkFull,
  faCalendar as faCalendarFull,
  faClock as faClockFull,
  faThumbsUp as faThumbsUpFull,
  faCompass as faCompassFull,
  faAnglesLeft,
  faAnglesRight,
  faCloudArrowDown,
  faArrowsRotate,
  faGear,
  faMagnifyingGlass,
  faMagnifyingGlassPlus,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { ipcRenderer } from 'electron';
import Store from 'electron-store';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import isAppImage from '../modules/packaging/isAppImage';
import {
  NAV_LAYOUT_EVENT,
  getNavLayout,
  isSidebarCollapsed,
  isSidebarOnHover,
  setSidebarCollapsed,
} from '../modules/navLayout';
import { checkForUpdates, hasUpdate, UpdateState, useUpdateState } from '../modules/updates';
import { hasClientData } from '../modules/anilistClient';
import AuthCodeModal from './components/modals/AuthCodeModal';
import UserModal from './components/modals/UserModal';

const Li: React.FC<{
  text: string;
  icon: IconDefinition;
  to: string;
  active: boolean;
  title?: string;
  className?: string;
  onClick: () => void;
}> = ({ text, icon, to, active, title, className = '', onClick }) => {
  return (
    <Link to={to} title={title} className={`${className} ${active ? 'active' : ''}`} onClick={onClick}>
      <li className={active ? 'active' : ''} data-title={text}>
        <div className="i-wrapper">
          <FontAwesomeIcon className="i" icon={icon} />
        </div>
        <span>{text}</span>
      </li>
    </Link>
  );
};

const LiLink: React.FC<{
  text: string;
  icon: IconDefinition;
  onClick: () => void;
}> = ({ text, icon, onClick }) => {
  return (
    <li data-title={text} onClick={onClick}>
      <div className="i-wrapper">
        <FontAwesomeIcon className="i" icon={icon} />
      </div>
      <span>{text}</span>
    </li>
  );
};

const updateText = ({ status, percent }: UpdateState) =>
  ({
    checking: 'Checking…',
    current: 'Up to date',
    available: 'Update available',
    downloading: `Downloading ${percent ?? 0}%`,
    ready: 'Restart to update',
    error: "Couldn't check",
  })[status as string] ?? 'Check for updates';

/** above Settings: looks for a new version, or says there is one */
const UpdateItem: React.FC<{ sidebar: boolean; tip: (text: string) => string | undefined }> = ({
  sidebar,
  tip,
}) => {
  const update = useUpdateState();
  const found = hasUpdate(update);
  // the bar at the bottom only has room for it when there's something new
  if (!sidebar && !found) return null;
  const text = updateText(update);
  const press = () => {
    if (found || update.status === 'error') openSettings();
    else
      checkForUpdates().then(({ status }) => {
        // no place to look yet: Settings says so
        if (status === 'unset') openSettings();
      });
  };
  const openSettings = () =>
    window.dispatchEvent(new CustomEvent('open-settings', { detail: { page: 'General' } }));
  const icon = (
    <div className="i-wrapper">
      <FontAwesomeIcon
        className="i"
        icon={found ? faCloudArrowDown : faArrowsRotate}
        spin={update.status === 'checking'}
      />
    </div>
  );
  if (!sidebar)
    return (
      <li data-title={text} className="nav-update found" onClick={press}>
        {icon}
        <span>{text}</span>
      </li>
    );
  return (
    <button
      type="button"
      className={`nav-toggle nav-update nav-end ${found ? 'found' : ''}`}
      title={tip(text)}
      onClick={press}
    >
      {icon}
      <span>{text}</span>
    </button>
  );
};

const store = new Store();

const readNav = () => ({
  sidebar: getNavLayout() === 'sidebar',
  collapsed: isSidebarCollapsed(),
  hover: isSidebarOnHover(),
});

const MainNavbar: React.FC<{ avatar?: string }> = ({ avatar }) => {
  const logged = store.get('logged') as boolean;

  // the highlighted tab follows the current page, so jumps that don't go
  // through the navbar (genre / tag links -> Search) update it too
  const { pathname } = useLocation();
  const activeTab = pathname === '/' ? 1 : Number(pathname.replace('/tab', '')) || 1;
  const setActiveTab = (_tab: number) => {};
  // sidebar (Settings > Appearance): the names show unless it's collapsed
  const [nav, setNav] = useState(readNav);
  useEffect(() => {
    const update = () => setNav(readNav());
    window.addEventListener(NAV_LAYOUT_EVENT, update);
    return () => window.removeEventListener(NAV_LAYOUT_EVENT, update);
  }, []);
  const tip = (text: string) => (nav.sidebar && nav.collapsed && !nav.hover ? text : undefined);
  const [showUserModal, setShowUserModal] = useState<boolean>(false);
  const [showAuthCodeModal, setShowAuthCodeModal] = useState<boolean>(false);
  const [isPackaged, setIsPackaged] = useState<boolean>(false);
  // Log-In only makes sense once an AniList API client is set up
  const [canLogIn, setCanLogIn] = useState<boolean>(hasClientData());

  useEffect(() => {
    const update = () => setCanLogIn(hasClientData());
    window.addEventListener('anilist-client-changed', update);
    return () => window.removeEventListener('anilist-client-changed', update);
  }, []);

  useEffect(() => {
    ipcRenderer.invoke('get-is-packaged').then((packaged) => {
      setIsPackaged(packaged);
    });
  }, []);

  return (
    <nav className="main">
      <ul>
        {nav.sidebar && !nav.hover && (
          <button
            type="button"
            className="nav-toggle"
            aria-expanded={!nav.collapsed}
            title={nav.collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setSidebarCollapsed(!nav.collapsed)}
          >
            <div className="i-wrapper">
              <FontAwesomeIcon className="i" icon={nav.collapsed ? faAnglesRight : faAnglesLeft} />
            </div>
            <span>Collapse</span>
          </button>
        )}
        <Li
          text="Discover"
          title={tip('Discover')}
          icon={activeTab === 1 ? faCompassFull : faCompass}
          to="/"
          active={activeTab === 1}
          onClick={() => setActiveTab(1)}
        />
        {/* always shown: Library has the AniList list when logged in, the
            imported local list otherwise (or how to import one) */}
        <Li
          text="Library"
          title={tip('Library')}
          icon={activeTab === 2 ? faBookmarkFull : faBookmark}
          to="/tab2"
          active={activeTab === 2}
          onClick={() => setActiveTab(2)}
        />
        <Li
          text="Recommended"
          title={tip('Recommended')}
          icon={activeTab === 7 ? faThumbsUpFull : faThumbsUp}
          to="/tab7"
          active={activeTab === 7}
          onClick={() => setActiveTab(7)}
        />
        <Li
          text="Recently Aired"
          title={tip('Recently Aired')}
          icon={activeTab === 5 ? faClockFull : faClock}
          to="/tab5"
          active={activeTab === 5}
          onClick={() => setActiveTab(5)}
        />
        <Li
          text="Release Calendar"
          title={tip('Release Calendar')}
          icon={activeTab === 6 ? faCalendarFull : faCalendar}
          to="/tab6"
          active={activeTab === 6}
          onClick={() => setActiveTab(6)}
        />
        <Li
          text="Search"
          title={tip('Search')}
          icon={activeTab === 3 ? faMagnifyingGlassPlus : faMagnifyingGlass}
          to="/tab3"
          active={activeTab === 3}
          onClick={() => setActiveTab(3)}
        />
        <UpdateItem sidebar={nav.sidebar} tip={tip} />
        <Li
          text="Settings"
          title={tip('Settings')}
          icon={faGear}
          to="/tab4"
          active={activeTab === 4}
          onClick={() => setActiveTab(4)}
        />
        {logged ? (
          <>
            <UserModal
              show={showUserModal}
              onClose={() => setShowUserModal(false)}
            />
            <div
              className="img-wrapper"
              title={tip('Profile')}
              onClick={() => {
                setShowUserModal(true);
              }}
            >
              <img src={avatar}></img>
              <span>Profile</span>
            </div>
          </>
        ) : (
          canLogIn && <LiLink
            text="Log-In"
            icon={faCircleUser}
            onClick={() => {
              setShowAuthCodeModal(true);
              ipcRenderer.send('open-login-url');
            }}
          />
        )}
        {(isAppImage || !isPackaged) && !logged && (
          <>
            <AuthCodeModal
              show={showAuthCodeModal}
              onClose={() => setShowAuthCodeModal(false)}
            />
            {/* <LiLink
              text="Insert auth code"
              icon={faLaptopCode}
              onClick={() => setShowAuthCodeModal(true)}
            /> */}
          </>
        )}
      </ul>
    </nav>
  );
};

export default MainNavbar;
