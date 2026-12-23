import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type {
  ChangeEvent,
  HealthStatus,
  LineageEdge,
  LineageGraph,
  LineageNode,
  LogEntry,
  MetricPoint,
  PlatformSnapshot,
  QuarantinedFrame,
  ScenarioDefinition,
} from '../types/index.js';
import { SCENARIOS } from './scenarios.js';
import { WarehouseDatabase } from './warehouseDb.js';

interface BaselineDef {
  metric: string;
  baseline: number;
  jitter: number;
  unit: string;
}

const SERVICE_BASELINES: Record<string, BaselineDef[]> = {
  'substation-north-pmu': [
    { metric: 'voltage_kv', baseline: 229.8, jitter: 0.42, unit: 'kV' },
    { metric: 'grid_freq_hz', baseline: 50.0, jitter: 0.03, unit: 'Hz' },
  ],
  'smart-meter-mesh': [
    { metric: 'frames_per_sec', baseline: 615, jitter: 16, unit: 'fps' },
    { metric: 'mean_power_kwh', baseline: 44.0, jitter: 2.1, unit: 'kWh' },
  ],
  'edge-gateway-gw04': [
    { metric: 'ntp_clock_skew_sec', baseline: 0.15, jitter: 0.05, unit: 's' },
    { metric: 'packet_forward_fps', baseline: 615, jitter: 15, unit: 'fps' },
  ],
  'mqtt-telemetry-broker': [
    { metric: 'duplicate_rate_pct', baseline: 0.2, jitter: 0.08, unit: '%' },
    { metric: 'broker_queue_depth', baseline: 140, jitter: 25, unit: 'msgs' },
  ],
  'stream-normalizer': [
    { metric: 'latency_p99_ms', baseline: 210, jitter: 18, unit: 'ms' },
    { metric: 'watermark_drop_pct', baseline: 0.1, jitter: 0.05, unit: '%' },
    { metric: 'dlq_frames_fps', baseline: 0, jitter: 0, unit: 'fps' },
  ],
  'timescale-grid-db': [
    { metric: 'write_latency_ms', baseline: 38, jitter: 5, unit: 'ms' },
    { metric: 'active_locks', baseline: 1, jitter: 0, unit: 'locks' },
  ],
  'load-forecast-ml': [
    { metric: 'forecast_mape_pct', baseline: 2.1, jitter: 0.25, unit: '%' },
    { metric: 'freshness_lag_sec', baseline: 18, jitter: 3, unit: 's' },
  ],
  'scada-dispatch-api': [
    { metric: 'freshness_lag_sec', baseline: 12, jitter: 2, unit: 's' },
    { metric: 'completeness_pct', baseline: 99.9, jitter: 0.05, unit: '%' },
  ],
};

const BASE_NODES: Omit<LineageNode, 'status'>[] = [
  { id: 'substation-north-pmu', name: 'North Substation PMU', kind: 'sensor', tier: 0, owner: 'grid-protection' },
  { id: 'smart-meter-mesh', name: 'Smart Meter Mesh', kind: 'mesh', tier: 0, owner: 'ami-metering' },
  { id: 'edge-gateway-gw04', name: 'Edge Concentrator GW-04', kind: 'gateway', tier: 1, owner: 'edge-iot-ops' },
  { id: 'mqtt-telemetry-broker', name: 'MQTT Telemetry Bus', kind: 'broker', tier: 2, owner: 'telemetry-core' },
  { id: 'stream-normalizer', name: 'Stream Normalizer', kind: 'stream', tier: 3, owner: 'grid-data-eng' },
  { id: 'timescale-grid-db', name: 'Timescale Grid TSDB', kind: 'tsdb', tier: 4, owner: 'tsdb-infra' },
  { id: 'load-forecast-ml', name: 'Load Forecast ML', kind: 'ml', tier: 5, owner: 'grid-ai-forecast' },
  { id: 'scada-dispatch-api', name: 'SCADA Dispatch API', kind: 'scada', tier: 5, owner: 'scada-control' },
];

const LINEAGE_EDGES: LineageEdge[] = [
  { from: 'substation-north-pmu', to: 'edge-gateway-gw04', relationship: 'synchrophasor_stream' },
  { from: 'smart-meter-mesh', to: 'edge-gateway-gw04', relationship: 'rf_mesh_uplink' },
  { from: 'edge-gateway-gw04', to: 'mqtt-telemetry-broker', relationship: 'publishes_mqtt' },
  { from: 'mqtt-telemetry-broker', to: 'stream-normalizer', relationship: 'ingests_window' },
  { from: 'stream-normalizer', to: 'timescale-grid-db', relationship: 'writes_hypertable' },
  { from: 'timescale-grid-db', to: 'load-forecast-ml', relationship: 'features_query' },
  { from: 'timescale-grid-db', to: 'scada-dispatch-api', relationship: 'telemetry_feed' },
];

