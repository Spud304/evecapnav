import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { searchAvoid } from '../../api';
import type { AvoidEntry, AvoidKind, AvoidSearchResult } from '../../types';
import { Badge, Checkbox, Field, Input, type Tone } from '../../components/ui';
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

/** Free-typed weight. Keeps its own text so the field can be cleared mid-edit;
 *  only positive numbers are committed, and blur snaps back to the last good one. */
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
  const [raw, setRaw] = useState(weight === 'hard' ? '' : String(weight));
  const never = weight === 'hard';
  return (
    <label className="flex items-center gap-1 text-label text-muted">
      <Input
        type="number"
        min={0}
        step={0.5}
        disabled={never}
        value={never ? '' : raw}
        placeholder={never ? '–' : undefined}
        onChange={(ev) => {
          setRaw(ev.target.value);
          const n = Number(ev.target.value);
          if (ev.target.value !== '' && Number.isFinite(n) && n > 0) onCommit(n);
        }}
        onBlur={() => setRaw(never ? '' : String(weight))}
        className={`mono h-6 w-14 text-right disabled:opacity-50 ${NO_SPINNER}`}
        aria-label={`Jumps of detour to avoid ${name}`}
        data-testid={`avoid.weight.${entryKey}`}
      />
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
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, []);

  /** A failed search shows in the dropdown instead of looking like no matches. */
  async function fetchMatches(text: string): Promise<AvoidSearchResult[]> {
    try {
      const data = await searchAvoid(text);
      setFailed(false);
      return data;
    } catch {
      setFailed(true);
      return [];
    }
  }

  function handleInput(text: string) {
    setQuery(text);
    clearTimeout(timerRef.current);
    if (text.trim().length < 2) {
      setOpen(false);
      return;
    }
    timerRef.current = setTimeout(async () => {
      setResults(await fetchMatches(text.trim()));
      setActive(0);
      setOpen(true);
    }, 250);
  }

  async function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      setOpen(false);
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
      const rows = pending ? await fetchMatches(text) : results;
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
    setOpen(false);
    if (value.some((e) => keyOf(e) === keyOf(r))) return;
    onChange([...value, { type: r.type, id: r.id, name: r.name, weight: DEFAULT_WEIGHT[r.type] }]);
  }

  function setWeight(key: string, weight: AvoidEntry['weight']) {
    onChange(value.map((e) => (keyOf(e) === key ? { ...e, weight } : e)));
  }

  const taken = new Set(value.map(keyOf));

  return (
    <div ref={wrapRef}>
      <Field
        label="Avoid"
        hint="Enter adds the top match. The number is how many extra jumps a detour around it is worth. Origin and destination are always allowed."
      >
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
                  // Remount when Never flips so the text re-seeds from the new weight.
                  key={e.weight === 'hard' ? 'never' : 'num'}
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
                  never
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
      </Field>
    </div>
  );
}
