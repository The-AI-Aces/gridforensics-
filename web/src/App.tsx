import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  GitBranch,
  Lock,
  Play,
  Radio,
  RotateCcw,
  ScrollText,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { ApprovalPackageView } from './components/ApprovalPackageView';
import { AuditLedger } from './components/AuditLedger';
import { DiagnosisCard } from './components/DiagnosisCard';
import { InvestigationTimeline } from './components/InvestigationTimeline';
import { LineageGraph } from './components/LineageGraph';
import { TelemetryPanel } from './components/TelemetryPanel';
import type {
  AnomalySignal,
  ApprovalPackage,
  AuditEntry,
  DiagnosisReport,
  InvestigationStep,
  LineageGraph as LineageGraphType,
  MetricPoint,
  PlatformSnapshot,
  ScenarioDefinition,
} from './types';

type Tab = 'observatory' | 'diagnosis' | 'approval' | 'audit' | 'logs';

export function App() {
  const [tab, setTab] = useState<Tab>('observatory');
  const [snapshot, setSnapshot] = useState<PlatformSnapshot | null>(null);
  const [lineage, setLineage] = useState<LineageGraphType>({ nodes: [], edges: [] });
  const [metricsHistory, setMetricsHistory] = useState<MetricPoint[]>([]);
  const [scenarios, setScenarios] = useState<ScenarioDefinition[]>([]);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>('ntp_clock_skew');
  const [activeScenario, setActiveScenario] = useState<string | null>(null);
  const [steps, setSteps] = useState<InvestigationStep[]>([]);
  const [report, setReport] = useState<DiagnosisReport | null>(null);
  const [investigating, setInvestigating] = useState(false);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [compliance, setCompliance] = useState<{
    totalToolCalls: number;
    blockedMutationAttempts: number;
    allSystemsReadOnly: boolean;
    chainIntegrityValid?: boolean;
    auditHeadHash?: string;
  }>({
    totalToolCalls: 0,
    blockedMutationAttempts: 0,
    allSystemsReadOnly: true,
    chainIntegrityValid: true,
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [showCustomSignal, setShowCustomSignal] = useState(false);
  const [customService, setCustomService] = useState('load-forecast-ml');
  const [customMetric, setCustomMetric] = useState('forecast_mape_pct');
  const [customObserved, setCustomObserved] = useState(34.8);
  const [customBaseline, setCustomBaseline] = useState(2.1);
  const [customSummary, setCustomSummary] = useState(
    'SCADA alert: load-forecast-ml 15m MAPE spiked to 34.8% vs 2.1% baseline',
  );

  const loadFullState = useCallback(async () => {
    const [snapRes, scenRes, auditRes] = await Promise.all([
      fetch('/api/platform/snapshot').then((r) => r.json()),
      fetch('/api/scenarios').then((r) => r.json()),
      fetch('/api/audit').then((r) => r.json()),
    ]);
    setSnapshot(snapRes.snapshot);
    setLineage(snapRes.lineage);
    setMetricsHistory(snapRes.metricsHistory);
    setScenarios(scenRes.scenarios);
    setActiveScenario(scenRes.activeScenario);
    setAuditEntries(auditRes.entries);
    setCompliance(auditRes.compliance);
  }, []);

  const refreshAudit = useCallback(async () => {
    const res = await fetch('/api/audit').then((r) => r.json());
    setAuditEntries(res.entries);
    setCompliance(res.compliance);
  }, []);

  useEffect(() => {
    loadFullState();
    const evtSource = new EventSource('/api/stream');
    evtSource.addEventListener('telemetry', (e) => {
      const next = JSON.parse((e as MessageEvent).data) as PlatformSnapshot;
      setSnapshot(next);
      setActiveScenario(next.activeScenario);
      fetch('/api/platform/snapshot')
        .then((r) => r.json())
        .then((d) => {
          setLineage(d.lineage);
          setMetricsHistory(d.metricsHistory);
        })
        .catch(() => {});
    });
    return () => evtSource.close();
  }, [loadFullState]);

  const injectScenario = async (scenarioId: string) => {
    setErrorMsg(null);
    setReport(null);
    setSteps([]);
    const res = await fetch('/api/scenarios/inject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenarioId }),
    });
    const data = await res.json();
    setSnapshot(data.snapshot);
    setActiveScenario(scenarioId);
    await loadFullState();
  };

  const resetHealthy = async () => {
    setErrorMsg(null);
    setReport(null);
    setSteps([]);
    await fetch('/api/scenarios/reset', { method: 'POST' });
    await loadFullState();
  };

  const runInvestigation = async (signal?: AnomalySignal) => {
    setErrorMsg(null);
    setInvestigating(true);
    setSteps([]);
    try {
      const res = await fetch('/api/investigate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signal }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Investigation failed');
      } else {
        setReport(data.report);
        setSteps(data.report.steps);
        await refreshAudit();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Network error');
    } finally {
      setInvestigating(false);
    }
  };

  const runCustomSignalInvestigation = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInvestigating(true);
    setSteps([]);
    try {
      const res = await fetch('/api/investigate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customSignal: {
            service: customService,
            metric: customMetric,
            observedValue: Number(customObserved),
            baselineValue: Number(customBaseline),
            unit: 'raw',
            summary: customSummary,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Custom signal investigation failed');
      } else {
        setReport(data.report);
        setSteps(data.report.steps);
        await refreshAudit();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Network error');
    } finally {
      setInvestigating(false);
    }
  };

  const injectAndInvestigate = async (scenarioId: string) => {
    await injectScenario(scenarioId);
    await runInvestigation();
  };

  const selectedScenario = scenarios.find((s) => s.id === selectedScenarioId) ?? scenarios[0];

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Radio size={22} />
          </div>
          <div>
            <h1>GridForensics</h1>
            <p>Autonomous Read-Only Smart-Grid &amp; IoT Edge Data Platform Investigator</p>
          </div>
        </div>

        <div className="topbar-badges">
          <span className="pill live">
            <Activity size={12} /> Live Grid Stream
          </span>
          <span className="pill readonly">
            <ShieldCheck size={12} /> SHA-256 Read-Only
          </span>
        </div>
      </header>

      {/* Clean, Spacious Incident Control Strip */}
      <section className="control-strip">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#14171f' }}>
              Field Fault Simulator
            </div>
            <div style={{ fontSize: 13, color: '#6f7685' }}>
              Select a Smart-Grid incident below to inject live abnormal telemetry and launch the read-only investigation.
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-amber" onClick={() => setShowCustomSignal((v) => !v)}>
              <SlidersHorizontal size={14} /> {showCustomSignal ? 'Hide Custom Signal' : 'Custom Signal'}
            </button>
            <button className="btn" onClick={resetHealthy}>
              <RotateCcw size={14} /> Reset Nominal
            </button>
          </div>
        </div>

        <div className="scenario-pills">
          {scenarios.map((sc) => {
            const isSelected = sc.id === selectedScenarioId;
            const isFaultActive = sc.id === activeScenario;
            return (
              <button
                key={sc.id}
                className={`scenario-tab ${isFaultActive ? 'fault-active' : isSelected ? 'selected' : ''}`}
                onClick={() => setSelectedScenarioId(sc.id)}
              >
                {sc.name}
              </button>
            );
          })}
        </div>

        {selectedScenario && (
          <div
            style={{
              marginTop: 16,
              padding: '16px 18px',
              borderRadius: 12,
              background: '#f3f0e8',
              border: '1px solid #e2ddd0',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 18,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ flex: 1, minWidth: 260 }}>
              <div className="mono" style={{ fontSize: 11, fontWeight: 700, color: '#1d4ed8', marginBottom: 4 }}>
                {selectedScenario.category.toUpperCase()}
              </div>
              <div style={{ fontSize: 14, color: '#14171f', lineHeight: 1.55 }}>
                {selectedScenario.description}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10, flexShrink: 0 }}>
              <button className="btn" onClick={() => injectScenario(selectedScenario.id)}>
                Inject Fault
              </button>
              <button
                className="btn btn-primary"
                disabled={investigating}
                onClick={() => injectAndInvestigate(selectedScenario.id)}
              >
                <Play size={13} /> {investigating ? 'Investigating...' : 'Inject & Diagnose'}
              </button>
            </div>
          </div>
        )}

        {showCustomSignal && (
          <form onSubmit={runCustomSignalInvestigation} style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid #e2ddd0' }}>
            <div style={{ fontSize: 13.5, fontWeight: 700, marginBottom: 10, color: '#b45309' }}>
              Dispatch Custom Abnormal Signal (e.g. External SCADA / Prometheus Webhook)
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 10 }}>
              <input className="input-field mono" value={customService} onChange={(e) => setCustomService(e.target.value)} placeholder="service" />
              <input className="input-field mono" value={customMetric} onChange={(e) => setCustomMetric(e.target.value)} placeholder="metric" />
              <input type="number" step="0.1" className="input-field mono" value={customObserved} onChange={(e) => setCustomObserved(Number(e.target.value))} placeholder="observedValue" />
              <input type="number" step="0.1" className="input-field mono" value={customBaseline} onChange={(e) => setCustomBaseline(Number(e.target.value))} placeholder="baselineValue" />
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <input
                className="input-field"
                style={{ flex: 1, minWidth: 260 }}
                value={customSummary}
                onChange={(e) => setCustomSummary(e.target.value)}
                placeholder="Abnormal signal description"
              />
              <button type="submit" className="btn btn-primary" disabled={investigating}>
                <Send size={13} /> Dispatch to Agent
              </button>
            </div>
          </form>
        )}
      </section>

      {errorMsg && (
        <div
          style={{
            marginBottom: 20,
            padding: '12px 16px',
            borderRadius: 12,
            background: '#fef2f2',
            border: '1px solid rgba(220, 38, 38, 0.35)',
            color: '#dc2626',
            fontSize: 13.5,
          }}
        >
          {errorMsg}
        </div>
      )}

      <nav className="tabs">
        <button className={`tab-btn ${tab === 'observatory' ? 'active' : ''}`} onClick={() => setTab('observatory')}>
          <Activity size={15} /> Live Observatory
        </button>
        <button className={`tab-btn ${tab === 'diagnosis' ? 'active' : ''}`} onClick={() => setTab('diagnosis')}>
          <Sparkles size={15} /> Diagnosis &amp; Hypothesis Tree {report ? `(${report.confidence.overall}%)` : ''}
        </button>
        <button className={`tab-btn ${tab === 'approval' ? 'active' : ''}`} onClick={() => setTab('approval')}>
          <Lock size={15} /> Approval Gate {report ? `(${report.approvalPackage.approvalGate.humanDecision})` : ''}
        </button>
        <button className={`tab-btn ${tab === 'audit' ? 'active' : ''}`} onClick={() => setTab('audit')}>
          <ShieldCheck size={15} /> Read-Only Audit ({compliance.totalToolCalls})
        </button>
        <button className={`tab-btn ${tab === 'logs' ? 'active' : ''}`} onClick={() => setTab('logs')}>
          <ScrollText size={15} /> Syslog &amp; OTA Audit
        </button>
      </nav>

      {tab === 'observatory' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          {report && (
            <div
              className="card"
              style={{
                borderColor: '#1d4ed8',
                background: '#eff6ff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 18,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ flex: 1, minWidth: 280 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
                  <span className="pill readonly">Diagnosis Ready · {report.confidence.overall}% Confidence</span>
                  <span className="pill warn">Stopped at Approval Gate · 0 Changes Applied</span>
                  <span className="mono" style={{ fontSize: 13, fontWeight: 700, color: '#dc2626' }}>
                    Origin: {report.where.rootCauseService}
                  </span>
                </div>
                <div style={{ fontSize: 14.5, color: '#14171f', fontWeight: 500 }}>{report.whatWentWrong}</div>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button className="btn" onClick={() => setTab('diagnosis')}>
                  Diagnosis &amp; Evidence <ArrowRight size={14} />
                </button>
                <button className="btn btn-primary" onClick={() => setTab('approval')}>
                  Review Approval Package <ArrowRight size={14} />
                </button>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-header">
              <h2 className="card-title">
                <GitBranch size={17} color="#1d4ed8" />
                Smart-Grid &amp; IoT Edge Topology Schematic
              </h2>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize: 12, color: '#6f7685' }}>
                <span>● Healthy</span>
                <span style={{ color: '#b45309' }}>● Degraded</span>
                <span style={{ color: '#dc2626', fontWeight: 600 }}>● Origin Fault</span>
              </div>
            </div>
            <LineageGraph
              graph={lineage}
              rootCauseService={report?.where.rootCauseService}
              affectedDownstream={report?.where.affectedDownstream}
              symptomService={report?.signal.service ?? snapshot?.recentSignals?.[0]?.service}
            />
          </div>

          <div className="grid-main">
            <TelemetryPanel
              snapshot={snapshot}
              metricsHistory={metricsHistory}
              onInvestigateSignal={(sig) => runInvestigation(sig)}
              investigating={investigating}
            />
            <InvestigationTimeline steps={steps} loading={investigating} />
          </div>
        </div>
      )}

      {tab === 'diagnosis' && <DiagnosisCard report={report} />}

      {tab === 'approval' && (
        <ApprovalPackageView
          report={report}
          onPackageUpdated={(pkg: ApprovalPackage) =>
            setReport((prev) => (prev ? { ...prev, approvalPackage: pkg } : prev))
          }
          onAuditRefresh={refreshAudit}
        />
      )}

      {tab === 'audit' && (
        <AuditLedger entries={auditEntries} compliance={compliance} onRefresh={refreshAudit} />
      )}

      {tab === 'logs' && (
        <div className="grid-main">
          <div className="card">
            <div className="card-header">
              <h2 className="card-title">Recent Grid Syslog Events</h2>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>Level</th>
                  <th>Node</th>
                  <th>Message</th>
                </tr>
              </thead>
              <tbody>
                {(snapshot?.recentLogs ?? []).map((l) => (
                  <tr key={l.id}>
                    <td>
                      <span className={`pill ${l.level === 'ERROR' || l.level === 'FATAL' ? 'critical' : l.level === 'WARN' ? 'warn' : ''}`}>
                        {l.level}
                      </span>
                    </td>
                    <td className="mono">{l.service}</td>
                    <td>{l.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card">
            <div className="card-header">
              <h2 className="card-title">Recent OTA Firmware &amp; NTP Audit</h2>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Node</th>
                  <th>Summary</th>
                </tr>
              </thead>
              <tbody>
                {(snapshot?.recentChanges ?? []).map((c) => (
                  <tr key={c.id}>
                    <td className="mono">{c.type}</td>
                    <td className="mono">{c.service}</td>
                    <td>{c.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