export class LiveDataPlatform {
  public readonly warehouseDb: WarehouseDatabase;
  private tickCount = 0;
  private activeScenarioId: string | null = null;
  private metrics: MetricPoint[] = [];
  private logs: LogEntry[] = [];
  private changes: ChangeEvent[] = [];
  private dlq: QuarantinedFrame[] = [];
  private serviceStatuses: Record<string, HealthStatus> = {};
  private intervalHandle: NodeJS.Timeout | null = null;

  constructor(dataDir = join(process.cwd(), 'data')) {
    this.warehouseDb = new WarehouseDatabase(join(dataDir, 'warehouse.db'));
    this.resetInternalState();
    for (let i = 0; i < 20; i++) {
      this.stepTick(new Date(Date.now() - (20 - i) * 4_000).toISOString());
    }
  }

  private resetInternalState(): void {
    this.activeScenarioId = null;
    this.metrics = [];
    this.logs = [];
    this.changes = [];
    this.dlq = [];
    for (const node of BASE_NODES) {
      this.serviceStatuses[node.id] = 'healthy';
    }
    this.seedBaselineChangesAndLogs();
  }

  private seedBaselineChangesAndLogs(): void {
    const t0 = Date.now();
    this.changes.push(
      {
        id: 'chg_grid_01',
        timestamp: new Date(t0 - 3_600_000).toISOString(),
        service: 'load-forecast-ml',
        type: 'config_update',
        author: 'ml-ops-bot',
        summary: 'Refreshed 15m load-forecast model weights v3.11.0 (baseline MAPE 2.1%)',
      },
      {
        id: 'chg_grid_02',
        timestamp: new Date(t0 - 2_100_000).toISOString(),
        service: 'scada-dispatch-api',
        type: 'config_update',
        author: 'scada-ops',
        summary: 'Updated substation polling cache TTL from 10s to 12s',
      },
    );

    this.logs.push(
      {
        id: 'log_grid_01',
        timestamp: new Date(t0 - 90_000).toISOString(),
        service: 'stream-normalizer',
        level: 'INFO',
        message: 'Window 99412 committed 18,400 valid smart-meter frames to timescale-grid-db in 410ms',
        traceId: 'tr_norm_99412',
      },
      {
        id: 'log_grid_02',
        timestamp: new Date(t0 - 60_000).toISOString(),
        service: 'load-forecast-ml',
        level: 'INFO',
        message: '15m substation load forecast completed (MAPE=2.08%, completeness=99.9%)',
      },
    );
  }

  public startStreaming(intervalMs = 2500): void {
    if (this.intervalHandle) return;
    this.intervalHandle = setInterval(() => {
      this.stepTick();
    }, intervalMs);
  }

  public stopStreaming(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
  }

  public resetToHealthy(): void {
    this.warehouseDb.seedBaseline();
    this.resetInternalState();
    for (let i = 0; i < 16; i++) {
      this.stepTick(new Date(Date.now() - (16 - i) * 4_000).toISOString());
    }
  }

  public listScenarios(): ScenarioDefinition[] {
    return SCENARIOS;
  }

  public getActiveScenarioId(): string | null {
    return this.activeScenarioId;
  }

  public injectScenario(scenarioId: string): ScenarioDefinition {
    const found = SCENARIOS.find((s) => s.id === scenarioId);
    if (!found) {
      throw new Error(`Unknown scenario "${scenarioId}"`);
    }

    this.resetToHealthy();
    this.activeScenarioId = scenarioId;
    this.warehouseDb.applyScenarioMutation(scenarioId);
    this.populateScenarioArtifacts(scenarioId);

    for (let i = 0; i < 5; i++) {
      this.stepTick(new Date(Date.now() + i * 1000).toISOString());
    }
    return found;
  }

