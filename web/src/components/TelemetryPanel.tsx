import React from 'react';
import { Activity, AlertTriangle } from 'lucide-react';
import type { AnomalySignal, MetricPoint, PlatformSnapshot } from '../types';

interface Props {
  snapshot: PlatformSnapshot | null;
  metricsHistory: MetricPoint[];
  onInvestigateSignal: (signal: AnomalySignal) => void;
  investigating: boolean;
}

const KEY_TILES: Array<{ service: string; metric: string; label: string; warnThreshold?: number; minThreshold?: number }> = [
  { service: 'substation-north-pmu', metric: 'voltage_kv', label: 'PMU Voltage (kV)' },
  { service: 'edge-gateway-gw04', metric: 'ntp_clock_skew_sec', label: 'NTP Clock Skew (s)', warnThreshold: 15 },
  { service: 'mqtt-telemetry-broker', metric: 'duplicate_rate_pct', label: 'MQTT Duplicate Rate', warnThreshold: 5 },
  { service: 'stream-normalizer', metric: 'watermark_drop_pct', label: 'Watermark Drop %', warnThreshold: 5 },
  { service: 'load-forecast-ml', metric: 'forecast_mape_pct', label: 'Forecast MAPE %', warnThreshold: 8 },
  { service: 'scada-dispatch-api', metric: 'completeness_pct', label: 'SCADA Completeness', minThreshold: 85 },
];

function Sparkline({ points, alert }: { points: number[]; alert: boolean }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const coords = points
    .map((v, idx) => {
      const x = (idx / (points.length - 1)) * 96;
      const y = 26 - ((v - min) / span) * 22;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg width="96" height="28" style={{ display: 'block', flexShrink: 0 }}>
      <polyline fill="none" stroke={alert ? '#dc2626' : '#1d4ed8'} strokeWidth="2" points={coords} />
    </svg>
  );
}

export const TelemetryPanel: React.FC<Props> = ({
  snapshot,
  metricsHistory,
  onInvestigateSignal,
  investigating,
}) => {
  const signals = snapshot?.recentSignals ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <AlertTriangle size={17} color={signals.length ? '#dc2626' : '#047857'} />
            Phase 1 — Detected Signals ({signals.length})
          </h2>
          <span className="mono" style={{ fontSize: 12, color: '#6f7685' }}>
            Sample #{snapshot?.tick ?? 0}
          </span>
        </div>

        {signals.length === 0 ? (
          <div style={{ padding: '16px', borderRadius: 10, background: '#f3f0e8', color: '#434a59', fontSize: 13.5 }}>
            All Smart-Grid waveforms are nominal. Select a fault above and click <strong>Inject &amp; Diagnose</strong> to watch detection and root cause analysis.
          </div>
        ) : (
          <div className="signals-list">
            {signals.slice(0, 2).map((sig) => (
              <div key={sig.id} className="signal-row">
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                    <span className={`pill ${sig.severity === 'critical' ? 'critical' : 'warn'}`}>
                      {sig.severity.toUpperCase()} · {sig.detectorType}
                    </span>
                    <span className="mono" style={{ fontSize: 12.5, fontWeight: 700, color: '#14171f' }}>
                      {sig.service}
                    </span>
                  </div>
                  <div style={{ fontSize: 13.5, color: '#434a59', lineHeight: 1.5 }}>{sig.summary}</div>
                </div>
                <button
                  className="btn btn-primary"
                  disabled={investigating}
                  onClick={() => onInvestigateSignal(sig)}
                >
                  Investigate
                </button>
              </div>
            ))}
            {signals.length > 2 && (
              <div style={{ fontSize: 12.5, color: '#6f7685', paddingLeft: 4 }}>
                + {signals.length - 2} additional downstream correlated signal(s)
              </div>
            )}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Activity size={17} color="#1d4ed8" />
            Key Live Telemetry Waveforms
          </h2>
        </div>

        <div className="metric-grid">
          {KEY_TILES.map((tile) => {
            const val = snapshot?.latestMetrics?.[tile.service]?.[tile.metric] ?? 0;
            const series = metricsHistory
              .filter((m) => m.service === tile.service && m.metric === tile.metric)
              .slice(-18)
              .map((m) => m.value);
            const alert =
              (tile.warnThreshold !== undefined && val >= tile.warnThreshold) ||
              (tile.minThreshold !== undefined && val > 0 && val <= tile.minThreshold);

            return (
              <div key={`${tile.service}-${tile.metric}`} className={`metric-tile ${alert ? 'alert' : ''}`}>
                <div>
                  <div style={{ fontSize: 12, color: '#434a59', fontWeight: 600 }}>{tile.label}</div>
                  <div className="mono" style={{ fontSize: 22, fontWeight: 700, marginTop: 4, color: alert ? '#dc2626' : '#14171f' }}>
                    {val.toFixed(tile.metric === 'voltage_kv' ? 2 : 1)}
                  </div>
                </div>
                <Sparkline points={series} alert={alert} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
