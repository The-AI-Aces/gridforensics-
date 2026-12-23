import React from 'react';
import { CheckCircle2, GitFork, MinusCircle } from 'lucide-react';
import type { HypothesisBranch } from '../types';

interface Props {
  branches: HypothesisBranch[];
  signalSummary: string;
}

export const HypothesisTree: React.FC<Props> = ({ branches, signalSummary }) => {
  return (
    <div className="evidence-box" style={{ background: '#ffffff', borderColor: '#d4cebf', padding: '18px 20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <GitFork size={17} color="#1d4ed8" />
          <strong style={{ fontSize: 15 }}>Bayesian Branching Hypothesis Tree</strong>
        </div>
        <span className="pill live">Uniform Prior 20% → Evidence Posterior</span>
      </div>

      <div
        style={{
          padding: '11px 14px',
          borderRadius: 10,
          background: '#14171f',
          color: '#f7f5ef',
          fontSize: 13,
          marginBottom: 16,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <span className="mono" style={{ color: '#fbbf24', fontWeight: 700, fontSize: 11.5 }}>SIGNAL ROOT</span>
        <span>{signalSummary}</span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingLeft: 18, borderLeft: '2px solid #d4cebf' }}>
        {branches.map((b) => {
          const confirmed = b.status === 'CONFIRMED';
          return (
            <div
              key={b.id}
              style={{
                padding: '14px 16px',
                borderRadius: 11,
                border: confirmed ? '1.5px solid #1d4ed8' : '1px solid #e2ddd0',
                background: confirmed ? '#eff6ff' : '#f7f5ef',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                  {confirmed ? (
                    <CheckCircle2 size={16} color="#047857" />
                  ) : (
                    <MinusCircle size={16} color="#6f7685" />
                  )}
                  <span style={{ fontWeight: 700, fontSize: 14, color: confirmed ? '#14171f' : '#434a59' }}>
                    {b.title}
                  </span>
                  <span className="mono" style={{ fontSize: 12, color: '#6f7685' }}>
                    {b.targetService}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span className="mono" style={{ fontSize: 12, color: '#6f7685' }}>
                    LR {b.likelihoodRatio}×
                  </span>
                  <span className={`pill ${confirmed ? 'readonly' : ''}`}>
                    {b.status} · {b.posteriorPct}%
                  </span>
                </div>
              </div>

              <div style={{ height: 6, borderRadius: 99, background: '#e5e0d3', marginTop: 10, overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${Math.max(3, b.posteriorPct)}%`,
                    height: '100%',
                    background: confirmed ? '#1d4ed8' : '#b8b09f',
                  }}
                />
              </div>

              <div style={{ marginTop: 9, fontSize: 13, color: '#434a59', lineHeight: 1.5 }}>
                <span className="mono" style={{ color: '#1d4ed8', fontWeight: 600 }}>{b.probeTool}</span> →{' '}
                <strong>{b.probeSummary}</strong> · {b.rationale}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
