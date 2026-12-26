import React, { useState } from 'react';
import type { RouteStep, ZkillSystemStats, AlternativeSystem } from '../../types';
import { formatTime, secBand, secBandTone, secColor } from './format';
import { getSovColor } from '../../utils/sovColors';
import ThreatModal from './ThreatModal';
import Sparkline from './Sparkline';
import { Badge, Mono, Table } from '../../components/ui';

interface Props {
  steps: RouteStep[];
  zkill?: Record<number, ZkillSystemStats>;
  alternatives?: Record<string, AlternativeSystem[]>;
  /** Routing mode — drives whether the Moons column is shown. */
  mode?: 'safe' | 'direct' | 'pos';
  onFocusSystem: (id: number) => void;
  onSwap?: (hopIndex: number, altSystemId: number) => void;
}

function safeColor(au: number) {
  if (au >= 14.3) return 'var(--ok)';
  if (au >= 7) return 'var(--warn)';
  return 'var(--bad)';
}

/** Small ⓘ tooltip icon next to a column header.
 *
 * Uses the native `title` attribute on a dedicated <span> so the hover
 * trigger is just the icon rather than the whole th (which would fire
 * the tooltip whenever the user hovered anywhere in the column header).
 */
function HeaderInfo({ text }: { text: string }) {
  return (
    <span
      className="ml-1 cursor-help align-middle text-tiny normal-case tracking-normal opacity-70 hover:opacity-100"
      title={text}
      data-testid="header-info"
      aria-label={text}
    >
      ⓘ
    </span>
  );
}

