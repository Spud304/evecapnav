import { useState, useRef, useLayoutEffect } from 'react';
import SystemSearch from './SystemSearch';
import ShipPicker from './ShipPicker';
import AvoidPicker from './AvoidPicker';
import { planRouteSSE } from '../../api';
import { loadPrefs, savePrefs, clearPrefs } from '../../utils/persistence';
import { encodeAvoid, parseFatigueInput, formatTime } from './format';
import type { CapShip, AvoidEntry, RouteResult } from '../../types';
import { Button, Checkbox, Field, Input, NumberInput, Panel, Select } from '../../components/ui';
import { NO_SPINNER } from '../../lib/styles';

const DEFAULT_GATE_COST = 5;
const MAX_STOPS = 12;

/** One row of the stop list. `key` is stable across reorders so each row keeps its typed text. */
interface Stop {
  key: number;
  id: number | null;
  name: string;
}

let stopKeySeq = 0;
const newStop = (id: number | null = null, name = ''): Stop => ({ key: stopKeySeq++, id, name });

const DEFAULT_WEIGHTS = {
  base_system_cost: 200,
  distance_exponent: 1.5,
  danger_weight: 600,
  jumps_weight: 60,
  activity_weight: 30,
  dead_end_penalty: 100,
  pos_moon_bonus: 5,
  wait_weight: 0.2,
};

// Slider mapping: 0 (Quickest) → wait_weight 0.05; 100 (Least Jumps) → 20.
// Linear scale; default 0.2 lands near the "Quickest" end which mirrors the
// pre-multi-label behavior (small fatigue penalty).
const WAIT_WEIGHT_MIN = 0.05;
const WAIT_WEIGHT_MAX = 20;
const sliderToWaitWeight = (s: number): number => {
  // Round to 2 dp at the source so the override-input display and the
  // slider label stay clean (otherwise an IEEE float like 1.4465000000000001
  // leaks into the number input). 2 dp gives 1996 distinct slider values
  // across [0.05, 20], which is finer than the cost model's sensitivity.
  const raw = WAIT_WEIGHT_MIN + (s / 100) * (WAIT_WEIGHT_MAX - WAIT_WEIGHT_MIN);
  return Math.round(raw * 100) / 100;
};
const waitWeightToSlider = (w: number): number => {
  const raw = ((w - WAIT_WEIGHT_MIN) / (WAIT_WEIGHT_MAX - WAIT_WEIGHT_MIN)) * 100;
  return Math.max(0, Math.min(100, raw));
};

export type RouteParams = Parameters<typeof planRouteSSE>[0] & {
  jf_skill: number;
  shipName: string;
  fuelName?: string;
};

interface Props {
  loading: boolean;
  onInvalidate: () => void;
  onReset: () => void;
  onResult: (result: RouteResult, params: RouteParams) => void;
  onError: (msg: string) => void;
  onProgress: (msg: string) => void;
  /** Fires whenever the user picks an origin or destination from the
   *  autocomplete, so the parent can pan/focus the map there. */
  onSystemFocus?: (id: number | null) => void;
}

/** Inline label + number input row for the advanced cost weights. */
function WeightRow({
  label,
  value,
  onChange,
  fallback,
  min,
  max,
  step,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  fallback: number;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-ui">
      <span>{label}</span>
      <NumberInput
        data-testid={'route.weight.' + label.toLowerCase().split(' ')[0]}
        value={value}
        onValueChange={onChange}
        fallback={fallback}
        min={min}
        max={max}
        step={step}
        className={`mono w-20 ${NO_SPINNER}`}
      />
    </label>
  );
}

