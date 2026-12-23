import React, { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Crosshair,
  Scale,
  ShieldCheck,
} from 'lucide-react';
import type { DiagnosisReport } from '../types';
import { HypothesisTree } from './HypothesisTree';

interface Props {
  report: DiagnosisReport | null;
}

function buildMarkdownPostmortem(report: DiagnosisReport): string {
  const evidenceLines = report.supportingEvidence
    .map((e) => `- **[${e.sourceSystem} / ${e.toolUsed}] ${e.title}**: ${e.detail}`)
    .join('\n');
  const treeLines = report.hypothesisTree
    .map((h) => `- **[${h.status} · ${h.posteriorPct}%]** ${h.title} (${h.targetService}) — ${h.probeSummary}`)
    .join('\n');
  const actionsLines = report.recommendedActions
    .map((a) => `- **[${a.priority}]** ${a.action} _(${a.note})_`)
    .join('\n');

  return `# GridForensics RCA Brief — ${report.investigationId}
- **Completed At**: ${report.completedAt}
- **Engine**: ${report.engineMode} + Adversarial Skeptic Verifier
- **Confidence**: ${report.confidence.overall}% (${report.confidence.level})
- **Read-Only Certificate**: All Read-Only=${report.readOnlyCompliance.allSystemsReadOnly}, Tool Calls=${report.readOnlyCompliance.totalToolCalls}, Blocked Mutations=${report.readOnlyCompliance.blockedMutationAttempts}, Audit Head SHA-256=\`${report.readOnlyCompliance.auditHeadHash}\`

## Abnormal Signal
${report.signal.summary}

## What Went Wrong
${report.whatWentWrong}

## Where
- **Origin Service**: \`${report.where.rootCauseService}\`
- **Downstream Blast Radius (${report.where.affectedDownstream.length})**: ${report.where.affectedDownstream.join(', ')}

## Why
${report.why}

## Bayesian Hypothesis Tree
${treeLines}

## Read-Only Counterfactual Replay Simulation
${report.skepticReview.replaySimulation.simulationNote}

## Supporting Evidence
${evidenceLines}

## Advisory Remediation (Human-Approved Only)
${actionsLines}
`;
}

