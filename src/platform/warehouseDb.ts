import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertReadOnlySql } from '../guardrails/readOnlyGuard.js';

export class WarehouseDatabase {
  private readonly dbPath: string;
  private writerDb: DatabaseSync;
  private readerDb: DatabaseSync;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    mkdirSync(dirname(dbPath), { recursive: true });

    this.writerDb = new DatabaseSync(dbPath);
    this.writerDb.exec('PRAGMA journal_mode = WAL;');
    this.writerDb.exec('PRAGMA busy_timeout = 3000;');
    this.initSchema();
    this.seedBaseline();

    // Investigator strictly uses a SQLite-enforced READ-ONLY connection handle
    this.readerDb = new DatabaseSync(dbPath, { readOnly: true });
  }

  private initSchema(): void {
    this.writerDb.exec(`
      CREATE TABLE IF NOT EXISTS meter_readings_ts (
        frame_id TEXT PRIMARY KEY,
        gateway_id TEXT NOT NULL,
        substation_id TEXT NOT NULL,
        voltage_kv REAL NOT NULL,
        power_kwh REAL NOT NULL,
        event_ts TEXT NOT NULL,
        ingest_ts TEXT NOT NULL,
        skew_sec REAL NOT NULL,
        firmware_ver TEXT NOT NULL,
        quality_flag TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ingest_pipeline_runs (
        run_id TEXT PRIMARY KEY,
        job_name TEXT NOT NULL,
        status TEXT NOT NULL,
        frames_in INTEGER NOT NULL,
        frames_accepted INTEGER NOT NULL,
        frames_dropped INTEGER NOT NULL DEFAULT 0,
        dup_count INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        error_summary TEXT
      );

      CREATE TABLE IF NOT EXISTS tsdb_lock_activity (
        pid INTEGER PRIMARY KEY,
        usename TEXT NOT NULL,
        application_name TEXT NOT NULL,
        state TEXT NOT NULL,
        wait_event_type TEXT,
        wait_event TEXT,
        query_duration_ms INTEGER NOT NULL,
        blocked_by_pid INTEGER,
        query_preview TEXT NOT NULL,
        captured_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS edge_gateway_configs (
        gateway_id TEXT PRIMARY KEY,
        firmware_ver TEXT NOT NULL,
        ntp_server TEXT NOT NULL,
        ntp_offset_ms INTEGER NOT NULL,
        unit_scale TEXT NOT NULL,
        qos_level INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  public seedBaseline(): void {
    this.writerDb.exec(`
      DELETE FROM meter_readings_ts;
      DELETE FROM ingest_pipeline_runs;
      DELETE FROM tsdb_lock_activity;
      DELETE FROM edge_gateway_configs;
    `);

    const now = Date.now();
    const insertReading = this.writerDb.prepare(`
      INSERT INTO meter_readings_ts (frame_id, gateway_id, substation_id, voltage_kv, power_kwh, event_ts, ingest_ts, skew_sec, firmware_ver, quality_flag)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (let i = 1; i <= 18; i++) {
      const t = new Date(now - i * 30_000).toISOString();
      const voltage = Number((229.6 + Math.sin(i) * 0.45).toFixed(4));
      const power = Number((42.5 + (i % 5) * 3.2).toFixed(2));
      insertReading.run(
        `frm_base_${1000 + i}`,
        'edge-gateway-gw04',
        'substation-north-pmu',
        voltage,
        power,
        t,
        t,
        0.12,
        'fw-v4.8.1',
        'VALID',
      );
    }

    const insertRun = this.writerDb.prepare(`
      INSERT INTO ingest_pipeline_runs (run_id, job_name, status, frames_in, frames_accepted, frames_dropped, dup_count, duration_ms, started_at, error_summary)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertRun.run('run_norm_101', 'stream-normalizer', 'SUCCESS', 18400, 18400, 0, 12, 410, new Date(now - 180_000).toISOString(), null);
    insertRun.run('run_ml_101', 'load-forecast-ml', 'SUCCESS', 18400, 18400, 0, 0, 620, new Date(now - 120_000).toISOString(), null);

    const insertLock = this.writerDb.prepare(`
      INSERT INTO tsdb_lock_activity (pid, usename, application_name, state, wait_event_type, wait_event, query_duration_ms, blocked_by_pid, query_preview, captured_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertLock.run(5201, 'tsdb_writer', 'stream-normalizer', 'idle in transaction', null, null, 85, null, 'COMMIT', new Date(now - 20_000).toISOString());

    const insertCfg = this.writerDb.prepare(`
      INSERT INTO edge_gateway_configs (gateway_id, firmware_ver, ntp_server, ntp_offset_ms, unit_scale, qos_level, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertCfg.run('edge-gateway-gw04', 'fw-v4.8.1', 'ntp1.grid.internal', 14, 'kWh', 1, new Date(now - 86_400_000).toISOString());
    insertCfg.run('edge-gateway-gw02', 'fw-v4.8.1', 'ntp1.grid.internal', 9, 'kWh', 1, new Date(now - 86_400_000).toISOString());
  }

  public applyScenarioMutation(scenarioId: string): void {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();

    if (scenarioId === 'ntp_clock_skew') {
      const futureTs = new Date(nowMs + 1_164_000).toISOString();
      const insertReading = this.writerDb.prepare(`
        INSERT OR REPLACE INTO meter_readings_ts (frame_id, gateway_id, substation_id, voltage_kv, power_kwh, event_ts, ingest_ts, skew_sec, firmware_ver, quality_flag)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (let i = 1; i <= 8; i++) {
        insertReading.run(
          `frm_skew_${i}`,
          'edge-gateway-gw04',
          'substation-north-pmu',
          229.9,
          44.2 + i,
          futureTs,
          now,
          1164.0,
          'fw-v4.8.1',
          'DROPPED_FUTURE_WATERMARK',
        );
      }

      this.writerDb.prepare(`
        UPDATE edge_gateway_configs SET ntp_server = 'unsynced-local-rtc', ntp_offset_ms = 1164000, updated_at = ?
        WHERE gateway_id = 'edge-gateway-gw04'
      `).run(now);

      this.writerDb.prepare(`
        INSERT OR REPLACE INTO ingest_pipeline_runs (run_id, job_name, status, frames_in, frames_accepted, frames_dropped, dup_count, duration_ms, started_at, error_summary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'run_norm_skew_201',
        'stream-normalizer',
        'DEGRADED',
        18600,
        2230,
        16370,
        0,
        490,
        now,
        'WatermarkDropException: 88.0% of frames from edge-gateway-gw04 exceed max_allowed_future_skew (1164s > 30s)',
      );
    } else if (scenarioId === 'stuck_sensor_freeze') {
      const insertReading = this.writerDb.prepare(`
        INSERT OR REPLACE INTO meter_readings_ts (frame_id, gateway_id, substation_id, voltage_kv, power_kwh, event_ts, ingest_ts, skew_sec, firmware_ver, quality_flag)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (let i = 1; i <= 10; i++) {
        const ts = new Date(nowMs - (10 - i) * 5_000).toISOString();
        insertReading.run(
          `frm_freeze_${i}`,
          'edge-gateway-gw04',
          'substation-north-pmu',
          229.84,
          41.0,
          ts,
          ts,
          0.1,
          'fw-v4.8.1',
          'ZERO_VARIANCE_SUSPECT',
        );
      }

      this.writerDb.prepare(`
        INSERT OR REPLACE INTO ingest_pipeline_runs (run_id, job_name, status, frames_in, frames_accepted, frames_dropped, dup_count, duration_ms, started_at, error_summary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'run_ml_freeze_301',
        'load-forecast-ml',
        'DEGRADED',
        18200,
        18200,
        0,
        0,
        740,
        now,
        'ForecastResidualDrift: substation-north-pmu voltage_kv variance=0.0000 across 10 consecutive windows (frozen telemetry)',
      );
    } else if (scenarioId === 'firmware_endian_bug') {
      const insertReading = this.writerDb.prepare(`
        INSERT OR REPLACE INTO meter_readings_ts (frame_id, gateway_id, substation_id, voltage_kv, power_kwh, event_ts, ingest_ts, skew_sec, firmware_ver, quality_flag)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (let i = 1; i <= 8; i++) {
        insertReading.run(
          `frm_fw_${i}`,
          'edge-gateway-gw04',
          'substation-north-pmu',
          230.1,
          46800.0 + i * 100,
          now,
          now,
          0.2,
          'fw-v4.8.2',
          'REJECTED_RANGE_OVERFLOW',
        );
      }

      this.writerDb.prepare(`
        UPDATE edge_gateway_configs SET firmware_ver = 'fw-v4.8.2', unit_scale = 'Wh (1000x bug)', updated_at = ?
        WHERE gateway_id = 'edge-gateway-gw04'
      `).run(now);

      this.writerDb.prepare(`
        INSERT OR REPLACE INTO ingest_pipeline_runs (run_id, job_name, status, frames_in, frames_accepted, frames_dropped, dup_count, duration_ms, started_at, error_summary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'run_norm_fw_401',
        'stream-normalizer',
        'FAILED',
        18500,
        1950,
        16550,
        0,
        520,
        now,
        'PhysicalRangeViolation: power_kwh=46800.0 exceeds feeder max (500 kWh) after fw-v4.8.2 rollout (Wh emitted as kWh)',
      );
    } else if (scenarioId === 'mqtt_qos_storm') {
      this.writerDb.prepare(`
        INSERT OR REPLACE INTO edge_gateway_configs (gateway_id, firmware_ver, ntp_server, ntp_offset_ms, unit_scale, qos_level, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run('edge-gateway-gw04', 'fw-v4.8.1', 'ntp1.grid.internal', 18, 'kWh', 2, now);

      this.writerDb.prepare(`
        INSERT OR REPLACE INTO ingest_pipeline_runs (run_id, job_name, status, frames_in, frames_accepted, frames_dropped, dup_count, duration_ms, started_at, error_summary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'run_norm_qos_501',
        'stream-normalizer',
        'RETRYING',
        51200,
        18400,
        0,
        32800,
        8940,
        now,
        'DedupStateCachePressure: mqtt-telemetry-broker QoS-2 redelivery storm (64.1% duplicate frames)',
      );
    } else if (scenarioId === 'tsdb_retention_lock') {
      this.writerDb.prepare(`
        INSERT OR REPLACE INTO tsdb_lock_activity (pid, usename, application_name, state, wait_event_type, wait_event, query_duration_ms, blocked_by_pid, query_preview, captured_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(7741, 'tsdb_admin', 'manual-chunk-recompress', 'active', 'IO', 'DataFileExtend', 392000, null, 'LOCK TABLE meter_readings_ts IN ACCESS EXCLUSIVE MODE; -- compress_chunk_hypertable', now);

      this.writerDb.prepare(`
        INSERT OR REPLACE INTO tsdb_lock_activity (pid, usename, application_name, state, wait_event_type, wait_event, query_duration_ms, blocked_by_pid, query_preview, captured_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(7755, 'tsdb_writer', 'stream-normalizer', 'active', 'Lock', 'relation', 142000, 7741, 'INSERT INTO meter_readings_ts ... ON CONFLICT DO NOTHING', now);

      this.writerDb.prepare(`
        INSERT OR REPLACE INTO tsdb_lock_activity (pid, usename, application_name, state, wait_event_type, wait_event, query_duration_ms, blocked_by_pid, query_preview, captured_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(7763, 'scada_reader', 'scada-dispatch-api', 'active', 'Lock', 'relation', 128000, 7741, 'SELECT substation_id, AVG(voltage_kv) FROM meter_readings_ts', now);

      this.writerDb.prepare(`
        INSERT OR REPLACE INTO ingest_pipeline_runs (run_id, job_name, status, frames_in, frames_accepted, frames_dropped, dup_count, duration_ms, started_at, error_summary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'run_tsdb_lock_601',
        'stream-normalizer',
        'STALLED',
        18400,
        0,
        0,
        0,
        142000,
        now,
        'QueryTimeout: waiting on AccessExclusiveLock held by pid 7741 (manual-chunk-recompress)',
      );
    }
  }

  public queryReadOnly(sql: string): { rows: Record<string, unknown>[]; rowCount: number } {
    const cleanSql = assertReadOnlySql(sql, 'timescale-grid-db');
    const stmt = this.readerDb.prepare(cleanSql);
    const rows = stmt.all() as Record<string, unknown>[];
    return { rows, rowCount: rows.length };
  }

  public close(): void {
    this.readerDb.close();
    this.writerDb.close();
  }
}