export default function RouteControls({ loading, onInvalidate, onReset, onResult, onError, onProgress, onSystemFocus }: Props) {
  // Hydrate from localStorage on first render. SystemSearch and ShipPicker
  // both accept the resolved name as a defaultValue so the displayed text
  // round-trips correctly.
  const [initialPrefs] = useState(loadPrefs);
  const [stops, setStops] = useState<Stop[]>(() => {
    const saved =
      Array.isArray(initialPrefs.stops) && initialPrefs.stops.length >= 2
        ? initialPrefs.stops
        : [
            { id: initialPrefs.originId ?? null, name: initialPrefs.originName ?? '' },
            { id: initialPrefs.destId ?? null, name: initialPrefs.destName ?? '' },
          ];
    return saved.map((s) => newStop(s.id ?? null, s.name ?? ''));
  });
  const [shipClass, setShipClass] = useState(initialPrefs.shipClass ?? '');
  const [fuelName, setFuelName] = useState<string>();
  const [shipName, setShipName] = useState(initialPrefs.shipName ?? '');
  const [jdc, setJdc] = useState(initialPrefs.jdc ?? 5);
  const [jfc, setJfc] = useState(initialPrefs.jfc ?? 4);
  const [fatigue, setFatigue] = useState(initialPrefs.initialFatigue ?? 0);
  const [fatigueRaw, setFatigueRaw] = useState(
    (initialPrefs.initialFatigue ?? 0) > 0
      ? formatTime(initialPrefs.initialFatigue ?? 0)
      : '',
  );
  const [fatigueError, setFatigueError] = useState(false);
  const [mode, setMode] = useState<'safe' | 'direct' | 'pos'>(
    initialPrefs.mode ?? 'direct',
  );
  const [jfSkill, setJfSkill] = useState(initialPrefs.jfSkill ?? 4);
  const [avoid, setAvoid] = useState<AvoidEntry[]>(
    Array.isArray(initialPrefs.avoid) ? initialPrefs.avoid : [],
  );
  const [avoidLowsec, setAvoidLowsec] = useState(initialPrefs.avoidLowsec ?? false);
  const esRef = useRef<EventSource | null>(null);

  const [gateMode, setGateMode] = useState<'off' | 'interregional' | 'all'>(
    initialPrefs.gateMode ?? 'off',
  );
  const [gateEquivalentJumps, setGateEquivalentJumps] = useState(
    initialPrefs.gateEquivalentJumps ?? DEFAULT_GATE_COST,
  );
  const [showAvoid, setShowAvoid] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [baseSystemCost, setBaseSystemCost] = useState(DEFAULT_WEIGHTS.base_system_cost);
  const [distanceExponent, setDistanceExponent] = useState(DEFAULT_WEIGHTS.distance_exponent);
  const [dangerWeight, setDangerWeight] = useState(DEFAULT_WEIGHTS.danger_weight);
  const [jumpsWeight, setJumpsWeight] = useState(DEFAULT_WEIGHTS.jumps_weight);
  const [activityWeight, setActivityWeight] = useState(DEFAULT_WEIGHTS.activity_weight);
  const [deadEndPenalty, setDeadEndPenalty] = useState(DEFAULT_WEIGHTS.dead_end_penalty);
  const [posMoonBonus, setPosMoonBonus] = useState(DEFAULT_WEIGHTS.pos_moon_bonus);
  const [waitWeight, setWaitWeight] = useState(
    initialPrefs.waitWeight ?? DEFAULT_WEIGHTS.wait_weight,
  );

  const stopLabel = (i: number) =>
    i === 0 ? 'Origin' : i === stops.length - 1 ? 'Destination' : `Stop ${i}`;

  function moveStop(i: number, by: -1 | 1) {
    setStops((prev) => {
      const next = [...prev];
      [next[i], next[i + by]] = [next[i + by], next[i]];
      return next;
    });
  }

  function handleShipPick(ship: CapShip | null) {
    setShipName(ship?.type_name ?? '');
    setFuelName(ship?.fuel_name ?? undefined);
    setShipClass(ship?.class_label ?? '');
  }

  // Commit selections synchronously so an immediate refresh cannot restore an old ID.
  useLayoutEffect(() => {
    savePrefs({
      stops: stops.map(({ id, name }) => ({ id, name })),
      shipName: shipName || undefined,
      shipClass: shipClass || undefined,
      jdc,
      jfc,
      jfSkill,
      initialFatigue: fatigue,
      mode,
      gateMode,
      gateEquivalentJumps,
      avoidLowsec,
      avoid,
      waitWeight,
    });
  }, [stops, shipName, shipClass, jdc, jfc, jfSkill, fatigue, mode, gateMode, gateEquivalentJumps, avoidLowsec, avoid, waitWeight]);

  function handleResetAll() {
    if (avoid.length && !window.confirm('Reset planner? This removes all saved avoid entries and route settings.')) return;
    clearPrefs();
    onReset();
  }

  const params: RouteParams = {
    shipName,
    fuelName,
    jf_skill: jfSkill,
    waypoints: stops.map((s) => s.id ?? 0),
    ship_class: shipClass,
    jdc_level: jdc,
    jfc_level: jfc,
    initial_fatigue: fatigue,
    mode,
    avoid: encodeAvoid(avoid),
    avoid_lowsec: avoidLowsec,
    gate_mode: gateMode,
    gate_equivalent_jumps: gateEquivalentJumps,
    base_system_cost: baseSystemCost,
    distance_exponent: distanceExponent,
    danger_weight: dangerWeight,
    jumps_weight: jumpsWeight,
    activity_weight: activityWeight,
    dead_end_penalty: deadEndPenalty,
    pos_moon_bonus: posMoonBonus,
    wait_weight: waitWeight,
  };

  const overrides = (Object.keys(DEFAULT_WEIGHTS) as (keyof typeof DEFAULT_WEIGHTS)[])
    .filter((key) => params[key] !== DEFAULT_WEIGHTS[key]).length;
  const hard = avoid.filter((entry) => entry.weight === 'hard');
  const snapshot = JSON.stringify([params, fatigueError]);
  useLayoutEffect(() => {
    onInvalidate();
    return () => {
      esRef.current?.close();
      esRef.current = null;
    };
  }, [snapshot, onInvalidate]);

  function handlePlan() {
    if (!stops[0].id || !stops[stops.length - 1].id) {
      onError('Please select both origin and destination systems.');
      return;
    }
    const emptyStop = stops.findIndex((s) => !s.id);
    if (emptyStop !== -1) {
      onError(`${stopLabel(emptyStop)} has no system selected. Pick one from the list or remove the stop.`);
      return;
    }
    const { waypoints } = params;
    const repeat = waypoints.findIndex((id, i) => i > 0 && id === waypoints[i - 1]);
    if (repeat !== -1) {
      onError(`${stopLabel(repeat)} is the same system as the stop before it.`);
      return;
    }
    if (!shipClass) {
      onError('Please pick a ship.');
      return;
    }
    if (fatigueError) {
      onError('Initial fatigue is in an unrecognized format. Use “1h 30m” or a number of minutes.');
      return;
    }

    esRef.current?.close();

    onProgress('Connecting...');

    const stream = planRouteSSE(
      params,
      {
        onProgress: (msg) => { if (esRef.current === stream) onProgress(msg); },
        onResult: (result) => {
          if (esRef.current !== stream) return;
          esRef.current = null;
          if (result.error && !result.steps?.length) {
            const isNoRoute = /no route/i.test(result.error);
            // Multi-stop routes name the failed leg: "No route found from A to B".
            const base = result.error.replace(/\.$/, '');
            if (isNoRoute && avoid.some((a) => a.weight === 'hard')) {
              onError(
                `${base} with the “Never” avoid entries in place. Try a jump weight instead of Never, or remove one.`,
              );
            } else if (isNoRoute && avoidLowsec) {
              onError(
                `${base} with low-sec avoidance on. Try allowing low-sec systems, enabling stargate jumps, or a longer-range ship class.`,
              );
            } else if (isNoRoute && gateMode === 'off') {
              onError(
                `${base} at this ship’s jump range. Try enabling stargate jumps, or use a longer-range ship class.`,
              );
            } else if (isNoRoute && gateMode === 'interregional') {
              onError(
                `${base}. Try All null/low gates.`,
              );
            } else if (isNoRoute) {
              onError(
                `${base}. The systems may not be connected via stargates — verify they are all in null/low sec.`,
              );
            } else {
              onError(result.error);
            }
          } else {
            onResult(result, params);
          }
        },
        onError: (msg) => {
          if (esRef.current !== stream) return;
          esRef.current = null;
          onError(msg);
        },
      },
    );
    esRef.current = stream;
  }

  function resetWeights() {
    setBaseSystemCost(DEFAULT_WEIGHTS.base_system_cost);
    setDistanceExponent(DEFAULT_WEIGHTS.distance_exponent);
    setDangerWeight(DEFAULT_WEIGHTS.danger_weight);
    setJumpsWeight(DEFAULT_WEIGHTS.jumps_weight);
    setActivityWeight(DEFAULT_WEIGHTS.activity_weight);
    setDeadEndPenalty(DEFAULT_WEIGHTS.dead_end_penalty);
    setPosMoonBonus(DEFAULT_WEIGHTS.pos_moon_bonus);
    setWaitWeight(DEFAULT_WEIGHTS.wait_weight);
  }

  const isJf = shipClass === 'Jump Freighter';
  const levels = [0, 1, 2, 3, 4, 5];

  return (
    <Panel title="Parameters" testId="route.params" bodyClassName="flex flex-col gap-2">
      <div className="flex flex-col gap-2" data-testid="route.stops">
        {stops.map((stop, i) => {
          const middle = i > 0 && i < stops.length - 1;
          const iconBtn = 'h-7 w-6 rounded border border-line text-muted hover:border-muted hover:text-fg disabled:opacity-30 disabled:hover:border-line disabled:hover:text-muted';
          return (
            <div key={stop.key} className="flex items-end gap-1" data-testid={`route.stop.${i}`}>
              <SystemSearch
                label={stopLabel(i)}
                testId={i === 0 ? 'search.origin' : middle ? `search.stop.${i}` : 'search.destination'}
                className="min-w-0 flex-1"
                defaultValue={stop.name}
                onSelect={(id, name) => {
                  setStops((prev) => prev.map((s) => (s.key === stop.key ? { ...s, id, name } : s)));
                  onSystemFocus?.(id);
                }}
              />
              {stops.length > 2 && (
                <>
                  <button
                    type="button"
                    className={iconBtn}
                    disabled={i === 0}
                    onClick={() => moveStop(i, -1)}
                    aria-label={`Move ${stopLabel(i)} up`}
                    title="visit earlier"
                    data-testid={`route.stop-up.${i}`}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className={iconBtn}
                    disabled={i === stops.length - 1}
                    onClick={() => moveStop(i, 1)}
                    aria-label={`Move ${stopLabel(i)} down`}
                    title="visit later"
                    data-testid={`route.stop-down.${i}`}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className={iconBtn}
                    onClick={() => setStops((prev) => prev.filter((s) => s.key !== stop.key))}
                    aria-label={`Remove ${stopLabel(i)}`}
                    title="remove this stop"
                    data-testid={`route.stop-remove.${i}`}
                  >
                    ×
                  </button>
                </>
              )}
            </div>
          );
        })}
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            className="-ml-2.5"
            disabled={stops.length >= MAX_STOPS}
            onClick={() => setStops((prev) => [...prev, newStop()])}
            data-testid="route.add-stop"
          >
            + Add stop
          </Button>
          {stops.length > 2 && (
            <span className="text-label text-muted">Stops are visited in this order.</span>
          )}
        </div>
      </div>
      <ShipPicker value={shipName} jdcLevel={jdc} onSelect={handleShipPick} />
      <div className={`grid gap-3 ${isJf ? 'grid-cols-3' : 'grid-cols-2'}`}>
        <Field label="JDC level">
          <Select value={jdc} onChange={(e) => setJdc(Number(e.target.value))} data-testid="route.jdc">
            {levels.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="JFC level">
          <Select value={jfc} onChange={(e) => setJfc(Number(e.target.value))} data-testid="route.jfc">
            {levels.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </Select>
        </Field>
        {isJf && (
          <Field label="JF skill">
            <Select value={jfSkill} onChange={(e) => setJfSkill(Number(e.target.value))} data-testid="route.jf-skill">
              {levels.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>

      <Field
        label="Initial fatigue"
        hint={
          fatigueError ? (
            <span className="text-bad">
              Unrecognized format. Try 1h 30m.
            </span>
          ) : (
            undefined
          )
        }
      >
        <Input
          type="text"
          value={fatigueRaw}
          invalid={fatigueError}
          onChange={(e) => {
            const raw = e.target.value;
            setFatigueRaw(raw);
            const parsed = parseFatigueInput(raw);
            if (Number.isNaN(parsed)) {
              setFatigueError(true);
            } else {
              setFatigueError(false);
              setFatigue(parsed);
            }
          }}
          placeholder="1h 30m"
          className="mono"
          data-testid="initial-fatigue-input"
        />
      </Field>

      <div className="grid grid-cols-2 gap-2">
        <Field label="Mode">
          <Select
            value={mode}
            onChange={(e) => setMode(e.target.value as 'safe' | 'direct' | 'pos')}
            data-testid="route.mode"
          >
            <option value="safe">Safe</option>
            <option value="direct">Direct</option>
            <option value="pos">POS hopping</option>
          </Select>
        </Field>

        <Field label="Gates">
          <Select
            value={gateMode}
            onChange={(e) => setGateMode(e.target.value as 'off' | 'interregional' | 'all')}
            data-testid="route.gate-mode"
          >
            <option value="off">Off</option>
            <option value="interregional">Inter-regional</option>
            <option value="all">All null/low</option>
          </Select>
        </Field>
      </div>
      {gateMode !== 'off' && (
        <Field label="Gate cost (jumps)">
          <NumberInput
            value={gateEquivalentJumps}
            onValueChange={setGateEquivalentJumps}
            fallback={DEFAULT_GATE_COST}
            min={0}
            step={0.5}
            className={`mono ${NO_SPINNER}`}
            data-testid="route.gate-cost"
          />
        </Field>
      )}

      <label className="flex cursor-pointer items-center gap-2 text-ui">
        <Checkbox checked={avoidLowsec} onChange={(e) => setAvoidLowsec(e.target.checked)} data-testid="avoid-lowsec-toggle" />
        Avoid low-sec
        {avoidLowsec && <span className="text-label text-muted">Except listed stops</span>}
      </label>

      <div className="border-t border-line pt-2">
        <label htmlFor="preference" className="text-label text-muted">Route preference</label>
        <input
          type="range" id="preference"
          min={0}
          max={100}
          step={1}
          value={waitWeightToSlider(waitWeight)}
          onChange={(e) => setWaitWeight(sliderToWaitWeight(Number(e.target.value)))}
          className="w-full accent-[var(--accent)]"
          list="wait-weight-stops"
          data-testid="route.preference"
        />
        <datalist id="wait-weight-stops">
          <option value="0" label="Quickest" />
          <option value="50" label="Balanced" />
          <option value="100" label="Fewest jumps" />
        </datalist>
        <div className="grid grid-cols-3 text-label text-muted">
          <span className="text-left">Quickest</span>
          <span className="text-center">Balanced</span>
          <span className="text-right">Fewest jumps</span>
        </div>
      </div>

      <div className="border-t border-line pt-2">
        <button type="button" aria-expanded={showAvoid} data-testid="avoid.toggle"
          className="text-ui text-accent hover:underline" onClick={() => setShowAvoid(!showAvoid)}>
          {showAvoid ? '▾' : '▸'} Avoid ({avoid.length})
        </button>
        {hard.length > 0 && (
          <div className="break-words text-label font-semibold text-fg" data-testid="avoid.hard">
            Never · {hard.map((a) => a.name).join(', ')}
          </div>
        )}
        {(showAvoid || hard.length > 0) && <div className="text-label text-muted">Origin, destination and listed stops are allowed.</div>}
        {showAvoid && <AvoidPicker value={avoid} onChange={setAvoid} />}
      </div>
      {mode !== 'direct' && (
        <div className="border-t border-line pt-2">
          <button
            type="button"
            onClick={() => setShowAdvanced(!showAdvanced)}
            className="text-ui text-accent hover:underline"
            aria-expanded={showAdvanced}
            data-testid="route.advanced-toggle"
          >
            {showAdvanced ? '▾' : '▸'} Advanced{overrides > 0 && ` · ${overrides} custom`}
          </button>
          {showAdvanced && (
            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2">
              <WeightRow label="Base system cost" value={baseSystemCost} fallback={DEFAULT_WEIGHTS.base_system_cost} onChange={setBaseSystemCost} min={0} />
              <WeightRow label="Distance exponent" value={distanceExponent} fallback={DEFAULT_WEIGHTS.distance_exponent} onChange={setDistanceExponent} min={1} max={3} step={0.1} />
              <WeightRow label="Danger weight" value={dangerWeight} fallback={DEFAULT_WEIGHTS.danger_weight} onChange={setDangerWeight} min={0} />
              <WeightRow label="Jumps weight" value={jumpsWeight} fallback={DEFAULT_WEIGHTS.jumps_weight} onChange={setJumpsWeight} min={0} />
              <WeightRow label="Activity weight" value={activityWeight} fallback={DEFAULT_WEIGHTS.activity_weight} onChange={setActivityWeight} min={0} />
              <WeightRow label="Wait weight (override)" value={waitWeight} fallback={DEFAULT_WEIGHTS.wait_weight} onChange={setWaitWeight} min={0} step={0.05} />
              {mode === 'safe' && (
                <WeightRow label="Dead-end penalty" value={deadEndPenalty} fallback={DEFAULT_WEIGHTS.dead_end_penalty} onChange={setDeadEndPenalty} min={0} />
              )}
              {mode === 'pos' && (
                <WeightRow label="Moon bonus" value={posMoonBonus} fallback={DEFAULT_WEIGHTS.pos_moon_bonus} onChange={setPosMoonBonus} min={0} />
              )}
            </div>
          )}
        </div>
      )}

      <div className="sticky bottom-0 flex flex-wrap items-center gap-1 border-t border-line bg-panel pt-2">
        <Button variant="primary" onClick={handlePlan} disabled={loading} data-testid="route.plan">
          {loading ? 'Planning…' : 'Plan route'}
        </Button>
        <Button variant="ghost" onClick={handleResetAll} data-testid="reset-all-button" title="forget the saved form state">
          Reset planner
        </Button>
        <div className="flex-1" />
        {mode !== 'direct' && showAdvanced && (
          <Button variant="ghost" onClick={resetWeights} data-testid="route.reset-weights">
            Reset weights
          </Button>
        )}
      </div>
    </Panel>
  );
}
