import { randomUUID } from 'node:crypto';
import type { AnomalySignal, MetricPoint, Severity } from '../types/index.js';

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stdDev(values: number[], avg: number): number {
  if (values.length < 2) return 0;
  const variance = values.reduce((sum, v) => sum + (v - avg) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function classifySeverity(zScore: number, deviationPct: number, detectorType: AnomalySignal['detectorType']): Severity {
  if (detectorType === 'zero_variance_freeze' || detectorType === 'clock_skew_breach') return 'critical';
  const absZ = Math.abs(zScore);
  const absDev = Math.abs(deviationPct);
  if (absZ >= 10 || absDev >= 90) return 'critical';
  if (absZ >= 6 || absDev >= 50) return 'high';
  if (absZ >= 3.5 || absDev >= 25) return 'medium';
  return 'low';
}

export class SignalDetector {
  /**
   * Observes Smart-Grid & IoT telemetry waveforms to detect:
   * 1. Zero-variance silent sensor freezes (flatline entropy collapse)
   * 2. Edge NTP clock-skew threshold breaches
   * 3. Completeness / freshness SLA breaches
   * 4. Statistical Z-score anomalies
   */
  public detectAnomalies(points: MetricPoint[]): AnomalySignal[] {
    const grouped = new Map<string, MetricPoint[]>();
    for (const p of points) {
      const key = `${p.service}::${p.metric}`;
      const list = grouped.get(key) ?? [];
      list.push(p);
      grouped.set(key, list);
    }

    const signals: AnomalySignal[] = [];

    for (const [, series] of grouped.entries()) {
      if (series.length < 6) continue;

      const latest = series[series.length - 1];
      const recent4 = series.slice(-4);
      const recent3 = series.slice(-3);
      const baselineWindow = series.slice(0, -4);

      const observed = mean(recent3.map((p) => p.value));
      const baselineVals = baselineWindow.map((p) => p.value);
      const baseAvg = baselineVals.length > 0 ? mean(baselineVals) : latest.baseline;
      const effectiveBaseline = baseAvg > 0 ? baseAvg : latest.baseline;
      const sigma = Math.max(stdDev(baselineVals, baseAvg), effectiveBaseline * 0.03, 0.05);

      const zScore = Number(((observed - effectiveBaseline) / sigma).toFixed(2));
      const denominator = Math.max(effectiveBaseline, 1);
      const deviationPct = Number((((observed - effectiveBaseline) / denominator) * 100).toFixed(1));

      let detectorType: AnomalySignal['detectorType'] | null = null;
      let customSummary: string | null = null;

      // 1. Zero-Variance Silent Sensor Freeze (mean looks normal, variance collapses to 0!)
      if (latest.metric === 'voltage_kv' || latest.metric === 'grid_freq_hz') {
        const recentVals = recent4.map((p) => p.value);
        const recentVariance = stdDev(recentVals, mean(recentVals));
        if (recentVariance === 0) {
          detectorType = 'zero_variance_freeze';
          customSummary = `${latest.service} ${latest.metric} flatlined at exact ${observed.toFixed(4)} ${latest.unit} (zero-variance entropy collapse across ${recent4.length} windows)`;
        }
      }

      // 2. Clock-Skew Breach
      if (!detectorType && latest.metric === 'ntp_clock_skew_sec' && observed >= 15) {
        detectorType = 'clock_skew_breach';
      }

      // 3. Completeness / Freshness SLA Breach
      if (
        !detectorType &&
        ((latest.metric === 'freshness_lag_sec' && observed >= 120) ||
          (latest.metric === 'completeness_pct' && observed <= 75))
      ) {
        detectorType = 'sla_breach';
      }

      // 4. Statistical Z-score anomaly
      if (
        !detectorType &&
        Math.abs(zScore) >= 3.5 &&
        (Math.abs(observed - effectiveBaseline) >= 1.5 || Math.abs(deviationPct) >= 30)
      ) {
        detectorType = 'z_score';
      }

      if (!detectorType) continue;

      const severity = classifySeverity(zScore, deviationPct, detectorType);
      const direction = observed >= effectiveBaseline ? 'spiked to' : 'dropped to';

      signals.push({
        id: `sig_${randomUUID().slice(0, 8)}`,
        detectedAt: latest.timestamp,
        service: latest.service,
        metric: latest.metric,
        observedValue: Number(observed.toFixed(2)),
        baselineValue: Number(effectiveBaseline.toFixed(2)),
        unit: latest.unit,
        zScore,
        deviationPct,
        detectorType,
        severity,
        summary:
          customSummary ??
          `${latest.service} ${latest.metric} ${direction} ${observed.toFixed(2)} ${latest.unit} (baseline ${effectiveBaseline.toFixed(2)} ${latest.unit}, z=${zScore})`,
      });
    }

    const severityRank: Record<Severity, number> = {
      critical: 4,
      high: 3,
      medium: 2,
      low: 1,
    };

    return signals.sort((a, b) => {
      const rankDiff = severityRank[b.severity] - severityRank[a.severity];
      if (rankDiff !== 0) return rankDiff;
      return Math.abs(b.zScore) - Math.abs(a.zScore);
    });
  }
}
