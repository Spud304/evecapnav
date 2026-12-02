import type { ZkillSystemStats } from '../../types';
import { Mono, Panel } from '../../components/ui';

interface Props {
  systemName: string;
  systemId: number;
  sovOwner: string;
  stats: ZkillSystemStats;
  onClose: () => void;
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded border border-line bg-panel-2 p-3">
      <div className="text-label uppercase tracking-wide text-muted">{label}</div>
      <Mono className="text-title font-semibold">{value}</Mono>
    </div>
  );
}

export default function ThreatModal({
  systemName,
  systemId,
  sovOwner,
  stats,
  onClose,
}: Props) {
  const hourly = stats.hourly_activity || [];
  const maxActivity = Math.max(...hourly, 1);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onClose}>
      <div className="w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
        <Panel
          title={
            <>
              {systemName}
              {sovOwner ? <span className="ml-2 font-normal normal-case tracking-normal">{sovOwner}</span> : null}
            </>
          }
          actions={
            <button
              onClick={onClose}
              className="text-ui text-muted hover:text-fg"
              aria-label="Close"
              data-testid="threat.close"
            >
              ×
            </button>
          }
          className="shadow-lg"
          testId="threat.panel"
        >
          <div className="mb-4 grid grid-cols-2 gap-3">
            <Stat label="Active PVPers" value={stats.active_characters || 0} />
            <Stat label="Active Corps" value={stats.active_corps || 0} />
            <Stat label="Ships Destroyed" value={(stats.ships_destroyed || 0).toLocaleString()} />
            <Stat label="Group Kills" value={stats.gang_ratio || '0%'} />
          </div>

          {hourly.length === 24 && (
            <div className="mb-4">
              <div className="mb-2 text-label uppercase tracking-wide text-muted">Hourly Activity (UTC)</div>
              <div className="flex h-20 items-end gap-px border-b border-line">
                {hourly.map((count, hour) => (
                  <div key={hour} className="flex-1" title={`${String(hour).padStart(2, '0')}:00 — ${count} kills`}>
                    <div
                      className="w-full rounded-t"
                      style={{
                        height: `${(count / maxActivity) * 100}%`,
                        minHeight: count > 0 ? '2px' : '0',
                        backgroundColor:
                          count / maxActivity > 0.7
                            ? 'var(--bad)'
                            : count / maxActivity > 0.3
                              ? 'var(--warn)'
                              : 'var(--ok)',
                      }}
                    />
                  </div>
                ))}
              </div>
              <div className="mono mt-1 flex justify-between text-tiny text-muted">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>23:00</span>
              </div>
            </div>
          )}

          <a
            href={`https://zkillboard.com/system/${systemId}/`}
            target="_blank"
            rel="noopener noreferrer"
            className="block text-center text-ui text-accent hover:underline"
          >
            View on zKillboard →
          </a>
        </Panel>
      </div>
    </div>
  );
}
