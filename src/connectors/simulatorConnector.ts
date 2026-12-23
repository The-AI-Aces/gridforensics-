import type { ChangeEvent, LineageGraph, LogEntry, MetricPoint, QuarantinedFrame } from '../types/index.js';
import type { LiveDataPlatform } from '../platform/livePlatform.js';
import type { ReadOnlyConnector } from './types.js';

export class SimulatorReadOnlyConnector implements ReadOnlyConnector {
  public readonly name = 'grid-telemetry-platform';
  public readonly accessMode = 'READ_ONLY' as const;
  private readonly platform: LiveDataPlatform;

  constructor(platform: LiveDataPlatform) {
    this.platform = platform;
  }

  async queryMetrics(filter?: { service?: string; metric?: string; limit?: number }): Promise<MetricPoint[]> {
    return this.platform.queryMetrics(filter);
  }

  async searchLogs(filter?: { service?: string; level?: string; query?: string; limit?: number }): Promise<LogEntry[]> {
    return this.platform.searchLogs(filter);
  }

  async getLineageGraph(): Promise<LineageGraph> {
    return this.platform.getLineageGraph();
  }

  async inspectChanges(filter?: { service?: string; limit?: number }): Promise<ChangeEvent[]> {
    return this.platform.inspectChanges(filter);
  }

  async inspectDlq(filter?: { service?: string; limit?: number }): Promise<QuarantinedFrame[]> {
    return this.platform.inspectDlq(filter);
  }

  async queryWarehouseSql(sql: string): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    return this.platform.warehouseDb.queryReadOnly(sql);
  }
}
