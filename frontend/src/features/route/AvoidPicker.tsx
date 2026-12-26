import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { searchAvoid } from '../../api';
import type { AvoidEntry, AvoidKind, AvoidSearchResult } from '../../types';
import { Badge, Checkbox, Input, NumberInput, type Tone } from '../../components/ui';
import { NO_SPINNER } from '../../lib/styles';

const KIND_LABEL: Record<AvoidKind, string> = { s: 'Sys', c: 'Const', r: 'Region', a: 'Alliance' };
const KIND_TONE: Record<AvoidKind, Tone> = { s: 'muted', c: 'info', r: 'accent', a: 'warn' };

/** Weight = how many extra jumps of detour avoiding this is worth. */
const FALLBACK_WEIGHT = 5;
const DEFAULT_WEIGHT: Record<AvoidKind, AvoidEntry['weight']> = { s: 5, c: 5, r: 5, a: 'hard' };

const keyOf = (e: { type: AvoidKind; id: number }) => `${e.type}:${e.id}`;

interface Props {
  value: AvoidEntry[];
  onChange: (next: AvoidEntry[]) => void;
}

/** Detour weight. Emptied, it falls back to the default; while "never" is on it is disabled. */
function WeightInput({
  entryKey,
  name,
  weight,
  onCommit,
}: {
  entryKey: string;
  name: string;
  weight: AvoidEntry['weight'];
  onCommit: (w: number) => void;
}) {
  const shared = {
    step: 0.5,
    className: `mono h-6 w-14 text-right disabled:opacity-50 ${NO_SPINNER}`,
    'aria-label': `Jumps of detour to avoid ${name}`,
    'data-testid': `avoid.weight.${entryKey}`,
  };
  return (
    <label className="flex items-center gap-1 text-label text-muted">
      {weight === 'hard' ? (
        <Input {...shared} type="number" disabled value="" placeholder="–" readOnly />
      ) : (
        <NumberInput
          {...shared}
          value={weight}
          onValueChange={onCommit}
          fallback={FALLBACK_WEIGHT}
          min={0}
          allow={(n) => n > 0}
        />
      )}
      jumps
    </label>
  );
}

