import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Lock, Search } from 'lucide-react';
import type { InvestigationStep } from '../types';

interface Props {
  steps: InvestigationStep[];
  loading: boolean;
}

export const InvestigationTimeline: React.FC<Props> = ({ steps, loading }) => {
  const [showParams, setShowParams] = useState<Record<number, boolean>>({});

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Search size={17} color="#1d4ed8" />
          Phase 2 — Dual-Agent Investigation Trace
        </h2>
        <span className="pill readonly">
          <Lock size={11} /> Investigator + Skeptic
        </span>
      </div>

      {steps.length === 0 && !loading ? (
        <div style={{ padding: '18px 16px', borderRadius: 10, background: '#f3f0e8', color: '#434a59', fontSize: 13.5 }}>
          Launch an investigation to trace each read-only waveform check, syslog query, OTA/NTP audit lookup, TSDB SQL query, and counterfactual verification step.
        </div>
      ) : (
        <div style={{ maxHeight: 590, overflowY: 'auto', paddingRight: 6 }}>
          {steps.map((step) => {
            const hasParams = Boolean(step.toolCall && Object.keys(step.toolCall.params).length > 0);
            const open = Boolean(showParams[step.stepNumber]);
            return (
              <div key={step.stepNumber} className="step-item">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="mono" style={{ fontSize: 11.5, color: '#6f7685', fontWeight: 600 }}>
                      #{step.stepNumber}
                    </span>
                    <span className={`phase-tag phase-${step.phase}`}>{step.phase}</span>
                    {step.toolCall && (
                      <span className="mono" style={{ fontSize: 12, color: '#1d4ed8', fontWeight: 600 }}>
                        {step.toolCall.toolName}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {step.durationMs !== undefined && (
                      <span className="mono" style={{ fontSize: 11.5, color: '#6f7685' }}>
                        {step.durationMs}ms
                      </span>
                    )}
                    {hasParams && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '3px 8px', fontSize: 11 }}
                        onClick={() => setShowParams((p) => ({ ...p, [step.stepNumber]: !p[step.stepNumber] }))}
                      >
                        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} Query
                      </button>
                    )}
                  </div>
                </div>

                <div style={{ fontSize: 13.5, color: '#14171f', lineHeight: 1.5 }}>{step.thought}</div>

                {open && hasParams && (
                  <pre className="raw-pre">{JSON.stringify(step.toolCall?.params, null, 2)}</pre>
                )}

                {step.observation && (
                  <div style={{ marginTop: 8, fontSize: 12.5, color: '#434a59', lineHeight: 1.5 }}>
                    <strong style={{ color: '#047857' }}>Result:</strong> {step.observation}
                  </div>
                )}
              </div>
            );
          })}
          {loading && (
            <div className="step-item" style={{ borderColor: '#1d4ed8' }}>
              <span className="mono" style={{ fontSize: 12.5, color: '#1d4ed8' }}>
                Running read-only forensic probes &amp; Bayesian hypothesis pruning...
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
