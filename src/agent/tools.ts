import { AuditLogger } from '../guardrails/auditLogger.js';
import { ReadOnlyViolationError } from '../guardrails/readOnlyGuard.js';
import type { ReadOnlyConnector } from '../connectors/types.js';

export interface ToolDefinition {
  name: string;
  description: string;
  targetSystem: string;
  parametersSchema: Record<string, unknown>;
}

export const READ_ONLY_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'get_lineage_graph_readonly',
    targetSystem: 'grid-topology-registry',
    description:
      'Read-only lookup of the upstream/downstream Smart-Grid & IoT telemetry topology and live node health.',
    parametersSchema: { type: 'object', properties: {} },
  },
  {
    name: 'query_metrics_readonly',
    targetSystem: 'telemetry-waveform-store',
    description:
      'Read-only query of time-series telemetry (voltage_kv, ntp_clock_skew_sec, duplicate_rate_pct, dlq_frames_fps, forecast_mape_pct, freshness_lag_sec, active_locks).',
    parametersSchema: {
      type: 'object',
      properties: {
        service: { type: 'string' },
        metric: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'query_waveform_stats_readonly',
    targetSystem: 'signal-physics-analyzer',
    description:
      'Read-only waveform entropy & variance inspection across recent telemetry windows (detects zero-variance sensor lockups and sudden scale jumps).',
    parametersSchema: {
      type: 'object',
      properties: {
        service: { type: 'string' },
        metric: { type: 'string' },
      },
    },
  },
  {
    name: 'search_logs_readonly',
    targetSystem: 'central-grid-syslog',
    description:
      'Read-only search of structured edge, broker, normalizer, TSDB, and ML forecast logs.',
    parametersSchema: {
      type: 'object',
      properties: {
        service: { type: 'string' },
        level: { type: 'string' },
        query: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'inspect_recent_changes_readonly',
    targetSystem: 'ota-and-ntp-audit-log',
    description:
      'Read-only inspection of OTA firmware rollouts, NTP clock-sync events, broker QoS configs, and TSDB maintenance jobs.',
    parametersSchema: {
      type: 'object',
      properties: {
        service: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'inspect_dlq_samples_readonly',
    targetSystem: 'quarantine-frame-inspector',
    description:
      'Read-only inspection of quarantined IoT telemetry frames rejected by stream-normalizer watermarks or physical range checks.',
    parametersSchema: {
      type: 'object',
      properties: {
        service: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'query_warehouse_readonly',
    targetSystem: 'timescale-grid-db',
    description:
      'Executes a strictly READ-ONLY SQL query (SELECT, WITH, EXPLAIN, or safe metadata PRAGMA) against the live Timescale Grid SQLite warehouse (tables: meter_readings_ts, ingest_pipeline_runs, tsdb_lock_activity, edge_gateway_configs). Mutating SQL is blocked.',
    parametersSchema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'Read-only SELECT/WITH/EXPLAIN SQL statement' },
      },
      required: ['sql'],
    },
  },
];

export interface ExecutedToolResult {
  ok: boolean;
  toolName: string;
  targetSystem: string;
  durationMs: number;
  summary: string;
  data: unknown;
  blockedViolation?: boolean;
}

export class ReadOnlyToolSuite {
  private readonly connector: ReadOnlyConnector;
  private readonly auditLogger: AuditLogger;

  constructor(connector: ReadOnlyConnector, auditLogger: AuditLogger) {
    this.connector = connector;
    this.auditLogger = auditLogger;
  }

  public async execute(
    investigationId: string,
    toolName: string,
    params: Record<string, unknown> = {},
  ): Promise<ExecutedToolResult> {
    const start = Date.now();
    const def = READ_ONLY_TOOL_DEFINITIONS.find((t) => t.name === toolName);
    const targetSystem = def?.targetSystem ?? 'unknown-system';

    try {
      let data: unknown;
      let summary = '';

      switch (toolName) {
        case 'get_lineage_graph_readonly': {
          const graph = await this.connector.getLineageGraph();
          data = graph;
          const unhealthy = graph.nodes.filter((n) => n.status !== 'healthy').map((n) => `${n.id}(${n.status})`);
          summary = `Retrieved ${graph.nodes.length} grid nodes, ${graph.edges.length} edges; degraded: ${unhealthy.length ? unhealthy.join(', ') : 'none'}`;
          break;
        }
        case 'query_metrics_readonly': {
          const service = typeof params.service === 'string' ? params.service : undefined;
          const metric = typeof params.metric === 'string' ? params.metric : undefined;
          const limit = typeof params.limit === 'number' ? params.limit : 60;
          const points = await this.connector.queryMetrics({ service, metric, limit });
          data = points;
          summary = `Fetched ${points.length} waveform samples${service ? ` for ${service}` : ''}`;
          break;
        }
        case 'query_waveform_stats_readonly': {
          const service = typeof params.service === 'string' ? params.service : 'substation-north-pmu';
          const metric = typeof params.metric === 'string' ? params.metric : 'voltage_kv';
          const points = await this.connector.queryMetrics({ service, metric, limit: 12 });
          const recent = points.slice(-5).map((p) => p.value);
          const avg = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : 0;
          const variance =
            recent.length > 1 ? recent.reduce((s, v) => s + (v - avg) ** 2, 0) / recent.length : 0;
          data = { service, metric, samples: recent, mean: Number(avg.toFixed(4)), variance: Number(variance.toFixed(6)) };
          summary = `Waveform stats for ${service}.${metric}: mean=${avg.toFixed(3)}, variance=${variance.toFixed(6)}`;
          break;
        }
        case 'search_logs_readonly': {
          const service = typeof params.service === 'string' ? params.service : undefined;
          const level = typeof params.level === 'string' ? params.level : undefined;
          const query = typeof params.query === 'string' ? params.query : undefined;
          const limit = typeof params.limit === 'number' ? params.limit : 25;
          const logs = await this.connector.searchLogs({ service, level, query, limit });
          data = logs;
          summary = `Found ${logs.length} grid log entries${service ? ` on ${service}` : ''}`;
          break;
        }
        case 'inspect_recent_changes_readonly': {
          const service = typeof params.service === 'string' ? params.service : undefined;
          const limit = typeof params.limit === 'number' ? params.limit : 15;
          const changes = await this.connector.inspectChanges({ service, limit });
          data = changes;
          summary = `Inspected ${changes.length} OTA/NTP/maintenance events`;
          break;
        }
        case 'inspect_dlq_samples_readonly': {
          const service = typeof params.service === 'string' ? params.service : undefined;
          const limit = typeof params.limit === 'number' ? params.limit : 10;
          const dlq = await this.connector.inspectDlq({ service, limit });
          data = dlq;
          summary = `Inspected ${dlq.length} quarantined telemetry frames`;
          break;
        }
        case 'query_warehouse_readonly': {
          const sql = typeof params.sql === 'string' ? params.sql : '';
          const result = await this.connector.queryWarehouseSql(sql);
          data = result;
          summary = `Executed read-only TSDB SQL (${result.rowCount} rows returned)`;
          break;
        }
        default: {
          throw new ReadOnlyViolationError(
            `Tool "${toolName}" is not in the approved read-only tool registry.`,
            targetSystem,
            toolName,
          );
        }
      }

      const durationMs = Math.max(1, Date.now() - start);
      this.auditLogger.record({
        investigationId,
        toolName,
        targetSystem,
        actionDescription: `Executed ${toolName}`,
        queryOrParams: params,
        status: 'ALLOWED',
        durationMs,
        resultSummary: summary,
      });

      return { ok: true, toolName, targetSystem, durationMs, summary, data };
    } catch (err) {
      const durationMs = Math.max(1, Date.now() - start);
      const isViolation = err instanceof ReadOnlyViolationError;
      const message = err instanceof Error ? err.message : String(err);

      this.auditLogger.record({
        investigationId,
        toolName,
        targetSystem,
        actionDescription: isViolation ? `BLOCKED: ${message}` : `Error in ${toolName}`,
        queryOrParams: params,
        status: isViolation ? 'BLOCKED_MUTATION' : 'ALLOWED',
        durationMs,
        resultSummary: message,
      });

      return {
        ok: false,
        toolName,
        targetSystem,
        durationMs,
        summary: message,
        data: { error: message, blocked: isViolation },
        blockedViolation: isViolation,
      };
    }
  }
}