export default function AvoidPicker({ value, onChange }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AvoidSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wrapRef = useRef<HTMLDivElement>(null);

  function cancelSearch() {
    generation.current++;
    clearTimeout(timerRef.current);
  }

  const dismiss = useCallback(() => {
    cancelSearch();
    setOpen(false);
  }, []);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) dismiss();
    };
    document.addEventListener('click', handler);
    return () => {
      cancelSearch();
      document.removeEventListener('click', handler);
    };
  }, [dismiss]);

  /** A failed search shows in the dropdown instead of looking like no matches. */
  async function fetchMatches(text: string, id: number): Promise<AvoidSearchResult[]> {
    try {
      const data = await searchAvoid(text);
      if (generation.current === id) setFailed(false);
      return data;
    } catch {
      if (generation.current === id) setFailed(true);
      return [];
    }
  }

  function handleInput(text: string) {
    setQuery(text);
    dismiss();
    if (text.trim().length < 2) return;
    const id = generation.current;
    timerRef.current = setTimeout(async () => {
      const rows = await fetchMatches(text.trim(), id);
      if (generation.current !== id) return;
      setResults(rows);
      setActive(0);
      setOpen(true);
    }, 250);
  }

  async function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      dismiss();
    } else if (e.key === 'ArrowDown' && open) {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp' && open) {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const text = query.trim();
      if (text.length < 2) return;
      // Enter can beat the debounce; fetch now rather than adding a stale row.
      const pending = !open;
      clearTimeout(timerRef.current);
      const id = ++generation.current;
      const rows = pending ? await fetchMatches(text, id) : results;
      if (id !== generation.current) return;
      const pick = rows[pending ? 0 : active];
      if (pick) {
        add(pick);
      } else {
        setResults(rows);
        setOpen(true);
      }
    }
  }

  function add(r: AvoidSearchResult) {
    setQuery('');
    dismiss();
    if (value.some((e) => keyOf(e) === keyOf(r))) return;
    onChange([...value, { type: r.type, id: r.id, name: r.name, weight: DEFAULT_WEIGHT[r.type] }]);
  }

  function setWeight(key: string, weight: AvoidEntry['weight']) {
    onChange(value.map((e) => (keyOf(e) === key ? { ...e, weight } : e)));
  }

  const taken = new Set(value.map(keyOf));

  return (
    <div ref={wrapRef}>
      <details className="my-1 text-label text-muted">
        <summary className="cursor-pointer text-accent" data-testid="avoid.help">How weights work</summary>
        Set the number of extra jumps a detour is worth. Never excludes matches regardless of detour length.
      </details>
        {value.length > 0 && (
          <ul className="mb-1 flex flex-col gap-1" data-testid="avoid.list">
            {value.map((e) => (
              <li
                key={keyOf(e)}
                className="flex items-center gap-2 rounded border border-line bg-panel-2 py-0.5 pl-1 pr-0.5 text-ui"
                data-testid={`avoid.entry.${keyOf(e)}`}
              >
                <Badge tone={KIND_TONE[e.type]}>{KIND_LABEL[e.type]}</Badge>
                <span className="min-w-0 flex-1 truncate" title={e.name}>
                  {e.name}
                </span>
                <WeightInput
                  entryKey={keyOf(e)}
                  name={e.name}
                  weight={e.weight}
                  onCommit={(w) => setWeight(keyOf(e), w)}
                />
                <label className="flex cursor-pointer items-center gap-1 text-label text-muted">
                  <Checkbox
                    checked={e.weight === 'hard'}
                    onChange={(ev) => setWeight(keyOf(e), ev.target.checked ? 'hard' : FALLBACK_WEIGHT)}
                    data-testid={`avoid.never.${keyOf(e)}`}
                  />
                  Never
                </label>
                <button
                  type="button"
                  onClick={() => onChange(value.filter((x) => keyOf(x) !== keyOf(e)))}
                  className="h-6 w-6 rounded text-muted hover:bg-line hover:text-fg"
                  aria-label={`Stop avoiding ${e.name}`}
                  data-testid={`avoid.remove.${keyOf(e)}`}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="relative flex flex-col">
        <Input
          type="text"
          value={query}
          onChange={(e) => handleInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="system, constellation, region or alliance"
          autoComplete="off"
          data-testid="avoid.search"
        />
        {open && (
          <div className="absolute left-0 right-0 top-full z-50 mt-px max-h-56 overflow-y-auto rounded border border-line bg-panel-2 shadow-lg">
            {failed && (
              <div className="px-2 py-1 text-ui text-bad" data-testid="avoid.search-failed">
                Avoid search failed. The backend may be down or running older code.
              </div>
            )}
            {!failed && results.length === 0 && (
              <div className="px-2 py-1 text-ui text-muted" data-testid="avoid.no-results">
                Nothing avoidable matches.
              </div>
            )}
            {results.map((r, i) => (
              <div
                key={keyOf(r)}
                onClick={() => add(r)}
                onMouseEnter={() => setActive(i)}
                data-active={i === active || undefined}
                className={`flex cursor-pointer items-center gap-2 px-2 py-1 text-ui ${i === active ? 'bg-line' : ''}`}
                data-testid={`avoid.option.${keyOf(r)}`}
              >
                <Badge tone={KIND_TONE[r.type]}>{KIND_LABEL[r.type]}</Badge>
                <span className="truncate">{r.name}</span>
                <span className="ml-auto shrink-0 text-label text-muted">
                  {taken.has(keyOf(r)) ? 'added' : r.detail}
                </span>
              </div>
            ))}
          </div>
        )}
        </div>

    </div>
  );
}
