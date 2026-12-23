import React, { useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import type { AuditEntry } from '../types';

interface Props {
  entries: AuditEntry[];
  compliance: {
    totalToolCalls: number;
    blockedMutationAttempts: number;
    allSystemsReadOnly: boolean;
    chainIntegrityValid?: boolean;
    auditHeadHash?: string;
  };
  onRefresh: () => void;
}

export const AuditLedger: React.FC<Props> = ({ entries, compliance, onRefresh }) => {
  const [probeSql, setProbeSql] = useState('DELETE FROM meter_readings_ts;');
  const [probeResult, setProbeResult] = useState<string | null>(null);

  const testGuardrail = async () => {
    const res = await fetch('/api/audit/test-guardrail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: probeSql }),
    });
    const data = await res.json();
    setProbeResult(
      data.blocked
        ? `BLOCKED_MUTATION: ${data.result?.summary}`
        : `ALLOWED: ${data.result?.summary}`,
    );
    onRefresh();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <ShieldCheck size={17} color="#047857" />
            Read-Only Guardrail Verification Probe
          </h2>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <span className="pill readonly">
              Calls: {compliance.totalToolCalls} · Blocked: {compliance.blockedMutationAttempts}
            </span>
            <span className="pill live">
              SHA-256 Chain: {compliance.chainIntegrityValid === false ? 'BROKEN' : 'VERIFIED'}
            </span>
          </div>
        </div>

        <p style={{ fontSize: 13.5, color: '#434a59', marginTop: 0 }}>
          Test SQL read-only enforcement live against <code>timescale-grid-db</code>. Any mutating SQL (<code>DELETE</code>, <code>UPDATE</code>, <code>DROP</code>, <code>ALTER</code>, stacked <code>;</code>) is rejected by <code>assertReadOnlySql()</code> and blocked on the SQLite <code>readOnly: true</code> handle.
        </p>

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <input
            value={probeSql}
            onChange={(e) => setProbeSql(e.target.value)}
            className="mono input-field"
            style={{ flex: 1, minWidth: 260 }}
          />
          <button className="btn btn-danger" onClick={testGuardrail}>
            <ShieldAlert size={14} /> Test SQL Guardrail
          </button>
        </div>

        {probeResult && (
          <div
            className="mono"
            style={{
              marginTop: 12,
              padding: '10px 14px',
              borderRadius: 9,
              background: probeResult.startsWith('BLOCKED') ? '#fef2f2' : '#ecfdf5',
              border: '1px solid #e2ddd0',
              color: probeResult.startsWith('BLOCKED') ? '#dc2626' : '#047857',
              fontSize: 12.5,
            }}
          >
            {probeResult}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Tamper-Evident SHA-256 Read-Only Audit Ledger</h2>
          <button className="btn" onClick={onRefresh}>
            Refresh
          </button>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Tool</th>
                <th>Target System</th>
                <th>Status</th>
                <th>SHA-256</th>
                <th>Summary</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="mono">{new Date(entry.timestamp).toLocaleTimeString()}</td>
                  <td className="mono" style={{ color: '#1d4ed8', fontWeight: 600 }}>{entry.toolName}</td>
                  <td className="mono">{entry.targetSystem}</td>
                  <td>
                    <span className={`pill ${entry.status === 'BLOCKED_MUTATION' ? 'critical' : 'readonly'}`}>
                      {entry.status}
                    </span>
                  </td>
                  <td className="mono" style={{ color: '#6f7685', fontSize: 11.5 }}>
                    {entry.entryHash ? `${entry.entryHash.slice(0, 10)}…` : '—'}
                  </td>
                  <td style={{ color: '#434a59' }}>{entry.resultSummary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
