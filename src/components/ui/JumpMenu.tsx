import { useEffect, useRef, useState } from 'react';
import { Search, CornerDownLeft, X } from 'lucide-react';
import type { appNavigation } from '../../routes/appRoutes';

interface JumpMenuProps {
  groups: typeof appNavigation;
  go: (path: string) => void;
  disabled: boolean;
}

export function JumpMenu({ groups, go, disabled }: JumpMenuProps) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);

  function show() {
    setQuery('');
    setIndex(0);
    dialog.current?.showModal();
    dialog.current?.querySelector('input')?.focus();
    list.current?.scrollTo(0, 0);
  }

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        disabled ||
        event.defaultPrevented ||
        event.isComposing ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== 'k'
      )
        return;
      if (
        document.querySelector('dialog[open]') ||
        Array.from(document.querySelectorAll('.t-dialog, .t-drawer')).some(
          (el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden',
        )
      )
        return;
      event.preventDefault();
      show();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [disabled]);

  const matches = groups
    .flatMap((group) => group.children.map((item) => ({ ...item, group: group.label })))
    .filter((item) => (item.group + item.label).includes(query.trim()));
  const current = matches[index] ? index : 0;

  function choose(path: string) {
    dialog.current?.close();
    go(path);
  }

  return (
    <>
      <button
        type="button"
        className="jump"
        onClick={show}
        aria-label="搜索菜单"
        aria-keyshortcuts="Control+k Meta+k"
        aria-haspopup="dialog"
      >
        <Search size={16} />
        <span>搜索菜单</span>
        <kbd>⌘ / Ctrl K</kbd>
      </button>
      <dialog
        ref={dialog}
        aria-label="搜索菜单"
        className="hc-jump"
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div>
          <div className="jump-field">
            <Search size={19} />
            <input
              placeholder="搜索菜单"
              aria-label="搜索菜单"
              value={query}
              role="combobox"
              aria-controls="jump-results"
              aria-expanded="true"
              aria-activedescendant={matches.length ? 'jump-' + current : undefined}
              onChange={(event) => {
                setQuery(event.target.value);
                setIndex(0);
                list.current?.scrollTo(0, 0);
              }}
              onKeyDown={(event) => {
                if (!matches.length || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
                  return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  choose(matches[current].path);
                }
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  const next =
                    (current + (event.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length;
                  setIndex(next);
                  list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
                }
              }}
            />
            <button type="button" aria-label="关闭搜索" onClick={() => dialog.current?.close()}>
              <X size={18} />
            </button>
          </div>
          <div ref={list} className="jump-list" role="listbox" aria-label="匹配菜单" id="jump-results">
            {matches.map(({ Icon, path, label, group }, i) => (
              <button
                type="button"
                key={path}
                tabIndex={-1}
                role="option"
                id={'jump-' + i}
                aria-selected={current === i}
                onClick={() => choose(path)}
                className={'jump-opt ' + (current === i ? 'current' : '')}
              >
                <Icon size={17} />
                {label}
                <small>{group}</small>
                {current === i && <CornerDownLeft size={14} />}
              </button>
            ))}
          </div>
          {!matches.length && (
            <p role="status" className="p-4 text-muted">
              未找到匹配的菜单
            </p>
          )}
        </div>
      </dialog>
    </>
  );
}