  private populateScenarioArtifacts(scenarioId: string): void {
    const now = Date.now();
    const ts = (offsetMs: number) => new Date(now + offsetMs).toISOString();

    if (scenarioId === 'ntp_clock_skew') {
      this.serviceStatuses['edge-gateway-gw04'] = 'failing';
      this.serviceStatuses['mqtt-telemetry-broker'] = 'degraded';
      this.serviceStatuses['stream-normalizer'] = 'failing';
      this.serviceStatuses['timescale-grid-db'] = 'degraded';
      this.serviceStatuses['load-forecast-ml'] = 'failing';
      this.serviceStatuses['scada-dispatch-api'] = 'degraded';

      this.changes.unshift({
        id: 'chg_ntp_01',
        timestamp: ts(-26_000),
        service: 'edge-gateway-gw04',
        type: 'ntp_sync_event',
        author: 'chronyd-edge',
        summary: 'edge-gateway-gw04 lost NTP stratum-1 lock; local RTC jumped +1,164s (+19.4m)',
        diff: { ntpServer: 'unsynced-local-rtc', offsetSec: 1164 },
      });

      this.logs.unshift(
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-8_000),
          service: 'load-forecast-ml',
          level: 'FATAL',
          message: 'Forecast MAPE degraded to 34.8%: 88% missing smart-meter interval rows from timescale-grid-db',
          traceId: 'tr_ml_skew_01',
        },
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-14_000),
          service: 'stream-normalizer',
          level: 'ERROR',
          message: 'WatermarkDropException: rejected 16,370 frames from edge-gateway-gw04 (event_ts +1,164s ahead of ingest_ts)',
          traceId: 'tr_norm_skew_02',
        },
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-22_000),
          service: 'edge-gateway-gw04',
          level: 'WARN',
          message: 'chronyd: NTP stratum-1 unreachable; falling back to unsynchronized local RTC clock',
        },
      );

      this.dlq.unshift({
        id: 'qrm_ntp_01',
        timestamp: ts(-13_000),
        topic: 'grid.telemetry.quarantine',
        service: 'stream-normalizer',
        rejectionReason: 'Future-dated event_ts (+1,164s skew exceeds 30s watermark)',
        payload: {
          frame_id: 'frm_skew_1',
          gateway_id: 'edge-gateway-gw04',
          skew_sec: 1164.0,
          power_kwh: 45.2,
          firmware_ver: 'fw-v4.8.1',
        },
      });
    } else if (scenarioId === 'stuck_sensor_freeze') {
      this.serviceStatuses['substation-north-pmu'] = 'failing';
      this.serviceStatuses['edge-gateway-gw04'] = 'degraded';
      this.serviceStatuses['load-forecast-ml'] = 'failing';
      this.serviceStatuses['scada-dispatch-api'] = 'degraded';

      this.changes.unshift({
        id: 'chg_freeze_01',
        timestamp: ts(-30_000),
        service: 'substation-north-pmu',
        type: 'ota_firmware',
        author: 'pmu-watchdog',
        summary: 'substation-north-pmu ADC ring-buffer stalled; repeating cached register 229.8400 kV with zero variance',
        diff: { frozenValueKv: 229.84, rollingVariance: 0 },
      });

      this.logs.unshift(
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-7_000),
          service: 'load-forecast-ml',
          level: 'ERROR',
          message: 'ForecastResidualDrift: voltage_kv input from substation-north-pmu flatlined at 229.8400 kV (MAPE 19.4%)',
        },
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-15_000),
          service: 'stream-normalizer',
          level: 'INFO',
          message: 'Threshold checks nominal (229.84 kV within 220-240 kV band) — no range alert raised',
        },
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-26_000),
          service: 'substation-north-pmu',
          level: 'WARN',
          message: 'PMU DMA sample counter stalled at seq=44019; emitting stale buffer register',
        },
      );
    } else if (scenarioId === 'firmware_endian_bug') {
      this.serviceStatuses['edge-gateway-gw04'] = 'failing';
      this.serviceStatuses['stream-normalizer'] = 'failing';
      this.serviceStatuses['timescale-grid-db'] = 'degraded';
      this.serviceStatuses['scada-dispatch-api'] = 'failing';

      this.changes.unshift({
        id: 'chg_fw_01',
        timestamp: ts(-24_000),
        service: 'edge-gateway-gw04',
        type: 'ota_firmware',
        author: 'ota-fleet-deployer',
        summary: 'OTA rollout fw-v4.8.2 applied to edge-gateway-gw04 (changed register divisor: Wh emitted as kWh, 1000x scale)',
        diff: { oldFirmware: 'fw-v4.8.1', newFirmware: 'fw-v4.8.2', unitScale: 'Wh (1000x bug)' },
      });

      this.logs.unshift(
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-8_000),
          service: 'scada-dispatch-api',
          level: 'FATAL',
          message: 'Grid overload false-alarm & completeness drop (10.5%): rejected 16,550 out-of-range frames',
        },
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-14_000),
          service: 'stream-normalizer',
          level: 'ERROR',
          message: 'PhysicalRangeViolation: edge-gateway-gw04 power_kwh=46800.0 (>500 kWh feeder ceiling) on fw-v4.8.2',
        },
      );

      this.dlq.unshift({
        id: 'qrm_fw_01',
        timestamp: ts(-12_000),
        topic: 'grid.telemetry.quarantine',
        service: 'stream-normalizer',
        rejectionReason: 'PhysicalRangeViolation: power_kwh=46800.0 exceeds 500 kWh ceiling (fw-v4.8.2 scaling bug)',
        payload: {
          frame_id: 'frm_fw_1',
          gateway_id: 'edge-gateway-gw04',
          power_kwh: 46800.0,
          firmware_ver: 'fw-v4.8.2',
        },
      });
    } else if (scenarioId === 'mqtt_qos_storm') {
      this.serviceStatuses['mqtt-telemetry-broker'] = 'failing';
      this.serviceStatuses['stream-normalizer'] = 'failing';
      this.serviceStatuses['timescale-grid-db'] = 'degraded';

      this.changes.unshift({
        id: 'chg_qos_01',
        timestamp: ts(-28_000),
        service: 'mqtt-telemetry-broker',
        type: 'config_update',
        author: 'edge-network-ctrl',
        summary: 'Cellular backhaul flap forced edge-gateway-gw04 fallback to MQTT QoS-2 aggressive PUBREC retries',
        diff: { qosLevel: 2, duplicateRatePct: 64.1 },
      });

      this.logs.unshift(
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-9_000),
          service: 'stream-normalizer',
          level: 'ERROR',
          message: 'DedupStateCachePressure: p99 window latency spiked to 8,940ms processing 64.1% duplicate frames',
        },
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-16_000),
          service: 'mqtt-telemetry-broker',
          level: 'WARN',
          message: 'QoS-2 PUBREL ack timeout on client edge-gateway-gw04; broker_queue_depth=32,800',
        },
      );
    } else if (scenarioId === 'tsdb_retention_lock') {
      this.serviceStatuses['timescale-grid-db'] = 'failing';
      this.serviceStatuses['stream-normalizer'] = 'failing';
      this.serviceStatuses['load-forecast-ml'] = 'degraded';
      this.serviceStatuses['scada-dispatch-api'] = 'failing';

      this.changes.unshift({
        id: 'chg_tsdb_01',
        timestamp: ts(-34_000),
        service: 'timescale-grid-db',
        type: 'db_maintenance',
        author: 'tsdb_admin',
        summary: 'Manual chunk recompression started LOCK TABLE meter_readings_ts IN ACCESS EXCLUSIVE MODE (pid 7741)',
        diff: { pid: 7741, lockMode: 'ACCESS EXCLUSIVE', table: 'meter_readings_ts' },
      });

      this.logs.unshift(
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-8_000),
          service: 'scada-dispatch-api',
          level: 'FATAL',
          message: 'SCADA freshness SLA breached (460s stale): query blocked on pid 7741 in timescale-grid-db',
        },
        {
          id: `log_${randomUUID().slice(0, 6)}`,
          timestamp: ts(-14_000),
          service: 'stream-normalizer',
          level: 'ERROR',
          message: 'QueryTimeout after 142s writing meter_readings_ts (blocked_by_pid=7741)',
        },
      );
    }
  }

  public stepTick(overrideTimestamp?: string): void {
    this.tickCount += 1;
    const timestamp = overrideTimestamp ?? new Date().toISOString();

    for (const [service, defs] of Object.entries(SERVICE_BASELINES)) {
      for (const def of defs) {
        const noise = (Math.random() * 2 - 1) * def.jitter;
        let value = Math.max(0, Number((def.baseline + noise).toFixed(4)));
        value = this.applyScenarioMetricOverride(service, def.metric, value);

        this.metrics.push({
          timestamp,
          service,
          metric: def.metric,
          value,
          unit: def.unit,
          baseline: def.baseline,
        });
      }
    }

    const maxPoints = 45 * 18;
    if (this.metrics.length > maxPoints) {
      this.metrics = this.metrics.slice(this.metrics.length - maxPoints);
    }
  }

  private applyScenarioMetricOverride(service: string, metric: string, baseValue: number): number {
    const s = this.activeScenarioId;
    if (!s) return baseValue;

    if (s === 'ntp_clock_skew') {
      if (service === 'edge-gateway-gw04' && metric === 'ntp_clock_skew_sec') return 1164.0;
      if (service === 'stream-normalizer' && metric === 'watermark_drop_pct') return 88.0 + Math.random() * 1.2;
      if (service === 'stream-normalizer' && metric === 'dlq_frames_fps') return 541 + Math.random() * 15;
      if (service === 'load-forecast-ml' && metric === 'forecast_mape_pct') return 34.8 + Math.random() * 1.5;
      if (service === 'scada-dispatch-api' && metric === 'completeness_pct') return 12.1 + Math.random() * 0.6;
    } else if (s === 'stuck_sensor_freeze') {
      if (service === 'substation-north-pmu' && metric === 'voltage_kv') return 229.84; // Exact zero variance!
      if (service === 'load-forecast-ml' && metric === 'forecast_mape_pct') return 19.4 + Math.random() * 0.8;
      if (service === 'scada-dispatch-api' && metric === 'freshness_lag_sec') return 165;
    } else if (s === 'firmware_endian_bug') {
      if (service === 'smart-meter-mesh' && metric === 'mean_power_kwh') return 44120.0;
      if (service === 'stream-normalizer' && metric === 'dlq_frames_fps') return 548 + Math.random() * 14;
      if (service === 'scada-dispatch-api' && metric === 'completeness_pct') return 10.5;
      if (service === 'scada-dispatch-api' && metric === 'freshness_lag_sec') return 340;
    } else if (s === 'mqtt_qos_storm') {
      if (service === 'mqtt-telemetry-broker' && metric === 'duplicate_rate_pct') return 64.1 + Math.random() * 1.5;
      if (service === 'mqtt-telemetry-broker' && metric === 'broker_queue_depth') return 32800 + Math.random() * 900;
      if (service === 'stream-normalizer' && metric === 'latency_p99_ms') return 8940 + Math.random() * 400;
    } else if (s === 'tsdb_retention_lock') {
      if (service === 'timescale-grid-db' && metric === 'active_locks') return 12;
      if (service === 'timescale-grid-db' && metric === 'write_latency_ms') return 14200 + Math.random() * 800;
      if (service === 'stream-normalizer' && metric === 'latency_p99_ms') return 12800 + Math.random() * 600;
      if (service === 'scada-dispatch-api' && metric === 'freshness_lag_sec') return 460;
    }

    return baseValue;
  }

  public getLineageGraph(): LineageGraph {
    return {
      nodes: BASE_NODES.map((n) => ({
        ...n,
        status: this.serviceStatuses[n.id] ?? 'healthy',
      })),
      edges: LINEAGE_EDGES,
    };
  }

  public queryMetrics(filter?: { service?: string; metric?: string; limit?: number }): MetricPoint[] {
    let items = this.metrics;
    if (filter?.service) {
      items = items.filter((m) => m.service === filter.service);
    }
    if (filter?.metric) {
      items = items.filter((m) => m.metric === filter.metric);
    }
    const limit = filter?.limit ?? 120;
    return items.slice(Math.max(0, items.length - limit));
  }

  public searchLogs(filter?: { service?: string; level?: string; query?: string; limit?: number }): LogEntry[] {
    let items = this.logs;
    if (filter?.service) {
      items = items.filter((l) => l.service === filter.service);
    }
    const level = filter?.level?.toUpperCase();
    if (level) {
      items = items.filter((l) => l.level === level);
    }
    if (filter?.query) {
      const q = filter.query.toLowerCase();
      items = items.filter((l) => l.message.toLowerCase().includes(q) || l.service.toLowerCase().includes(q));
    }
    return items.slice(0, filter?.limit ?? 40);
  }

  public inspectChanges(filter?: { service?: string; limit?: number }): ChangeEvent[] {
    let items = this.changes;
    if (filter?.service) {
      items = items.filter((c) => c.service === filter.service);
    }
    return items.slice(0, filter?.limit ?? 20);
  }

  public inspectDlq(filter?: { service?: string; limit?: number }): QuarantinedFrame[] {
    let items = this.dlq;
    if (filter?.service) {
      items = items.filter((d) => d.service === filter.service);
    }
    return items.slice(0, filter?.limit ?? 15);
  }

  public getSnapshot(): PlatformSnapshot {
    const latestMetrics: Record<string, Record<string, number>> = {};
    for (const point of this.metrics) {
      if (!latestMetrics[point.service]) {
        latestMetrics[point.service] = {};
      }
      latestMetrics[point.service][point.metric] = point.value;
    }

    return {
      tick: this.tickCount,
      timestamp: new Date().toISOString(),
      activeScenario: this.activeScenarioId,
      services: this.getLineageGraph().nodes,
      latestMetrics,
      recentSignals: [],
      recentLogs: this.logs.slice(0, 12),
      recentChanges: this.changes.slice(0, 8),
    };
  }
}
