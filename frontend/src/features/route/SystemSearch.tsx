import { useState, useRef, useEffect } from 'react';
import clsx from 'clsx';
import { searchSystems } from '../../api';
import type { SystemSearchResult } from '../../types';
import { secColor } from './format';
import { Field, Input, Mono } from '../../components/ui';

interface Props {
  label: string;
  /** Optional initial input value (used by RouteControls when hydrating
   *  saved preferences from localStorage). */
  defaultValue?: string;
  testId?: string;
  className?: string;
  onSelect: (id: number, name: string) => void;
}

export default function SystemSearch({ label, defaultValue = '', testId, className, onSelect }: Props) {
  const [query, setQuery] = useState(defaultValue);
  const [results, setResults] = useState<SystemSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, []);

  function handleInput(value: string) {
    setQuery(value);
    clearTimeout(timerRef.current);
    if (value.trim().length < 2) {
      setOpen(false);
      return;
    }
    timerRef.current = setTimeout(async () => {
      const data = await searchSystems(value.trim());
      setResults(data);
      setOpen(data.length > 0);
    }, 300);
  }

  function handleSelect(s: SystemSearchResult) {
    setQuery(s.name);
    setOpen(false);
    onSelect(s.id, s.name);
  }

  return (
    <div ref={wrapRef} className={clsx('relative', className)}>
      <Field label={label}>
        <Input
          type="text"
          value={query}
          onChange={(e) => handleInput(e.target.value)}
          placeholder="search systems"
          autoComplete="off"
          data-testid={testId ?? `search.${label.toLowerCase()}`}
        />
      </Field>
      {open && (
        <div className="absolute left-0 right-0 top-full z-50 mt-px max-h-48 overflow-y-auto rounded border border-line bg-panel shadow-lg">
          {results.map((s) => (
            <div
              key={s.id}
              onClick={() => handleSelect(s)}
              className="cursor-pointer px-2 py-1 text-ui hover:bg-panel-2"
              data-testid={`search.option.${s.id}`}
            >
              {s.name}{' '}
              <Mono className="font-semibold" >
                <span style={{ color: secColor(s.security) }}>({s.security.toFixed(1)})</span>
              </Mono>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
