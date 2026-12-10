import { useState, useRef, type ReactNode } from 'react';
import RouteControls from './RouteControls';
import type { RouteParams } from './RouteControls';
import RouteTable from './RouteTable';
import MapView from '../map/MapView';
import type { RouteResult } from '../../types';
import { formatTime } from './format';
import { swapHop } from '../../api';
import clsx from 'clsx';
import { Button, Panel, PageHeader } from '../../components/ui';
import { notify } from '../../components/toast';
import { usePageTitle } from '../../hooks/usePageTitle';
import { useSlashFocus } from '../../hooks/useSlashFocus';

function Tile({ label, sub, title, children }: { label: string; sub?: ReactNode; title?: string; children: ReactNode }) {
  return (
    <div className="bg-panel p-3" title={title}>
      <div className="mb-1 text-label uppercase tracking-wide text-muted">{label}</div>
      {children}
      {sub != null ? <div className="text-tiny text-muted">{sub}</div> : null}
    </div>
  );
}

const hh = (n: number) => String(n).padStart(2, '0');

export default function RoutePage() {
  usePageTitle('Route planner');
  useSlashFocus('search.origin');
  const [result, setResult] = useState<RouteResult | null>(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  // Tracks the system to pan/focus the map on (set when the user picks an
  // origin or destination from the autocomplete).
  const [focusSystemId, setFocusSystemId] = useState<number | null>(null);
  // Estimated arrival clock time, fixed when the result lands (render must stay pure).
  const [arrivalHHMM, setArrivalHHMM] = useState<string | null>(null);
  // Params the current result was planned with; read during render (Moons column, Dotlan link).
  const [lastParams, setLastParams] = useState<RouteParams | null>(null);
  const lastParamsRef = useRef<RouteParams | null>(null);

  function handleResult(r: RouteResult, params?: RouteParams) {
    setError('');
    setProgress('');
    setResult(r);
    const wait = r.total_wait_minutes;
    setArrivalHHMM(
      wait > 0 ? new Date(Date.now() + wait * 60_000).toISOString().slice(11, 16) : null,
    );
    if (params) {
      lastParamsRef.current = params;
      setLastParams(params);
    }
  }

  function handleError(msg: string) {
    setError(msg);
    setProgress('');
    setResult(null);
  }

  function handleProgress(msg: string) {
    setError('');
    setProgress(msg);
  }

  async function handleSwap(hopIndex: number, altSystemId: number) {
    if (!result || !lastParamsRef.current) return;
    const path = result.steps.map((s) => s.system_id);
    setProgress('Swapping system...');
    try {
      const swapped = await swapHop({
        path,
        edges: result.steps.map((s) => (s.edge_type === 'gate' ? 'g' : 'j')),
        stops: result.steps.flatMap((s, i) => (s.is_waypoint ? [i] : [])),
        hop: hopIndex,
        alt_id: altSystemId,
        ...lastParamsRef.current,
      });
      if (swapped.error) {
        setError(swapped.error);
        setProgress('');
      } else {
        handleResult(swapped);
      }
    } catch (e) {
      setError('Swap failed: ' + (e as Error).message);
      setProgress('');
    }
  }

  // Multi-label search picks waits implicitly, so we always show its
  // primary result — there's no separate "optimized" alternative now.
  const activeSteps = result ? result.steps : [];
  const activeWait = result ? result.total_wait_minutes : 0;
  const activeFuel = result ? result.total_fuel : 0;
  const totalLy = activeSteps.reduce(
    (acc, s) => acc + (s.edge_type === 'jump' ? s.distance_ly : 0),
    0,
  );
  const jdN = result?.total_jumps || 0;
  const gateN = result?.total_gate_hops || 0;
  const totalN = jdN + gateN;

  function copyAsText() {
    if (!result) return;
    const lines = activeSteps.map((s, i) => {
      const stop = s.is_waypoint && i > 0 && i < activeSteps.length - 1 ? ' | STOP' : '';
      return i === 0
        ? `${s.system_name} (${s.security.toFixed(1)}) ${s.sov_owner ? `[${s.sov_owner}]` : ''}`
        : `→ ${s.system_name} (${s.security.toFixed(1)}) ${s.distance_ly} LY | Wait: ${formatTime(s.wait_minutes)} | Fatigue: ${formatTime(s.fatigue_after_minutes)}${stop} ${s.sov_owner ? `[${s.sov_owner}]` : ''}`;
    });
    const breakdown = gateN > 0 ? ` (${jdN} JD + ${gateN} gate)` : '';
    lines.push(`\nTotal: ${totalN} jumps${breakdown}, ${activeFuel.toLocaleString()} fuel, ${formatTime(activeWait)} wait`);
    if (result.quiet_hours) {
      lines.push(`Quietest: ${hh(result.quiet_hours.start)}:00-${hh(result.quiet_hours.end)}:00 UTC`);
    }
    navigator.clipboard.writeText(lines.join('\n'));
    notify('Route copied');
  }

  function openInDotlan() {
    const shipClass = lastParamsRef.current?.ship_class ?? '';
    const dotlanShipMap: Record<string, string> = {
      'Carrier/Dreadnought/FAX': 'Archon',
      'Supercarrier/Titan': 'Ragnarok',
      Rorqual: 'Rorqual',
      'Black Ops': 'Sin',
      'Jump Freighter': 'Rhea',
    };
    const dotlanShip = dotlanShipMap[shipClass] ?? 'Archon';
    const jdc = lastParamsRef.current?.jdc_level ?? 5;
    const jfc = lastParamsRef.current?.jfc_level ?? 4;
    const jfSkill = lastParamsRef.current?.jf_skill ?? 0;
    const systems = activeSteps.map((s) => s.system_name).join(':');
    const url = `https://evemaps.dotlan.net/jump/${dotlanShip},${jdc}${jfc}${jfSkill}/${systems}`;
    window.open(url, '_blank');
  }

  const hasRoute = Boolean(result && result.steps.length > 0);
  const hasResults = hasRoute || Boolean(progress) || Boolean(error);
  const risk = result?.risk_score ?? 0;
  const riskBand = risk >= 60 ? 'high' : risk >= 30 ? 'mid' : 'low';
  const riskColor = risk >= 60 ? 'var(--bad)' : risk >= 30 ? 'var(--warn)' : 'var(--ok)';

  return (
    <>
      <PageHeader
        title="Route planner"
        count={hasRoute ? `${totalN} jumps` : undefined}
        actions={
          hasRoute ? (
            <>
              <Button onClick={copyAsText} data-testid="route.copy" title="copy the route as plain text">
                Copy as text
              </Button>
              <Button onClick={openInDotlan} data-testid="route.dotlan" title="open this route on dotlan">
                Open in Dotlan
              </Button>
            </>
          ) : undefined
        }
      />

      <div className="grid items-start gap-4 xl:grid-cols-[360px_minmax(0,1fr)]">
        <RouteControls
          onResult={handleResult}
          onError={handleError}
          onProgress={handleProgress}
          onSystemFocus={setFocusSystemId}
        />

        {/* Past ~2000px the table stops gaining from extra width, so the map moves
            beside it instead of stretching underneath. */}
        <div
          className={clsx(
            'grid min-w-0 items-start gap-4',
            hasResults && 'min-[2000px]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]',
          )}
        >
          {hasResults && (
          <div className="flex min-w-0 flex-col gap-4">
          {progress && (
            <div className="flex items-center gap-2 rounded border border-line bg-panel px-3 py-1.5 text-accent" data-testid="route.progress">
              <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-accent border-t-transparent" />
              <span>{progress}</span>
            </div>
          )}

          {error && (
            <div className="rounded border border-bad/40 bg-bad/15 px-3 py-1.5 text-bad" data-testid="route.error">
              {error}
            </div>
          )}

          {hasRoute && result && (
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded border border-line bg-line md:grid-cols-3 xl:grid-cols-6" data-testid="route.summary">
              <Tile label="Total Jumps" sub={`${jdN} JD${gateN ? ` + ${gateN} gate` : ''}`}>
                <div className="stat-value mono text-title font-semibold">{totalN}</div>
              </Tile>
              <Tile label="Total LY" sub="jump-drive distance">
                <div className="stat-value mono text-title font-semibold">{totalLy.toFixed(1)}</div>
              </Tile>
              <Tile
                label="Fuel"
                sub={
                  result.total_fuel_isk && result.total_fuel_isk > 0 ? (
                    <span data-testid="fuel-isk" className="mono">
                      ~{(result.total_fuel_isk / 1_000_000).toFixed(1)}M ISK
                    </span>
                  ) : (
                    'isotopes'
                  )
                }
              >
                <div className="stat-value mono text-title font-semibold">{activeFuel.toLocaleString()}</div>
              </Tile>
              <Tile
                label="Total Wait"
                sub={
                  arrivalHHMM ? (
                    <span data-testid="arrival-time" className="mono">
                      arrive ~{arrivalHHMM} UTC
                    </span>
                  ) : (
                    'red + blue timers'
                  )
                }
              >
                <div className="stat-value mono text-title font-semibold">{formatTime(activeWait)}</div>
              </Tile>
              <Tile
                label="Risk"
                sub="composite"
                title={
                  result.risk_breakdown
                    ? `${result.risk_breakdown.kills} kills · ${result.risk_breakdown.peak_jumps} peak jumps · ${result.risk_breakdown.dead_ends} dead-ends · ${result.risk_breakdown.hostile_systems} avoided`
                    : undefined
                }
              >
                <div
                  className="stat-value mono text-title font-semibold"
                  style={{ color: riskColor }}
                  data-testid="risk-score"
                  data-risk-band={riskBand}
                >
                  {risk}%
                </div>
              </Tile>
              <Tile label="Quietest">
                <div className="stat-value mono text-title font-semibold leading-tight text-ok" data-testid="quiet-jumps-line">
                  {result.quiet_jumps ? `${hh(result.quiet_jumps.start)}–${hh(result.quiet_jumps.end)}` : '—'}
                  <span className="ml-1.5 text-tiny font-normal text-muted">jumps</span>
                </div>
                <div className="stat-value mono mt-0.5 text-title font-semibold leading-tight text-bad" data-testid="quiet-kills-line">
                  {result.quiet_hours ? `${hh(result.quiet_hours.start)}–${hh(result.quiet_hours.end)}` : '—'}
                  <span className="ml-1.5 text-tiny font-normal text-muted">kills</span>
                </div>
              </Tile>
            </div>
          )}

          {hasRoute && result && (
            <Panel title="Route" bodyClassName="p-0" testId="route.table">
              <RouteTable
                steps={activeSteps}
                zkill={result.zkill}
                alternatives={result.alternatives}
                mode={lastParams?.mode as 'safe' | 'direct' | 'pos' | undefined}
                onSwap={handleSwap}
              />
            </Panel>
          )}

          </div>
          )}

          <div className="min-w-0 min-[2000px]:sticky min-[2000px]:top-0">
            <MapView
              route={activeSteps.length > 0 ? activeSteps : undefined}
              focusSystemId={focusSystemId}
            />
          </div>
        </div>
      </div>
    </>
  );
}
