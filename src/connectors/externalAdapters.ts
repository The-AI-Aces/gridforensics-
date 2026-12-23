import { assertReadOnlyHttpMethod, assertReadOnlySql, readOnlyFetch } from '../guardrails/readOnlyGuard.js';
import type { MetricPoint } from '../types/index.js';

/**
 * Production-ready Read-Only Prometheus HTTP adapter.
 * Enforces GET-only HTTP transport via readOnlyFetch().
 */
export class PrometheusReadOnlyAdapter {
  public readonly accessMode = 'READ_ONLY' as const;
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async instantQuery(promql: string): Promise<MetricPoint[]> {
    const url = `${this.baseUrl}/api/v1/query?query=${encodeURIComponent(promql)}`;
    assertReadOnlyHttpMethod('GET', 'prometheus', url);
    const res = await readOnlyFetch('prometheus', url, { method: 'GET' });
    if (!res.ok) {
      throw new Error(`Prometheus read-only query failed (${res.status}): ${res.statusText}`);
    }
    const payload = (await res.json()) as {
      status: string;
      data?: { result?: Array<{ metric: Record<string, string>; value: [number, string] }> };
    };

    const results = payload.data?.result ?? [];
    return results.map((item) => ({
      timestamp: new Date(item.value[0] * 1000).toISOString(),
      service: item.metric.service ?? item.metric.job ?? 'unknown',
      metric: item.metric.__name__ ?? promql,
      value: Number(item.value[1]),
      unit: 'raw',
      baseline: Number(item.value[1]),
    }));
  }
}

/**
 * Read-Only SQL query wrapper template for external PostgreSQL / Snowflake / BigQuery adapters.
 * Wraps every query with assertReadOnlySql() and READ ONLY transaction boundaries.
 */
export function buildReadOnlyPostgresEnvelope(sql: string): string {
  const safeSql = assertReadOnlySql(sql, 'external-postgres');
  return `BEGIN TRANSACTION READ ONLY; ${safeSql}; COMMIT;`;
}