export default function RouteTable({
  steps,
  zkill,
  alternatives,
  mode = 'safe',
  onFocusSystem,
  onSwap,
}: Props) {
  const [selectedStep, setSelectedStep] = useState<RouteStep | null>(null);
  const [expandedHop, setExpandedHop] = useState<number | null>(null);

  const showMoons = mode === 'pos';
  const totalCols = showMoons ? 11 : 10;

  return (
    <>
      <Table hover className="[&_table_td]:px-1.5 [&_table_th]:px-1.5">
        <thead>
          <tr>
            <th className="w-[42px]">#</th>
            <th className="min-w-32">
              System
              <HeaderInfo text="System name. Color-band pill on the right of the row shows alliance / faction sov holder; the colored stripe at the row's left edge encodes the same alliance." />
            </th>
            <th className="w-[72px]">
              Sec
              <HeaderInfo text="True security status (raw float — not the rounded display value). HS = hi-sec, LS = low-sec, NS = null-sec. Capital ships can't gate-jump into HS." />
            </th>
            <th className="w-[60px] text-right">
              LY
              <HeaderInfo text="Light-years jumped to reach this system from the previous one. Empty for the origin and gate jumps (gate distance is informational only)." />
            </th>
            <th className="w-[68px] text-right">
              Wait
              <HeaderInfo text="Time you wait at this system before the next jump. The two-tone bar splits the wait into red-timer cooldown (mandatory between JDs) and blue-timer fatigue decay (optional, only worth taking if it shortens the next jump's cooldown)." />
            </th>
            <th className="w-[80px] text-right">
              Fatigue
              <HeaderInfo text="Jump fatigue accumulated AFTER this jump, including any wait-decay you took. Hard caps at 300 minutes. Decays 1 minute per real minute." />
            </th>
            <th className="w-[64px] text-right">
              Kills/h
              <HeaderInfo text="Ship kills in this system over the most recent hour, from ESI. Updates hourly. Rows tint amber at 4+ and red at 11+ to flag active hunting." />
            </th>
            <th className="w-[190px] text-right">
              Hour-of-day · weekly avg (UTC)
              <HeaderInfo text="Per-hour jump traffic profile, AVERAGED OVER THE PAST 7 DAYS. Each bar = one UTC hour, height = mean ship_jumps that hour. Peak / Quiet labels under the bars show the busiest and quietest hour; the amber outlined bar is the current UTC hour." />
            </th>
            {showMoons && (
              <th className="w-[60px] text-right">
                Moons
                <HeaderInfo text="Moon count in this system. Only shown in POS-Hopping mode — useful for picking moon-rich systems for safe spots and POS bookmarks." />
              </th>
            )}
            <th className="w-[110px]">
              Threat
              <HeaderInfo text="Recent PVP activity from zKillboard. Active PVPers is the rolling count of distinct attackers; Gang % is the fraction of recorded kills with 2+ attackers (gang vs solo). Click the cell for the full breakdown including 24-hour activity histogram." />
            </th>
            <th className="w-[145px] text-right">
              Safe AU
              <HeaderInfo text="Distance in AU between the safest pair of celestials in this system — bigger = better mid-warp safe spot. The 'warp X-Y' line names the two planets to bookmark, and 'near Z' is the nearest probe-able reference." />
            </th>
          </tr>
        </thead>
        <tbody>
          {steps.map((step, i) => {
            let threat: 'high' | 'mid' | 'none' = 'none';
            let rowBg = '';
            if (step.kills_per_hour > 10) {
              threat = 'high';
              rowBg = 'bg-bad/10';
            } else if (step.kills_per_hour > 3) {
              threat = 'mid';
              rowBg = 'bg-warn/10';
            }

            const z = zkill?.[step.system_id];
            const alts = alternatives?.[String(i)] || [];
            const isStop = Boolean(step.is_waypoint) && i > 0 && i < steps.length - 1;
            const isExpanded = expandedHop === i;
            const band = secBand(step.security);

            return (
              <React.Fragment key={i}>
                <tr
                  className={rowBg}
                  data-testid={`route.row.${step.system_id}`}
                  data-row-threat={threat}
                  data-sov-color={getSovColor(step.sov_owner) ?? ''}
                  style={
                    getSovColor(step.sov_owner)
                      ? {
                          boxShadow: `inset 4px 0 0 ${getSovColor(step.sov_owner)}`,
                        }
                      : undefined
                  }
                >
                  <td className="text-right">
                    <Mono>{i}</Mono>
                    {i > 0 && alts.length > 0 && (
                      <button
                        onClick={() => setExpandedHop(isExpanded ? null : i)}
                        className="ml-1 text-tiny text-accent hover:underline"
                        title="Show alternative systems"
                        data-testid={`route.alts-toggle.${i}`}
                      >
                        {isExpanded ? '▾' : '▸'}
                      </button>
                    )}
                  </td>
                  <td>
                    <div className="flex flex-wrap items-center gap-1 font-semibold">
                      <button className="max-w-[180px] break-words text-left hover:text-accent hover:underline"
                        title={'Focus map on ' + step.system_name}
                        data-testid={'route.focus.' + i}
                        onClick={() => onFocusSystem(step.system_id)}>
                        {step.system_name}
                      </button>
                      {isStop && <Badge tone="accent" testId="route.stop-badge">Stop</Badge>}
                      {step.edge_type === 'gate' && <Badge tone="info">Gate</Badge>}
                      {step.gate_count === 1 && <Badge tone="warn">Dead End</Badge>}
                    </div>
                    {step.sov_owner && (
                      <div
                        className="max-w-[155px] truncate text-label text-muted"
                        title={step.sov_owner}
                        data-testid="sov-owner"
                      >
                        {step.sov_owner}
                      </div>
                    )}
                  </td>
                  <td>
                    <Mono className="mr-1 font-semibold">
                      <span style={{ color: secColor(step.security) }}>{step.security.toFixed(1)}</span>
                    </Mono>
                    <Badge tone={secBandTone(band)} testId="sec-band-pill" data-sec-band={band}>
                      {band}
                    </Badge>
                  </td>
                  <td className="text-right">
                    <Mono>{step.edge_type === 'jump' && step.distance_ly > 0 ? step.distance_ly.toFixed(2) : '—'}</Mono>
                  </td>
                  <td
                    className="text-right"
                    title={(() => {
                      if (step.edge_type === 'gate') {
                        return `Gate travel + any pre-jump fatigue decay (gates have no red-timer cooldown)`;
                      }
                      const cd = step.wait_cooldown_minutes ?? 0;
                      const dc = step.wait_decay_minutes ?? 0;
                      if (cd <= 0 && dc <= 0) return '';
                      return `${formatTime(cd)} red timer + ${formatTime(dc)} fatigue wait`;
                    })()}
                  >
                    <Mono>{step.wait_minutes > 0 ? formatTime(step.wait_minutes) : '—'}</Mono>
                    {(() => {
                      // Two-tone bar is meaningful only for JD hops, which
                      // are the only edges that produce a red-timer cooldown.
                      // Gate hops mix travel-time + decay waiting and have no
                      // red timer at all — rendering a half-red bar for them
                      // is visually misleading.
                      if (step.edge_type !== 'jump') return null;
                      const cd = step.wait_cooldown_minutes ?? 0;
                      const dc = step.wait_decay_minutes ?? 0;
                      const total = cd + dc;
                      if (total <= 0) return null;
                      const cdPct = (cd / total) * 100;
                      const dcPct = (dc / total) * 100;
                      return (
                        <div className="mt-0.5 flex h-[3px] w-full overflow-hidden rounded-sm" data-testid="wait-bar">
                          <span
                            data-testid="wait-bar-cooldown"
                            style={{ width: `${cdPct}%`, background: 'var(--bad)' }}
                          />
                          <span
                            data-testid="wait-bar-decay"
                            style={{ width: `${dcPct}%`, background: 'var(--accent)' }}
                          />
                        </div>
                      );
                    })()}
                  </td>
                  <td className="text-right">
                    <Mono>{formatTime(step.fatigue_after_minutes)}</Mono>
                  </td>
                  <td className="text-right">
                    <Mono
                      className={
                        step.kills_per_hour > 10
                          ? 'font-semibold text-bad'
                          : step.kills_per_hour > 3
                            ? 'text-warn'
                            : ''
                      }
                    >
                      {step.kills_per_hour}
                    </Mono>
                  </td>
                  <td className="text-right">
                    <div className="flex justify-end">
                      <Sparkline hourly={step.hourly_jumps ?? []} />
                    </div>
                  </td>
                  {showMoons && (
                    <td className="text-right">
                      <Mono>{step.moon_count}</Mono>
                    </td>
                  )}
                  <td
                    data-testid="threat-cell"
                    className={`text-ui ${z ? 'cursor-pointer text-accent hover:underline' : 'text-muted'}`}
                    onClick={() => z && setSelectedStep(step)}
                  >
                    {z ? (
                      <>
                        {z.active_characters ? <span className="block">{z.active_characters} PVPers</span> : null}
                        {z.gang_ratio && z.gang_ratio !== '0%' ? (
                          <span className="block text-muted">Gang: {z.gang_ratio}</span>
                        ) : null}
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td
                    className="text-right"
                    title={[
                      step.safe_spot_warp ? `warp ${step.safe_spot_warp}` : '',
                      step.safe_spot_nearest ? `near ${step.safe_spot_nearest}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  >
                    {/* Fixed-width inner block: max-width on a td is ignored
                        in auto table layout, so `truncate` on the spans only
                        works with a real width constraint here. */}
                    <div className="ml-auto w-[145px]">
                      <Mono className="font-semibold">
                        <span style={{ color: safeColor(step.safe_spot_au) }}>{step.safe_spot_au.toFixed(1)}</span>
                      </Mono>
                      {step.safe_spot_warp && (
                        <span
                          className="block truncate text-tiny font-normal text-muted"
                          title={`warp ${step.safe_spot_warp}`}
                        >
                          warp {step.safe_spot_warp}
                        </span>
                      )}
                      {step.safe_spot_nearest && (
                        <span
                          className="block truncate text-tiny font-normal text-muted"
                          title={`near ${step.safe_spot_nearest}`}
                        >
                          near {step.safe_spot_nearest}
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
                {isExpanded && alts.length > 0 && (
                  <tr>
                    <td colSpan={totalCols} style={{ padding: 0 }}>
                      <div className="border-b border-line bg-panel-2 px-3 py-2 text-ui">
                        <div className="mb-2 text-label font-semibold uppercase tracking-wide text-muted">
                          Alternatives reachable from {steps[i - 1]?.system_name}
                        </div>
                        <div className="grid grid-cols-1 gap-1.5 md:grid-cols-2">
                          {alts.map((alt) => (
                            <div
                              key={alt.id}
                              data-testid="route.alt"
                              className="flex cursor-pointer items-center justify-between rounded border border-line bg-panel px-2.5 py-1.5 hover:border-accent"
                              onClick={() => {
                                onSwap?.(i, alt.id);
                                setExpandedHop(null);
                              }}
                            >
                              <div>
                                <span className="font-semibold">{alt.name}</span>
                                <Mono className="ml-1.5 font-semibold">
                                  <span style={{ color: secColor(alt.security) }}>{alt.security.toFixed(1)}</span>
                                </Mono>
                                {alt.sov_owner && <span className="ml-1.5 text-muted">[{alt.sov_owner}]</span>}
                                {alt.avoided && <Badge tone="warn" className="ml-1.5">Avoided</Badge>}
                              </div>
                              <div className="mono flex gap-3 text-muted">
                                <span>{alt.distance_ly} LY</span>
                                <span>{alt.moon_count} moons</span>
                                <span className="font-semibold" style={{ color: safeColor(alt.safe_spot_au) }}>
                                  {alt.safe_spot_au.toFixed(1)} AU
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </Table>

      {selectedStep && zkill?.[selectedStep.system_id] && (
        <ThreatModal
          systemName={selectedStep.system_name}
          systemId={selectedStep.system_id}
          sovOwner={selectedStep.sov_owner}
          stats={zkill[selectedStep.system_id]}
          onClose={() => setSelectedStep(null)}
        />
      )}
    </>
  );
}