export const DiagnosisCard: React.FC<Props> = ({ report }) => {
  const [expandedEvidence, setExpandedEvidence] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);

  if (!report) {
    return (
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Crosshair size={17} color="#047857" />
            Phase 3 — Forensic Root Cause Diagnosis
          </h2>
        </div>
        <div style={{ padding: '20px 16px', borderRadius: 10, background: '#f3f0e8', color: '#434a59', fontSize: 14 }}>
          No completed diagnosis yet. Run an investigation from the <strong>Live Observatory</strong> tab to generate the Bayesian Hypothesis Tree, Counterfactual Replay, and verified Diagnosis Report.
        </div>
      </div>
    );
  }

  const toggleEvidence = (id: string) => {
    setExpandedEvidence((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const copyPostmortem = async () => {
    await navigator.clipboard.writeText(buildMarkdownPostmortem(report));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const replay = report.skepticReview.replaySimulation;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <div className="card" style={{ borderColor: '#1d4ed8' }}>
        <div className="card-header">
          <h2 className="card-title">
            <Crosshair size={18} color="#047857" />
            Root Cause Diagnosis ({report.investigationId})
          </h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="pill live">Engine: {report.engineMode}</span>
            <span className={`pill ${report.skepticReview.verdict === 'CONFIRMED' ? 'readonly' : 'warn'}`}>
              Skeptic: {report.skepticReview.verdict}
            </span>
            <span className="pill readonly">
              Confidence: {report.confidence.overall}% ({report.confidence.level})
            </span>
            <button className="btn" onClick={copyPostmortem}>
              <Copy size={13} /> {copied ? 'Copied .md!' : 'Copy Postmortem (.md)'}
            </button>
          </div>
        </div>

        {/* What / Where / Why */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
          <div className="evidence-box" style={{ marginBottom: 0 }}>
            <div className="mono" style={{ fontSize: 11, color: '#1d4ed8', fontWeight: 700, textTransform: 'uppercase' }}>
              What Went Wrong
            </div>
            <div style={{ fontSize: 14, color: '#14171f', marginTop: 8, lineHeight: 1.6 }}>{report.whatWentWrong}</div>
          </div>

          <div className="evidence-box" style={{ marginBottom: 0 }}>
            <div className="mono" style={{ fontSize: 11, color: '#dc2626', fontWeight: 700, textTransform: 'uppercase' }}>
              Where (Origin &amp; Blast Radius)
            </div>
            <div className="mono" style={{ fontSize: 17, fontWeight: 700, color: '#dc2626', marginTop: 8 }}>
              {report.where.rootCauseService}
            </div>
            <div style={{ fontSize: 13, color: '#434a59', marginTop: 8, lineHeight: 1.55 }}>
              Impacted downstream ({report.where.affectedDownstream.length}):{' '}
              <span className="mono" style={{ color: '#14171f' }}>
                {report.where.affectedDownstream.join(', ') || 'none'}
              </span>
            </div>
          </div>

          <div className="evidence-box" style={{ marginBottom: 0 }}>
            <div className="mono" style={{ fontSize: 11, color: '#b45309', fontWeight: 700, textTransform: 'uppercase' }}>
              Why (Causal Mechanism)
            </div>
            <div style={{ fontSize: 14, color: '#14171f', marginTop: 8, lineHeight: 1.6 }}>{report.why}</div>
          </div>
        </div>
      </div>

      {/* Bayesian Hypothesis Tree */}
      <HypothesisTree branches={report.hypothesisTree} signalSummary={report.signal.summary} />

      {/* Counterfactual Replay Simulation + Skeptic Probes */}
      <div className="card" style={{ borderColor: 'rgba(180, 83, 9, 0.35)', background: '#fffdf7' }}>
        <div className="card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <Scale size={17} color="#b45309" />
            <h2 className="card-title">Read-Only Counterfactual Replay &amp; Skeptic Verification</h2>
          </div>
          <span style={{ fontSize: 13, color: '#b45309', fontWeight: 600 }}>{report.skepticReview.summary}</span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, marginBottom: 18 }}>
          <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: 10, border: '1px solid #e5dcc5' }}>
            <div style={{ fontSize: 12, color: '#6f7685' }}>Current Completeness</div>
            <div className="mono" style={{ fontSize: 21, fontWeight: 700, color: '#dc2626', marginTop: 4 }}>
              {replay.baselineCompletenessPct}%
            </div>
          </div>
          <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: 10, border: '1px solid #e5dcc5' }}>
            <div style={{ fontSize: 12, color: '#6f7685' }}>Projected Recovery</div>
            <div className="mono" style={{ fontSize: 21, fontWeight: 700, color: '#047857', marginTop: 4 }}>
              {replay.projectedRecoveryPct}%
            </div>
          </div>
          <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: 10, border: '1px solid #e5dcc5' }}>
            <div style={{ fontSize: 12, color: '#6f7685' }}>Monitored Load at Risk</div>
            <div className="mono" style={{ fontSize: 21, fontWeight: 700, color: '#b45309', marginTop: 4 }}>
              {replay.affectedMegawattsAtRisk} MW
            </div>
          </div>
          <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: 10, border: '1px solid #e5dcc5' }}>
            <div style={{ fontSize: 12, color: '#6f7685' }}>Affected Smart Meters</div>
            <div className="mono" style={{ fontSize: 21, fontWeight: 700, color: '#1d4ed8', marginTop: 4 }}>
              {replay.affectedMetersCount.toLocaleString()}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {report.skepticReview.checks.map((ck) => (
            <div key={ck.id} style={{ fontSize: 13.5, display: 'flex', gap: 10, alignItems: 'flex-start', lineHeight: 1.55 }}>
              <span className={`pill ${ck.outcome === 'PASSED' ? 'readonly' : 'warn'}`}>{ck.outcome}</span>
              <div>
                <strong style={{ color: '#14171f' }}>{ck.question}</strong>{' '}
                <span style={{ color: '#434a59' }}>— {ck.finding}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Causal Timeline + Confidence Breakdown side by side */}
      <div className="grid-main">
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              <Clock size={17} color="#1d4ed8" />
              Chronological Causal Timeline
            </h2>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {report.causalTimeline.map((ev, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', fontSize: 13, lineHeight: 1.5 }}>
                <span className="mono" style={{ minWidth: 88, color: '#1d4ed8', fontWeight: 700 }}>
                  {ev.relativeLabel}
                </span>
                <div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 3 }}>
                    <span className={`pill ${ev.stage === 'TRIGGER' ? 'critical' : ev.stage === 'SYMPTOM' ? 'warn' : 'live'}`}>
                      {ev.stage}
                    </span>
                    <span className="mono" style={{ fontWeight: 600 }}>{ev.service}</span>
                  </div>
                  <div style={{ color: '#434a59' }}>{ev.detail}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h2 className="card-title">Confidence Calibration Breakdown</h2>
          </div>
          <p style={{ fontSize: 13, color: '#434a59', marginTop: 0 }}>{report.confidence.explanation}</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
            {Object.entries(report.confidence.factors).map(([key, val]) => (
              <div key={key} style={{ background: '#f3f0e8', padding: '12px 14px', borderRadius: 10, border: '1px solid #e2ddd0' }}>
                <div style={{ fontSize: 12, color: '#434a59' }}>{key}</div>
                <div className="mono" style={{ fontSize: 19, fontWeight: 700, color: '#047857', marginTop: 4 }}>
                  {val}%
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Supporting Evidence + Advisory Actions */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            Verified Read-Only Evidence ({report.supportingEvidence.length} Artifacts)
          </h2>
          <div className="pill readonly">
            <ShieldCheck size={14} />
            {report.readOnlyCompliance.totalToolCalls} tools · {report.readOnlyCompliance.blockedMutationAttempts} blocked · SHA-256:{' '}
            {report.readOnlyCompliance.chainIntegrityValid ? 'VERIFIED' : 'INVALID'}
          </div>
        </div>

        {report.supportingEvidence.map((ev) => {
          const open = Boolean(expandedEvidence[ev.id]);
          return (
            <div key={ev.id} className="evidence-box">
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', gap: 12 }}
                onClick={() => toggleEvidence(ev.id)}
              >
                <div>
                  <span className="mono" style={{ fontSize: 11.5, color: '#1d4ed8', marginRight: 8, fontWeight: 600 }}>
                    [{ev.sourceSystem} · {ev.toolUsed}]
                  </span>
                  <strong style={{ fontSize: 13.5 }}>{ev.title}</strong>
                  <div style={{ fontSize: 13, color: '#434a59', marginTop: 4 }}>{ev.detail}</div>
                </div>
                {open ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
              </div>
              {open && <pre className="raw-pre">{JSON.stringify(ev.rawSnippet, null, 2)}</pre>}
            </div>
          );
        })}

        <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid #e2ddd0' }}>
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 10 }}>
            Advisory Human Remediation Steps (Never Executed by Agent)
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {report.recommendedActions.map((act, i) => (
              <div key={i} style={{ fontSize: 13.5, color: '#14171f', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <CheckCircle2 size={15} color="#047857" />
                <span className="mono" style={{ color: '#1d4ed8', fontWeight: 700 }}>[{act.priority}]</span>
                <span>{act.action}</span>
                <span style={{ color: '#6f7685', fontSize: 12.5 }}>({act.note})</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
