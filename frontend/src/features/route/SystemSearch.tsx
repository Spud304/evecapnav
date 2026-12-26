import { useState, useRef, useEffect, useId } from 'react';
import clsx from 'clsx';
import { searchSystems } from '../../api';
import type { SystemSearchResult } from '../../types';
import { secColor } from './format';
import { Field, Input, Mono } from '../../components/ui';

interface Props {
  label: string;
  defaultValue?: string;
  testId?: string;
  className?: string;
  onSelect: (id: number | null, name: string) => void;
}

export default function SystemSearch({ label, defaultValue = '', testId, className, onSelect }: Props) {
  const list = useId();
  const [query, setQuery] = useState(defaultValue);
  const [results, setResults] = useState<SystemSearchResult[]>([]);
  const [message, setMessage] = useState('');
  const [active, setActive] = useState(-1);
  const request = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => {
    clearTimeout(timer.current);
    request.current++;
  }, []);

  function dismiss() {
    clearTimeout(timer.current);
    request.current++;
    setResults([]);
    setActive(-1);
    setMessage('');
  }

  function search(value: string) {
    dismiss();
    if (value.trim().length < 2) return;
    const id = request.current;
    timer.current = setTimeout(async () => {
      try {
        const rows = await searchSystems(value.trim());
        if (request.current !== id) return;
        setResults(rows);
        if (!rows.length) setMessage('No matching systems.');
      } catch {
        if (request.current === id) setMessage('Search failed. Try again.');
      }
    }, 300);
  }

  function select(s: SystemSearchResult) {
    dismiss();
    setQuery(s.name);
    onSelect(s.id, s.name);
  }

  return (
    <div className={clsx('relative', className)}>
      <Field label={label}>
        <Input
          role="combobox"
          aria-label={label}
          aria-autocomplete="list"
          aria-expanded={results.length > 0}
          aria-controls={list}
          aria-activedescendant={active >= 0 ? list + '-' + active : undefined}
          value={query}
          onBlur={dismiss}
          onChange={(e) => {
            setQuery(e.target.value);
            if (defaultValue) onSelect(null, '');
            search(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') dismiss();
            if (e.key === 'Enter' && results.length) {
              e.preventDefault();
              select(results[Math.max(active, 0)]);
            }
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            if (!results.length) return search(query);
            const next = e.key === 'ArrowDown'
              ? (active + 1) % results.length
              : active <= 0 ? results.length - 1 : active - 1;
            setActive(next);
            document.getElementById(list + '-' + next)?.scrollIntoView({ block: 'nearest' });
          }}
          placeholder="search systems"
          autoComplete="off"
          data-testid={testId ?? 'search.' + label.toLowerCase()}
        />
      </Field>
      {message && <div role="status" className="text-ui text-muted">{message}</div>}
      <div id={list} role="listbox" aria-label={label} hidden={!results.length}
        className="absolute left-0 right-0 top-full z-50 mt-px max-h-48 overflow-y-auto rounded border border-line bg-panel shadow-lg">
        {results.map((s, i) => (
          <div
            key={s.id}
            id={list + '-' + i}
            role="option"
            aria-selected={active === i}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => select(s)}
            className={clsx('cursor-pointer px-2 py-1 text-ui', active === i ? 'bg-accent text-accent-fg' : 'hover:bg-panel-2')}
            data-testid={'search.option.' + s.id}
          >
            {s.name}{' '}
            <Mono className="font-semibold">
              <span style={{ color: active === i ? undefined : secColor(s.security) }}>({s.security.toFixed(1)})</span>
            </Mono>
          </div>
        ))}
      </div>
    </div>
  );
}
