import { useState, useRef, useCallback, type ReactNode } from 'react';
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

function Tile({ label, sub, children }: { label: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <div className="bg-panel px-2 py-2">
      <div className="mb-1 text-label font-semibold uppercase tracking-wide text-muted">{label}</div>
      {children}
      {sub != null ? <div className="text-label text-muted">{sub}</div> : null}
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
  const [focus, setFocus] = useState<{ id: number } | null>(null);
  function focusSystem(id: number | null) {
    setFocus(id == null ? null : { id });
  }
  const [resetKey, setResetKey] = useState(0);
  const generation = useRef(0);
  const invalidate = useCallback(() => {
    generation.current++;
    setResult(null);
    setError('');
    setProgress('');
  }, []);

  // Params the current result was planned with; read during render (Moons column, Dotlan link).
  const [lastParams, setLastParams] = useState<RouteParams | null>(null);

  function handleResult(r: RouteResult, params?: RouteParams) {
    setError('');
    setProgress('');
    setFocus(null);
    setResult(r);
    if (params) {
      setLastParams(params);
    }
  }

  function handleError(msg: string) {
    setError(msg);
    setProgress('');
    setResult(null);
  }

  function handleProgress(msg: string) {
    invalidate();
    setProgress(msg);
  }

  async function handleSwap(hopIndex: number, altSystemId: number) {
    if (!result || !lastParams) return;
    const id = ++generation.current;
    setResult(null);
    setError('');
    const path = result.steps.map((s) => s.system_id);
    setProgress('Swapping system...');
    try {
      const swapped = await swapHop({
        path,
        edges: result.steps.map((s) => (s.edge_type === 'gate' ? 'g' : 'j')),
        stops: result.steps.flatMap((s, i) => (s.is_waypoint ? [i] : [])),
        hop: hopIndex,
        alt_id: altSystemId,
        ...lastParams,
      });
      if (id !== generation.current) return;
      if (swapped.error) {
        setError(swapped.error);
        setProgress('');
      } else {
        handleResult(swapped);
      }
    } catch (e) {
      if (id !== generation.current) return;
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

  async function copyAsText() {
    if (!result) return;
    const lines = activeSteps.map((s, i) => {
      const stop = s.is_waypoint && i > 0 && i < activeSteps.length - 1 ? ' | STOP' : '';
      const system = s.system_name + ' (' + s.security.toFixed(1) + ')' + (s.sov_owner ? ' [' + s.sov_owner + ']' : '');
      if (!i) return 'Origin  ' + system;
      const leg = s.edge_type === 'gate' ? 'Gate    ' + system : 'Jump    ' + system + '  ' + s.distance_ly + ' LY';
      return leg + ' | Wait: ' + formatTime(s.wait_minutes) + ' | Fatigue: ' + formatTime(s.fatigue_after_minutes) + stop;
    });
    const breakdown = gateN > 0 ? ` (${jdN} JD + ${gateN} gate)` : '';
    lines.push(`\nTotal: ${totalN} jumps${breakdown}, ${activeFuel.toLocaleString()} fuel, ${formatTime(activeWait)} wait`);
    for (const [label, window] of [['traffic', result.quiet_jumps], ['kills', result.quiet_hours]] as const) {
      if (window) lines.push(`Quietest ${label}: ${hh(window.start)}:00–${hh(window.end)}:00 UTC`);
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      notify('Route copied');
    } catch {
      notify('Could not copy route. Allow clipboard access and try again.', 'bad');
    }
  }

  function openInDotlan() {
    const shipClass = lastParams?.ship_class ?? '';
    const dotlanShipMap: Record<string, string> = {
      'Carrier/Dreadnought/FAX': 'Archon',
      'Supercarrier/Titan': 'Ragnarok',
      Rorqual: 'Rorqual',
      'Black Ops': 'Sin',
      'Jump Freighter': 'Rhea',
    };
    const dotlanShip = dotlanShipMap[shipClass] ?? 'Archon';
    const jdc = lastParams?.jdc_level ?? 5;
    const jfc = lastParams?.jfc_level ?? 4;
    const jfSkill = lastParams?.jf_skill ?? 0;
    const systems = activeSteps.map((s) => s.system_name).join(':');
    const url = `https://evemaps.dotlan.net/jump/${dotlanShip},${jdc}${jfc}${jfSkill}/${systems}`;
    window.open(url, '_blank');
  }

  const hasRoute = Boolean(result && result.steps.length > 0);
  const hasResults = hasRoute || Boolean(progress) || Boolean(error);
  const risk = result?.risk_score;
  const breakdown = result?.risk_breakdown;
  const riskBand = risk == null ? 'unknown' : risk >= 60 ? 'high' : risk >= 30 ? 'mid' : 'low';
  const riskColor = risk == null ? 'var(--muted)' : risk >= 60 ? 'var(--bad)' : risk >= 30 ? 'var(--warn)' : 'var(--ok)';

  return (
    <>
      <PageHeader
        title="Route planner"
        actions={
          hasRoute ? (
            <>
              <Button onClick={copyAsText} data-testid="route.copy" title="copy the route as plain text">
                Copy route
              </Button>
              <Button onClick={openInDotlan} data-testid="route.dotlan" title="open this route on dotlan">
                Dotlan
              </Button>
            </>
          ) : undefined
        }
      />

      <div className="grid items-start gap-4 xl:grid-cols-[360px_minmax(0,1fr)]">
        <RouteControls
          loading={Boolean(progress)}
          key={resetKey}
          onInvalidate={invalidate}
          onReset={() => {
            invalidate();
            focusSystem(null);
            setResetKey((key) => key + 1);
          }}
          onResult={handleResult}
          onError={handleError}
          onProgress={handleProgress}
          onSystemFocus={focusSystem}
        />

        <div
          className={clsx(
            'grid min-w-0 items-start gap-4',
            hasResults && 'min-[1900px]:grid-cols-[minmax(1000px,1.65fr)_minmax(0,1fr)]',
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
              <Tile label="Hops" sub={`${jdN} JD${gateN ? ` + ${gateN} gate` : ''}`}>
                <div className="stat-value mono text-title font-semibold" data-testid="page.count">{totalN}</div>
              </Tile>
              <Tile label="Distance (LY)">
                <div className="stat-value mono text-title font-semibold">{totalLy.toFixed(1)}</div>
              </Tile>
              <Tile
                label="Fuel"
                sub={<>
                  {lastParams?.fuelName ?? 'isotopes'}
                  {result.total_fuel_isk != null && result.total_fuel_isk > 0 && (
                    <div data-testid="fuel-isk" className="mono">~{(result.total_fuel_isk / 1_000_000).toFixed(1)}M ISK</div>
                  )}
                </>}
              >
                <div className="stat-value mono text-title font-semibold">{activeFuel.toLocaleString()}</div>
              </Tile>
              <Tile label="Wait">
                <div className="stat-value mono text-title font-semibold">{formatTime(activeWait)}</div>
              </Tile>
              <Tile label="Risk">
                <div className="stat-value mono text-title font-semibold" style={{ color: riskColor }}
                  data-testid="risk-score" data-risk-band={riskBand}>
                  {risk == null ? '—' : risk + '/100'}
                </div>
                <details className="text-label" data-testid="risk.details">
                  <summary className="cursor-pointer text-accent" data-testid="risk.toggle">Breakdown</summary>
                  <div className="text-muted">
                    This score combines route hazards. It does not estimate the probability of loss.
                    {breakdown ? (
                      <div>
                        {breakdown.kills ?? '—'} kills · {breakdown.peak_jumps ?? '—'} peak jumps · {breakdown.dead_ends ?? '—'} dead ends · {breakdown.hostile_systems ?? '—'} systems matching avoid entries
                      </div>
                    ) : ' Breakdown unavailable.'}
                  </div>
                </details>
              </Tile>
              <Tile label="Quietest (UTC)">
                <div className="stat-value mono text-title font-semibold leading-tight text-ok" data-testid="quiet-jumps-line">
                  {result.quiet_jumps ? `${hh(result.quiet_jumps.start)}–${hh(result.quiet_jumps.end)}` : '—'}
                  <span className="ml-1.5 text-tiny font-normal text-muted">traffic</span>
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
                mode={lastParams?.mode}
                onFocusSystem={focusSystem}
                onSwap={handleSwap}
              />
            </Panel>
          )}

          </div>
          )}

          <div className="min-w-0 min-[1900px]:sticky min-[1900px]:top-0">
            <MapView key={resetKey}
              route={activeSteps.length > 0 ? activeSteps : undefined}
              focus={focus}
            />
          </div>
        </div>
      </div>
    </>
  );
}
