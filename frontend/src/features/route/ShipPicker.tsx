import { useState, useEffect, useRef, useMemo } from 'react';
import { getCapShips } from '../../api';
import type { CapShip } from '../../types';
import { Field, Input, Mono } from '../../components/ui';

interface Props {
  /** Currently selected ship type name (e.g. "Nyx"). Empty string until picked. */
  value: string;
  /** JDC skill level — feeds the effective-range badge calculation. */
  jdcLevel: number;
  /** Called with the picked ship — caller stores both type_name and class_label. */
  onSelect: (ship: CapShip | null) => void;
}

export default function ShipPicker({ value, jdcLevel, onSelect }: Props) {
  const [query, setQuery] = useState(value);
  const [ships, setShips] = useState<CapShip[]>([]);
  const [selected, setSelected] = useState<CapShip | null>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    getCapShips().then((ships) => {
      if (cancelled) return;
      setShips(ships);
      // Mirror the old dropdown's default-to-first behavior so existing
      // tests + casual users don't see a "Please pick a ship" error.
      if (!value && ships.length > 0) {
        setQuery(ships[0].type_name);
        setSelected(ships[0]);
        onSelect(ships[0]);
      } else if (value) {
        const match = ships.find((s) => s.type_name === value);
        if (match) { setSelected(match); onSelect(match); }
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, []);

  // Match either the ship type name OR the class label (so "carrier" still
  // finds Archon, Thanatos, etc.). Empty query shows everything when focused.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ships;
    return ships.filter(
      (s) =>
        s.type_name.toLowerCase().includes(q) ||
        s.class_label.toLowerCase().includes(q),
    );
  }, [query, ships]);

  function commit(ship: CapShip) {
    setQuery(ship.type_name);
    setSelected(ship);
    setOpen(false);
    onSelect(ship);
  }

  // Effective range = base × (1 + 0.20 × JDC). Mirrors
  // src/stores/ship_store.py::get_effective_range so the badge updates
  // without a backend round-trip whenever JDC changes.
  const effRange = selected
    ? selected.base_range_ly * (1 + 0.2 * jdcLevel)
    : null;

  function handleKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        setOpen(true);
        return;
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => Math.min(filtered.length - 1, h + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => Math.max(0, h - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filtered[highlight]) commit(filtered[highlight]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  }

  return (
    <div ref={wrapRef} className="relative">
      <Field
        label="Ship"
        hint={
          selected && effRange != null ? (
            <span data-testid="ship-range-badge">
              Range <Mono className="font-semibold text-fg">{effRange.toFixed(1)} LY</Mono> · Fuel{' '}
              <Mono className="font-semibold text-fg">{selected.fuel_per_ly}/LY</Mono> · Fatigue{' '}
              <Mono className="font-semibold text-fg">×{selected.fatigue_multiplier}</Mono>
            </span>
          ) : undefined
        }
      >
        <Input
          type="text"
          value={query}
          onChange={(e) => {
            setSelected(null);
            onSelect(null);
            setQuery(e.target.value);
            setOpen(true);
            setHighlight(0);
          }}
          onBlur={() => setOpen(false)}
          onFocus={() => setOpen(true)}
          onKeyDown={handleKey}
          placeholder="Archon, Nyx, Naglfar…"
          autoComplete="off"
          data-testid="ship-picker-input"
        />
      </Field>
      {open && filtered.length > 0 && (
        <div className="absolute left-0 right-0 top-full z-50 mt-px max-h-64 overflow-y-auto rounded border border-line bg-panel shadow-lg">
          {filtered.map((s, i) => (
            <div
              key={s.type_id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => commit(s)}
              onMouseEnter={() => setHighlight(i)}
              data-testid="ship-picker-option"
              data-ship-name={s.type_name}
              className={`flex cursor-pointer items-baseline justify-between px-2 py-1 text-ui ${
                i === highlight ? 'bg-panel-2' : ''
              }`}
            >
              <span>{s.type_name}</span>
              <span className="text-label text-muted">
                {s.class_label} · <Mono>{s.base_range_ly} LY</Mono>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
