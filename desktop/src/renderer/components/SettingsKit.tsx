import './styles/SettingsKit.css';

import React, { createContext, useContext, useState } from 'react';

import Select from './Select';

/**
 * The building blocks of the Settings pages: groups (cards with a title) made
 * of rows (name, explanation, control). While something is typed in the
 * search box only the rows that mention it are rendered; a group whose title
 * matches shows all of its rows.
 */

export interface Option {
  label: string;
  value: any;
  header?: boolean;
  /** a header: its group goes under the previous one (see groupColumns) */
  below?: boolean;
}

/**
 * query: what's typed in the search box; all: this group matches as a whole;
 * where: the page and group a row is in ("torrent resolution" finds it there)
 */
export const SettingsSearch = createContext<{ query: string; all: boolean; where?: string }>({
  query: '',
  all: false,
});

const textOf = (node: React.ReactNode): string => {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (React.isValidElement(node)) return textOf((node.props as any).children);
  return String(node);
};

/** every word typed has to be in there somewhere */
const matches = (query: string, ...texts: React.ReactNode[]) => {
  const text = texts.map(textOf).join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => text.includes(word));
};

const useVisible = (...texts: React.ReactNode[]) => {
  const { query, all, where } = useContext(SettingsSearch);
  if (!query || all) return true;
  // something of its own has to match, not only the page's name
  const own = query.split(/\s+/).some((word) => word && matches(word, ...texts));
  return own && matches(query, where, ...texts);
};

export const Group: React.FC<{
  title: string;
  hint?: React.ReactNode;
  keywords?: string;
  /** buttons on the right of the title */
  actions?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ title, hint, keywords, actions, children }) => {
  const { query, all, where } = useContext(SettingsSearch);
  const whole = all || (!!query && matches(query, title, keywords));
  const place = [where, title].filter(Boolean).join(' ');
  return (
    <section className="settings-group">
      <div className="group-head">
        <div>
          <h3>{title}</h3>
          {hint && <p>{hint}</p>}
        </div>
        {actions}
      </div>
      <SettingsSearch.Provider value={{ query, all: whole, where: place }}>
        <div className="group-body">{children}</div>
      </SettingsSearch.Provider>
    </section>
  );
};

/** anything in a group that isn't a row (a form, a note) */
export const Extra: React.FC<{ keywords?: string; children: React.ReactNode }> = ({ keywords, children }) =>
  useVisible(keywords) ? <div className="settings-extra">{children}</div> : null;

export const Element: React.FC<{
  label: React.ReactNode;
  hint?: React.ReactNode;
  keywords?: string;
  children?: React.ReactNode;
  onClick?: () => void;
}> = ({ label, hint, keywords, children, onClick }) => {
  if (!useVisible(label, hint, keywords)) return null;
  return (
    <div className={`item${onClick ? ' clickable' : ''}`} onClick={onClick}>
      <div className="item-text">
        <p>{label}</p>
        {hint && <div className="item-hint">{hint}</div>}
      </div>
      {children}
    </div>
  );
};

/** a row whose form only shows after pressing its button */
export const Disclosure: React.FC<{
  label: string;
  hint?: React.ReactNode;
  keywords?: string;
  button: string;
  startOpen?: boolean;
  children: React.ReactNode;
}> = ({ label, hint, keywords, button, startOpen = false, children }) => {
  const [open, setOpen] = useState<boolean>(startOpen);
  if (!useVisible(label, hint, keywords)) return null;
  return (
    <div className="settings-disclosure">
      <SettingsSearch.Provider value={{ query: '', all: true }}>
        <Element label={label} hint={hint}>
          <div className="custom-source-actions">
            <button aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Close' : button}
            </button>
          </div>
        </Element>
        {open && children}
      </SettingsSearch.Provider>
    </div>
  );
};

export const Switch: React.FC<{ label: string; checked: boolean; onChange: () => void }> = ({
  label,
  checked,
  onChange,
}) => (
  <label className="switch">
    <input type="checkbox" aria-label={label} checked={checked} onChange={onChange} />
    <span className="slider round"></span>
  </label>
);

export const CheckboxElement: React.FC<{
  label: string;
  hint?: React.ReactNode;
  keywords?: string;
  checked: boolean;
  onChange: () => void;
}> = ({ label, hint, keywords, checked, onChange }) => (
  <Element label={label} hint={hint} keywords={keywords}>
    <Switch label={label} checked={checked} onChange={onChange} />
  </Element>
);

export const SelectElement: React.FC<{
  label: string;
  hint?: React.ReactNode;
  keywords?: string;
  value: number | string;
  options: Option[];
  width?: number;
  zIndex?: number;
  disabled?: boolean;
  title?: string;
  onChange: (value: any) => void;
}> = ({ label, hint, keywords, value, options, width = 140, zIndex = 1, disabled, title, onChange }) => (
  <Element label={label} hint={hint} keywords={keywords}>
    <Select
      className="item-select"
      zIndex={zIndex}
      options={[...options]}
      selectedValue={value}
      onChange={onChange}
      width={width}
      disabled={disabled}
      title={title}
    />
  </Element>
);
