import type { ChangeEvent, LineageGraph, LogEntry, MetricPoint, QuarantinedFrame } from '../types/index.js';

export interface ReadOnlyConnector {
  readonly name: string;
  readonly accessMode: 'READ_ONLY';
  queryMetrics(filter?: { service?: string; metric?: string; limit?: number }): Promise<MetricPoint[]>;
  searchLogs(filter?: { service?: string; level?: string; query?: string; limit?: number }): Promise<LogEntry[]>;
  getLineageGraph(): Promise<LineageGraph>;
  inspectChanges(filter?: { service?: string; limit?: number }): Promise<ChangeEvent[]>;
  inspectDlq(filter?: { service?: string; limit?: number }): Promise<QuarantinedFrame[]>;
  queryWarehouseSql(sql: string): Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
}
