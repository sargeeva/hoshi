import './styles/Select.css';

import { faChevronDown } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import React, { useEffect, useRef, useState } from 'react';

import { useTopLayer } from './useTopLayer';

type Value = any | null;

interface Option {
  label: string;
  value: Value;
  /** a group title in the list (not selectable) */
  header?: boolean;
  /** a header: its group goes under the previous one instead of beside it */
  below?: boolean;
}

/** splits a list with header options into columns: [{ header, items }] */
export const groupOptions = <T extends { header?: boolean }>(options: T[]) => {
  const groups: { header: T | null; items: T[] }[] = [];
  options.forEach((option) => {
    if (option.header) groups.push({ header: option, items: [] });
    else {
      if (!groups.length) groups.push({ header: null, items: [] });
      groups[groups.length - 1].items.push(option);
    }
  });
  return groups;
};

/** the groups per column: one each, and the ones marked "below" under the one before */
export const groupColumns = <T extends { header?: boolean; below?: boolean }>(options: T[]) => {
  const columns: ReturnType<typeof groupOptions<T>>[] = [];
  groupOptions(options).forEach((group) => {
    if (group.header?.below && columns.length) columns[columns.length - 1].push(group);
    else columns.push([group]);
  });
  return columns;
};

interface SelectProps {
  options: Option[];
  selectedValue?: Value;
  onChange?: (value: Value) => void;
  className?: string;
  width?: number | string;
  zIndex?: number;
  selectedIndex?: number;
  /** greyed out, won't open (title explains why) */
  disabled?: boolean;
  title?: string;
}

export const Select: React.FC<SelectProps> = ({
  options,
  selectedValue,
  onChange,
  className = '',
  width,
  zIndex = 1,
  selectedIndex = -1,
  disabled = false,
  title,
}) => {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  // const [selectedOption, setSelectedOption] = useState<Option>();

  const selectRef = useRef<HTMLDivElement>(null);
  const grouped = options.some((option) => option.header);
  const listRef = useTopLayer(isOpen, selectRef, { align: grouped ? 'right' : 'left' });
  let label: string = '';

  const handleSelect = (option: Option) => {
    if (onChange) {
      label = option.label;
      onChange(option.value);
    }
    setIsOpen(false);
  };

  useEffect(() => {
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    } else {
      document.removeEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const handleClickOutside = (event: MouseEvent) => {
    if (
      selectRef.current &&
      !selectRef.current.contains(event.target as Node)
    ) {
      setIsOpen(false);
    }
  };

  // let selectedOption;
  const selectedOption = selectedIndex === -1 ? options.find(
    (option) => !option.header && option.value === selectedValue,
  ) : options[selectedIndex];
  label = selectedOption?.label ?? '';
  // if(selectedIndex === -1)
  //   setSelectedOption();
  // else
  //   setSelectedOption();

  return (
    <div
      ref={selectRef}
      className={`custom-select unselectable ${className} ${
        isOpen ? 'open-radius' : ''
      } ${disabled ? 'disabled' : ''}`}
      title={title}
      // an open list rises above the dropdowns below it (they'd cover it otherwise)
      style={{ minWidth: width, zIndex: isOpen ? 1000 : zIndex }}
      onClick={() => !disabled && setIsOpen(!isOpen)}
    >
      <div className="label">
        {label}
        <div className={`chevron ${isOpen ? 'down' : ''}`}>
          <FontAwesomeIcon className="i" icon={faChevronDown} />
        </div>
      </div>
      {isOpen && !grouped && (
        <div className="options-group" ref={listRef}>
          {options.map((option) => (
            <div
              key={option.value}
              className={`option ${selectedValue === option.value ? 'active' : ''}`}
              onClick={() => handleSelect(option)}
            >
              {option.label}
            </div>
          ))}
        </div>
      )}
      {/* grouped lists (sources): one column per group, side by side */}
      {isOpen && grouped && (
        <div className="options-group columns" ref={listRef}>
          {groupColumns(options).map((groups) => (
            <div className="option-column" key={groups[0].header?.value ?? ''}>
              {groups.map((group) => (
                <div className="option-group" key={group.header?.value ?? ''}>
                  {group.header && (
                    <div
                      className="option-header"
                      onClick={(event) => event.stopPropagation()}
                    >
                      {group.header.label}
                    </div>
                  )}
                  {group.items.map((option) => (
                    <div
                      key={option.value}
                      className={`option ${selectedValue === option.value ? 'active' : ''}`}
                      onClick={() => handleSelect(option)}
                    >
                      {option.label}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default Select;
