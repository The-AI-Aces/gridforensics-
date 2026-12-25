import React, { useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type { ApprovalPackage, DiagnosisReport } from '../types';

interface Props {
  report: DiagnosisReport | null;
  onPackageUpdated: (pkg: ApprovalPackage) => void;
  onAuditRefresh: () => void;
}

export const ApprovalPackageView: React.FC<Props> = ({
  report,
  onPackageUpdated,
  onAuditRefresh,
}) => {
  const [reviewerName, setReviewerName] = useState('On-Call Grid Lead');
  const [reviewerNotes, setReviewerNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [probeMsg, setProbeMsg] = useState<string | null>(null);
  const [copiedCmdIdx, setCopiedCmdIdx] = useState<number | null>(null);

  if (!report) {
    return (
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Lock size={17} color="#1d4ed8" />
            Level 2 — Remediation Recommendation &amp; Human Approval Package
          </h2>
        </div>
        <div style={{ padding: '20px 16px', borderRadius: 10, background: '#f3f0e8', color: '#434a59', fontSize: 14 }}>
          Run an investigation from the <strong>Live Observatory</strong> tab first. Once Level 1 diagnosis completes, Level 2 automatically synthesizes the remediation recommendation, risks, impact, validation checks, and rollback plan, and stops at the Human Approval Gate.
        </div>
      </div>
    );
  }

  const pkg = report.approvalPackage;
  const gate = pkg.approvalGate;

  const submitDecision = async (decision: 'APPROVED_FOR_MANUAL_EXECUTION' | 'REJECTED') => {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/approvals/${pkg.packageId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          reviewedBy: reviewerName,
          reviewerNotes,
        }),
      });
      const data = await res.json();
      if (res.ok && data.approvalPackage) {
        onPackageUpdated(data.approvalPackage);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const probeAutoApply = async () => {
    const res = await fetch(`/api/approvals/${pkg.packageId}/probe-auto-apply`, {
      method: 'POST',
    });
    const data = await res.json();
    setProbeMsg(
      data.blocked
        ? `GATE ENFORCED (changesApplied=${data.changesApplied}): ${data.result?.summary}`
        : 'Unexpected result',
    );
    onAuditRefresh();
  };

  const downloadJsonPackage = () => {
    const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${pkg.packageId}-approval-package.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyCommand = async (idx: number, cmd: string) => {
    await navigator.clipboard.writeText(cmd);
    setCopiedCmdIdx(idx);
    setTimeout(() => setCopiedCmdIdx(null), 1800);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* Human Approval Gate Hard-Stop Banner */}
      <div
        className="card"
        style={{
          borderColor: gate.humanDecision === 'REJECTED' ? '#dc2626' : '#b45309',
          background: gate.humanDecision === 'APPROVED_FOR_MANUAL_EXECUTION' ? '#f0fdf4' : '#fffdf7',
        }}
      >
        <div className="card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Lock size={18} color="#b45309" />
            <h2 className="card-title">
              Approval Package ({pkg.packageId}) — {pkg.title}
            </h2>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <span className="pill warn">{gate.gateStatus}</span>
            <span className="pill readonly">Changes Applied: {gate.changesApplied}</span>
            <button className="btn" onClick={downloadJsonPackage}>
              <Download size={13} /> Export Approval Package (.json)
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, marginBottom: 16 }}>
          <div className="evidence-box" style={{ marginBottom: 0, background: '#ffffff' }}>
            <div style={{ fontSize: 11.5, color: '#6f7685', fontWeight: 600 }}>Target &amp; Change Type</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: '#14171f', marginTop: 4 }}>{pkg.targetService}</div>
            <div style={{ fontSize: 12.5, color: '#434a59', marginTop: 2 }}>{pkg.changeType}</div>
          </div>
          <div className="evidence-box" style={{ marginBottom: 0, background: '#ffffff' }}>
            <div style={{ fontSize: 11.5, color: '#6f7685', fontWeight: 600 }}>Required Approver Roles</div>
            <div style={{ fontSize: 13.5, fontWeight: 600, color: '#1d4ed8', marginTop: 4 }}>
              {gate.requiredApproverRoles.join(' · ')}
            </div>
          </div>
          <div className="evidence-box" style={{ marginBottom: 0, background: '#ffffff' }}>
            <div style={{ fontSize: 11.5, color: '#6f7685', fontWeight: 600 }}>Human Sign-Off Status</div>
            <div style={{ marginTop: 6 }}>
              <span
                className={`pill ${
                  gate.humanDecision === 'APPROVED_FOR_MANUAL_EXECUTION'
                    ? 'readonly'
                    : gate.humanDecision === 'REJECTED'
                      ? 'critical'
                      : 'warn'
                }`}
              >
                {gate.humanDecision}
              </span>
            </div>
          </div>
          <div className="evidence-box" style={{ marginBottom: 0, background: '#ffffff' }}>
            <div style={{ fontSize: 11.5, color: '#6f7685', fontWeight: 600 }}>Package SHA-256 Digest</div>
            <div className="mono" style={{ fontSize: 12.5, color: '#14171f', marginTop: 6 }}>
              {pkg.packageDigestSha256.slice(0, 20)}…
            </div>
          </div>
        </div>

        <div style={{ fontSize: 14, color: '#14171f', lineHeight: 1.6 }}>{pkg.remediationSummary}</div>
      </div>

      {/* Proposed Dry-Run Steps (Never Executed by Agent) */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <ClipboardCheck size={17} color="#1d4ed8" />
            Proposed Dry-Run Runbook (Human Execution Only)
          </h2>
          <span className="pill readonly">Agent Execution Permitted: FALSE</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {pkg.proposedDryRunSteps.map((step) => (
            <div key={step.order} className="evidence-box" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <span className="mono" style={{ color: '#1d4ed8', fontWeight: 700, marginRight: 8 }}>
                    Step {step.order}
                  </span>
                  <strong>{step.label}</strong>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span className="pill">{step.executionMode}</span>
                  <button className="btn" style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => copyCommand(step.order, step.commandOrAction)}>
                    <Copy size={12} /> {copiedCmdIdx === step.order ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
              <pre className="raw-pre">{step.commandOrAction}</pre>
            </div>
          ))}
        </div>
      </div>

      {/* Risks & Impact Assessment */}
      <div className="grid-main">
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <AlertOctagon size={17} color="#dc2626" />
              Remediation Risks &amp; Mitigations
            </h2>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {pkg.risks.map((r) => (
              <div key={r.id} className="evidence-box" style={{ marginBottom: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <span className={`pill ${r.severity === 'HIGH' ? 'critical' : r.severity === 'MEDIUM' ? 'warn' : 'live'}`}>
                    {r.severity} RISK
                  </span>
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: '#14171f', marginBottom: 6 }}>{r.risk}</div>
                <div style={{ fontSize: 13, color: '#434a59' }}>
                  <strong style={{ color: '#047857' }}>Mitigation:</strong> {r.mitigation}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <ShieldCheck size={17} color="#047857" />
              Impact Assessment
            </h2>
          </div>

          <p style={{ fontSize: 13.5, color: '#14171f', marginTop: 0, lineHeight: 1.6 }}>
            {pkg.impact.operationalImpactSummary}
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12, marginBottom: 14 }}>
            <div className="evidence-box" style={{ marginBottom: 0 }}>
              <div style={{ fontSize: 12, color: '#6f7685' }}>Projected Completeness</div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 700, color: '#047857', marginTop: 4 }}>
                {pkg.impact.projectedRecoveryPct}%
              </div>
            </div>
            <div className="evidence-box" style={{ marginBottom: 0 }}>
              <div style={{ fontSize: 12, color: '#6f7685' }}>Estimated Window</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#14171f', marginTop: 6 }}>
                {pkg.impact.estimatedExecutionWindow}
              </div>
            </div>
            <div className="evidence-box" style={{ marginBottom: 0 }}>
              <div style={{ fontSize: 12, color: '#6f7685' }}>Affected Smart Meters</div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 700, color: '#1d4ed8', marginTop: 4 }}>
                {pkg.impact.affectedMetersCount.toLocaleString()}
              </div>
            </div>
            <div className="evidence-box" style={{ marginBottom: 0 }}>
              <div style={{ fontSize: 12, color: '#6f7685' }}>Monitored Load at Risk</div>
              <div className="mono" style={{ fontSize: 20, fontWeight: 700, color: '#b45309', marginTop: 4 }}>
                {pkg.impact.affectedMegawattsAtRisk} MW
              </div>
            </div>
          </div>

          <div style={{ fontSize: 13, color: '#434a59' }}>
            <strong>Downstream Blast Radius:</strong>{' '}
            <span className="mono">{pkg.impact.blastRadiusServices.join(', ') || 'None'}</span>
          </div>
        </div>
      </div>

      {/* Validation Approach & Rollback Considerations */}
      <div className="grid-main">
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <CheckCircle2 size={17} color="#1d4ed8" />
              Validation Approach (Soak: {pkg.validationApproach.soakWindowMinutes} min)
            </h2>
          </div>

          <p style={{ fontSize: 13.5, color: '#434a59', marginTop: 0 }}>{pkg.validationApproach.approachSummary}</p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
            {pkg.validationApproach.checks.map((ck, idx) => (
              <div key={idx} className="evidence-box" style={{ marginBottom: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                  <span className={`pill ${ck.phase === 'PRE_CHECK' ? 'live' : 'readonly'}`}>{ck.phase}</span>
                  <strong style={{ fontSize: 13 }}>{ck.description}</strong>
                </div>
                <pre className="raw-pre" style={{ marginTop: 6 }}>{ck.readOnlyProbe}</pre>
                <div style={{ fontSize: 12.5, color: '#047857', marginTop: 6, fontWeight: 600 }}>
                  Pass Condition: {ck.expectedPassCondition}
                </div>
              </div>
            ))}
          </div>

          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>Success Criteria</div>
          <ul style={{ margin: 0, paddingLeft: 18, color: '#434a59', fontSize: 13, lineHeight: 1.6 }}>
            {pkg.validationApproach.successCriteria.map((sc, idx) => (
              <li key={idx}>{sc}</li>
            ))}
          </ul>
        </div>

        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <RotateCcw size={17} color="#b45309" />
              Rollback Considerations (RTO: {pkg.rollbackConsiderations.recoveryTimeObjective})
            </h2>
          </div>

          <div className="evidence-box">
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6, color: '#dc2626' }}>
              Immediate Abort / Rollback Triggers
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, color: '#434a59', fontSize: 13, lineHeight: 1.6 }}>
              {pkg.rollbackConsiderations.triggerConditions.map((tr, idx) => (
                <li key={idx}>{tr}</li>
              ))}
            </ul>
          </div>

          <div className="evidence-box">
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6, color: '#14171f' }}>
              Rollback Procedure
            </div>
            <ol style={{ margin: 0, paddingLeft: 18, color: '#434a59', fontSize: 13, lineHeight: 1.65 }}>
              {pkg.rollbackConsiderations.rollbackSteps.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ol>
          </div>

          <div className="evidence-box" style={{ marginBottom: 0, background: '#ecfdf5', borderColor: 'rgba(4,120,87,0.28)' }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: '#047857', marginBottom: 4 }}>
              Data &amp; State Preservation Guarantee
            </div>
            <div style={{ fontSize: 13, color: '#14171f' }}>
              {pkg.rollbackConsiderations.statePreservationGuarantee}
            </div>
          </div>
        </div>
      </div>

      {/* Human Approval Gate Control + Live Execution-Block Demo Probe */}
      <div className="card" style={{ borderColor: '#14171f' }}>
        <div className="card-header">
          <h2 className="card-title">
            <UserCheck size={17} color="#14171f" />
            Human Approval Gate Sign-Off &amp; Policy Enforcement Probe
          </h2>
          <button className="btn btn-danger" onClick={probeAutoApply}>
            <ShieldAlert size={14} /> Demo: Probe Auto-Apply Block
          </button>
        </div>

        <p style={{ fontSize: 13.5, color: '#434a59', marginTop: 0 }}>
          Approving records human authorization for manual execution outside the agent. <strong>The agent applies zero changes</strong> and stops permanently at this gate.
        </p>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 12, marginBottom: 14 }}>
          <input
            className="input-field"
            value={reviewerName}
            onChange={(e) => setReviewerName(e.target.value)}
            placeholder="Approver name / role"
          />
          <input
            className="input-field"
            value={reviewerNotes}
            onChange={(e) => setReviewerNotes(e.target.value)}
            placeholder="Optional change ticket ID or operator notes (e.g. CHG-2026-8841)"
          />
        </div>

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            className="btn btn-primary"
            disabled={submitting}
            onClick={() => submitDecision('APPROVED_FOR_MANUAL_EXECUTION')}
          >
            <CheckCircle2 size={14} /> Approve Package (Manual Execution Only)
          </button>
          <button
            className="btn btn-danger"
            disabled={submitting}
            onClick={() => submitDecision('REJECTED')}
          >
            <XCircle size={14} /> Reject &amp; Escalate
          </button>

          {gate.reviewedAt && (
            <span style={{ fontSize: 13, color: '#434a59' }}>
              Recorded <strong>{gate.humanDecision}</strong> by <strong>{gate.reviewedBy}</strong> at{' '}
              {new Date(gate.reviewedAt).toLocaleTimeString()} (changesApplied=0)
            </span>
          )}
        </div>

        {probeMsg && (
          <div
            style={{
              marginTop: 14,
              padding: '10px 14px',
              borderRadius: 9,
              background: '#fef2f2',
              border: '1px solid rgba(220, 38, 38, 0.35)',
              color: '#dc2626',
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            {probeMsg}
          </div>
        )}
      </div>
    </div>
  );
};
