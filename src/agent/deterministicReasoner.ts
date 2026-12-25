import { randomUUID } from 'node:crypto';
import type {
  AnomalySignal,
  CausalTimelineEvent,
  ChangeEvent,
  ConfidenceBreakdown,
  DiagnosisReport,
  DraftDiagnosisReport,
  EvidenceItem,
  HypothesisBranch,
  InvestigationStep,
  LineageGraph,
  LogEntry,
  QuarantinedFrame,
} from '../types/index.js';
import type { AuditLogger } from '../guardrails/auditLogger.js';
import type { ReadOnlyToolSuite } from './tools.js';

interface BranchCandidate {
  id: string;
  title: string;
  targetService: string;
  category: string;
  likelihoodScore: number;
  probeTool: string;
  probeSummary: string;
  evidence: EvidenceItem[];
  causalChain: string[];
  whatWentWrong: string;
  why: string;
  recommendedActions: DiagnosisReport['recommendedActions'];
  rationaleParts: string[];
}

function getDownstreamServices(graph: LineageGraph, rootService: string): string[] {
  const visited = new Set<string>();
  const queue = [rootService];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of graph.edges) {
      if (edge.from === current && !visited.has(edge.to)) {
        visited.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  return Array.from(visited);
}

function computeConfidenceLevel(score: number): ConfidenceBreakdown['level'] {
  if (score >= 90) return 'VERY_HIGH';
  if (score >= 75) return 'HIGH';
  if (score >= 55) return 'MEDIUM';
  return 'LOW';
}

export async function runDeterministicInvestigation(
  investigationId: string,
  signal: AnomalySignal,
  tools: ReadOnlyToolSuite,
  auditLogger: AuditLogger,
  onStep?: (step: InvestigationStep) => void,
): Promise<DraftDiagnosisReport> {
  const steps: InvestigationStep[] = [];
  let stepCounter = 0;

  const pushStep = (step: Omit<InvestigationStep, 'stepNumber' | 'timestamp'>) => {
    stepCounter += 1;
    const full: InvestigationStep = {
      stepNumber: stepCounter,
      timestamp: new Date().toISOString(),
      ...step,
    };
    steps.push(full);
    onStep?.(full);
  };

  pushStep({
    phase: 'OBSERVE',
    thought: `Ingested abnormal grid telemetry signal on ${signal.service} (${signal.detectorType}: ${signal.metric} = ${signal.observedValue} ${signal.unit}).`,
    observation: signal.summary,
  });

  // 1. Topology graph
  const lineageRes = await tools.execute(investigationId, 'get_lineage_graph_readonly', {});
  const graph = lineageRes.data as LineageGraph;
  pushStep({
    phase: 'INVESTIGATE',
    thought: `Mapping substation sensors, RF smart-meter mesh, edge gateway, MQTT bus, TSDB, and SCADA topology around ${signal.service}.`,
    toolCall: { toolName: 'get_lineage_graph_readonly', targetSystem: lineageRes.targetSystem, params: {}, accessMode: 'READ_ONLY' },
    observation: lineageRes.summary,
    durationMs: lineageRes.durationMs,
  });

  // 2. Waveform physics / zero-variance check
  const waveRes = await tools.execute(investigationId, 'query_waveform_stats_readonly', {
    service: 'substation-north-pmu',
    metric: 'voltage_kv',
  });
  const waveStats = waveRes.data as { service: string; metric: string; samples: number[]; mean: number; variance: number };
  pushStep({
    phase: 'INVESTIGATE',
    thought: 'Inspecting PMU voltage waveform variance & entropy to test for silent zero-variance sensor freeze.',
    toolCall: {
      toolName: 'query_waveform_stats_readonly',
      targetSystem: waveRes.targetSystem,
      params: { service: 'substation-north-pmu', metric: 'voltage_kv' },
      accessMode: 'READ_ONLY',
    },
    observation: waveRes.summary,
    durationMs: waveRes.durationMs,
  });

  // 3. Grid syslog
  const logsRes = await tools.execute(investigationId, 'search_logs_readonly', { limit: 25 });
  const logs = (logsRes.data as LogEntry[]) ?? [];
  pushStep({
    phase: 'INVESTIGATE',
    thought: 'Searching central grid syslog across edge gateways, MQTT broker, normalizer, and ML forecast jobs.',
    toolCall: { toolName: 'search_logs_readonly', targetSystem: logsRes.targetSystem, params: { limit: 25 }, accessMode: 'READ_ONLY' },
    observation: logsRes.summary,
    durationMs: logsRes.durationMs,
  });

  // 4. OTA firmware & NTP sync audit
  const changesRes = await tools.execute(investigationId, 'inspect_recent_changes_readonly', { limit: 15 });
  const changes = (changesRes.data as ChangeEvent[]) ?? [];
  pushStep({
    phase: 'INVESTIGATE',
    thought: 'Auditing OTA firmware rollouts, NTP clock-sync events, and TSDB maintenance logs.',
    toolCall: { toolName: 'inspect_recent_changes_readonly', targetSystem: changesRes.targetSystem, params: { limit: 15 }, accessMode: 'READ_ONLY' },
    observation: changesRes.summary,
    durationMs: changesRes.durationMs,
  });

  // 5. Read-only TSDB SQL: pipeline runs, gateway configs, lock activity
  const runsSql =
    'SELECT run_id, job_name, status, frames_in, frames_accepted, frames_dropped, dup_count, duration_ms, error_summary FROM ingest_pipeline_runs ORDER BY started_at DESC LIMIT 8';
  const runsRes = await tools.execute(investigationId, 'query_warehouse_readonly', { sql: runsSql });
  const pipelineRuns = ((runsRes.data as { rows?: Record<string, unknown>[] })?.rows ?? []) as Record<string, unknown>[];
  pushStep({
    phase: 'INVESTIGATE',
    thought: 'Querying timescale-grid-db ingest_pipeline_runs via read-only SQL for frame drops, duplicates, and window rejections.',
    toolCall: { toolName: 'query_warehouse_readonly', targetSystem: runsRes.targetSystem, params: { sql: runsSql }, accessMode: 'READ_ONLY' },
    observation: runsRes.summary,
    durationMs: runsRes.durationMs,
  });

  const cfgSql = 'SELECT gateway_id, firmware_ver, ntp_server, ntp_offset_ms, unit_scale, qos_level, updated_at FROM edge_gateway_configs';
  const cfgRes = await tools.execute(investigationId, 'query_warehouse_readonly', { sql: cfgSql });
  const gatewayConfigs = ((cfgRes.data as { rows?: Record<string, unknown>[] })?.rows ?? []) as Record<string, unknown>[];
  pushStep({
    phase: 'INVESTIGATE',
    thought: 'Inspecting edge_gateway_configs via read-only SQL for firmware version, NTP offset, unit scaling, and QoS level.',
    toolCall: { toolName: 'query_warehouse_readonly', targetSystem: cfgRes.targetSystem, params: { sql: cfgSql }, accessMode: 'READ_ONLY' },
    observation: cfgRes.summary,
    durationMs: cfgRes.durationMs,
  });

  const locksSql =
    'SELECT pid, usename, application_name, state, wait_event_type, wait_event, query_duration_ms, blocked_by_pid, query_preview FROM tsdb_lock_activity ORDER BY query_duration_ms DESC LIMIT 10';
  const locksRes = await tools.execute(investigationId, 'query_warehouse_readonly', { sql: locksSql });
  const lockRows = ((locksRes.data as { rows?: Record<string, unknown>[] })?.rows ?? []) as Record<string, unknown>[];
  pushStep({
    phase: 'INVESTIGATE',
    thought: 'Checking tsdb_lock_activity via read-only SQL for hypertable lock contention.',
    toolCall: { toolName: 'query_warehouse_readonly', targetSystem: locksRes.targetSystem, params: { sql: locksSql }, accessMode: 'READ_ONLY' },
    observation: locksRes.summary,
    durationMs: locksRes.durationMs,
  });

  // 6. Quarantined frames
  const dlqRes = await tools.execute(investigationId, 'inspect_dlq_samples_readonly', { limit: 5 });
  const quarantinedFrames = (dlqRes.data as QuarantinedFrame[]) ?? [];
  pushStep({
    phase: 'INVESTIGATE',
    thought: 'Sampling quarantined telemetry frames for timestamp skew or unit overflow anomalies.',
    toolCall: { toolName: 'inspect_dlq_samples_readonly', targetSystem: dlqRes.targetSystem, params: { limit: 5 }, accessMode: 'READ_ONLY' },
    observation: dlqRes.summary,
    durationMs: dlqRes.durationMs,
  });

  // Evaluate Bayesian Hypothesis Tree
  const candidates = evaluateGridHypotheses({
    signal,
    waveStats,
    logs,
    changes,
    pipelineRuns,
    gatewayConfigs,
    lockRows,
    quarantinedFrames,
  });

  candidates.sort((a, b) => b.likelihoodScore - a.likelihoodScore);
  const totalLikelihood = candidates.reduce((s, c) => s + Math.max(1, c.likelihoodScore), 0);

  const hypothesisTree: HypothesisBranch[] = candidates.map((c, idx) => {
    const posteriorPct = Math.round((Math.max(1, c.likelihoodScore) / totalLikelihood) * 100);
    const priorPct = 20;
    const likelihoodRatio = Number((c.likelihoodScore / 15).toFixed(2));
    return {
      id: c.id,
      title: c.title,
      targetService: c.targetService,
      category: c.category,
      priorPct,
      posteriorPct,
      likelihoodRatio,
      status: idx === 0 && c.likelihoodScore >= 40 ? 'CONFIRMED' : 'PRUNED',
      probeTool: c.probeTool,
      probeSummary: c.probeSummary,
      rationale: c.rationaleParts.join(' '),
    };
  });

  const winner = candidates[0];
  const winnerBranch = hypothesisTree[0];
  const runnerUpBranch = hypothesisTree[1];

  const affectedDownstream = getDownstreamServices(graph, winner.targetService);

  const evidenceCorroboration = Math.min(100, 48 + winner.evidence.length * 14);
  const temporalAlignment = winner.evidence.some((e) => e.sourceSystem === 'ota-and-ntp-audit-log') ? 96 : 86;
  const lineageConsistency =
    winner.targetService === signal.service || affectedDownstream.includes(signal.service) ? 96 : 80;
  const bayesianSeparation = Math.min(98, 52 + Math.max(0, winnerBranch.posteriorPct - (runnerUpBranch?.posteriorPct ?? 0)));

  const overallConfidence = Math.min(
    98,
    Math.max(
      45,
      Math.round(
        evidenceCorroboration * 0.35 +
          temporalAlignment * 0.25 +
          lineageConsistency * 0.2 +
          bayesianSeparation * 0.2,
      ),
    ),
  );

  pushStep({
    phase: 'DIAGNOSE',
    thought: `Bayesian Hypothesis Tree converged on "${winner.title}" at ${winner.targetService} (posterior=${winnerBranch.posteriorPct}%, confidence=${overallConfidence}%, ${hypothesisTree.filter((b) => b.status === 'PRUNED').length} branches pruned).`,
    observation: winner.whatWentWrong,
  });

  const causalTimeline = buildCausalTimeline(signal, winner.targetService, winner.evidence);

  return {
    investigationId,
    completedAt: new Date().toISOString(),
    engineMode: 'deterministic',
    signal,
    whatWentWrong: winner.whatWentWrong,
    where: {
      rootCauseService: winner.targetService,
      affectedDownstream,
      blastRadiusCount: affectedDownstream.length + 1,
    },
    why: winner.why,
    causalChain: winner.causalChain,
    causalTimeline,
    confidence: {
      overall: overallConfidence,
      level: computeConfidenceLevel(overallConfidence),
      factors: {
        evidenceCorroboration,
        temporalAlignment,
        lineageConsistency,
        bayesianSeparation,
      },
      explanation: `Posterior probability ${winnerBranch.posteriorPct}% across ${winner.evidence.length} corroborated read-only artifacts (${hypothesisTree.filter((h) => h.status === 'PRUNED').length} competing branches pruned).`,
    },
    supportingEvidence: winner.evidence,
    hypothesisTree,
    skepticReview: {
      verdict: 'CONFIRMED',
      summary: 'Pending counterfactual verification.',
      checks: [],
      replaySimulation: {
        baselineCompletenessPct: 100,
        projectedRecoveryPct: 100,
        affectedMegawattsAtRisk: 0,
        quarantinedFramesCount: 0,
        affectedMetersCount: 0,
        simulationNote: '',
      },
    },
    recommendedActions: winner.recommendedActions,
    readOnlyCompliance: auditLogger.getComplianceSummary(investigationId),
    steps,
  };
}

function buildCausalTimeline(
  signal: AnomalySignal,
  rootCauseService: string,
  evidence: EvidenceItem[],
): CausalTimelineEvent[] {
  const events: CausalTimelineEvent[] = [];
  const signalTime = new Date(signal.detectedAt).getTime();
  const sorted = [...evidence].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  sorted.forEach((ev, idx) => {
    const diffSec = Math.round((new Date(ev.timestamp).getTime() - signalTime) / 1000);
    events.push({
      timestamp: ev.timestamp,
      relativeLabel: diffSec <= 0 ? `T${diffSec}s` : `T+${diffSec}s`,
      service: idx === 0 ? rootCauseService : ev.sourceSystem,
      stage: idx === 0 ? 'TRIGGER' : 'PROPAGATION',
      detail: `${ev.title}: ${ev.detail}`,
    });
  });

  events.push({
    timestamp: signal.detectedAt,
    relativeLabel: 'T+0s (Alert)',
    service: signal.service,
    stage: 'SYMPTOM',
    detail: signal.summary,
  });

  return events.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
}

function evaluateGridHypotheses(ctx: {
  signal: AnomalySignal;
  waveStats: { service: string; metric: string; samples: number[]; mean: number; variance: number };
  logs: LogEntry[];
  changes: ChangeEvent[];
  pipelineRuns: Record<string, unknown>[];
  gatewayConfigs: Record<string, unknown>[];
  lockRows: Record<string, unknown>[];
  quarantinedFrames: QuarantinedFrame[];
}): BranchCandidate[] {
  const candidates: BranchCandidate[] = [];

  // 1. Edge Gateway NTP Clock-Skew Window Poisoning
  {
    const evidence: EvidenceItem[] = [];
    const rationaleParts: string[] = [];
    let score = 4;

    const skewedGw = ctx.gatewayConfigs.find((g) => Number(g.ntp_offset_ms ?? 0) > 30_000);
    if (skewedGw) {
      score += 42;
      rationaleParts.push(`edge_gateway_configs shows ${skewedGw.gateway_id} ntp_offset_ms=${skewedGw.ntp_offset_ms}ms (${skewedGw.ntp_server}).`);
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'timescale-grid-db',
        toolUsed: 'query_warehouse_readonly',
        timestamp: String(skewedGw.updated_at),
        title: 'Gateway NTP Stratum Loss & RTC Drift',
        detail: `${skewedGw.gateway_id} switched to ${skewedGw.ntp_server} with +${Math.round(Number(skewedGw.ntp_offset_ms) / 1000)}s clock skew`,
        relevanceScore: 0.99,
        rawSnippet: skewedGw,
      });
    }

    const ntpChange = ctx.changes.find((c) => c.type === 'ntp_sync_event' || c.summary.includes('NTP'));
    if (ntpChange) {
      score += 24;
      rationaleParts.push(`Audit confirms ${ntpChange.summary}.`);
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'ota-and-ntp-audit-log',
        toolUsed: 'inspect_recent_changes_readonly',
        timestamp: ntpChange.timestamp,
        title: 'chronyd Stratum-1 Lock Loss Event',
        detail: ntpChange.summary,
        relevanceScore: 0.95,
        rawSnippet: ntpChange,
      });
    }

    const watermarkLog = ctx.logs.find((l) => l.message.includes('WatermarkDropException'));
    if (watermarkLog) {
      score += 22;
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'central-grid-syslog',
        toolUsed: 'search_logs_readonly',
        timestamp: watermarkLog.timestamp,
        title: 'Stream Normalizer Future-Timestamp Rejection',
        detail: watermarkLog.message,
        relevanceScore: 0.94,
        rawSnippet: watermarkLog,
      });
    }

    const skewDlq = ctx.quarantinedFrames.find((d) => d.rejectionReason.includes('Future-dated'));
    if (skewDlq) {
      score += 14;
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'quarantine-frame-inspector',
        toolUsed: 'inspect_dlq_samples_readonly',
        timestamp: skewDlq.timestamp,
        title: 'Quarantined Frame +1,164s Skew Sample',
        detail: skewDlq.rejectionReason,
        relevanceScore: 0.92,
        rawSnippet: skewDlq,
      });
    }

    candidates.push({
      id: 'branch_ntp_skew',
      title: 'Edge Gateway NTP Clock-Skew Window Drop',
      targetService: 'edge-gateway-gw04',
      category: 'Temporal Drift',
      likelihoodScore: score,
      probeTool: 'query_warehouse_readonly',
      probeSummary: skewedGw ? `ntp_offset_ms = ${skewedGw.ntp_offset_ms}ms` : 'ntp_offset_ms <= 20ms (nominal)',
      evidence,
      rationaleParts: rationaleParts.length ? rationaleParts : ['Gateway NTP offsets within <20ms tolerance.'],
      whatWentWrong:
        'edge-gateway-gw04 lost NTP stratum-1 synchronization and drifted +1,164s ahead, causing stream-normalizer event-time watermarks to drop 88% of smart-meter frames and degrade load-forecast-ml accuracy.',
      why:
        'When chronyd fell back to an unsynchronized local RTC clock (+19.4m), outgoing telemetry timestamps exceeded stream-normalizer’s 30s future-skew watermark, silently quarantining 16,370 frames.',
      causalChain: [
        'edge-gateway-gw04 lost NTP stratum-1 sync and jumped +1,164s ahead',
        'Smart-meter frames were stamped with future event_ts (+19.4m)',
        'stream-normalizer WatermarkDropException rejected 88% of incoming frames',
        'load-forecast-ml MAPE degraded from 2.1% to 34.8% due to missing feeder intervals',
      ],
      recommendedActions: [
        { priority: 'P0', action: 'Restore chronyd NTP peer sync on edge-gateway-gw04 & step clock cleanly', note: 'Advisory only — requires edge SSH/MDM approval.' },
        { priority: 'P1', action: 'Replay quarantined frames using ingest_ts fallback window alignment', note: 'Recovers missing 15m load-forecast intervals.' },
      ],
    });
  }

  // 2. Substation PMU Zero-Variance Flatline Freeze
  {
    const evidence: EvidenceItem[] = [];
    const rationaleParts: string[] = [];
    let score = 4;

    const isFlatline = ctx.waveStats.samples.length >= 4 && ctx.waveStats.variance === 0;
    if (isFlatline) {
      score += 46;
      rationaleParts.push(`Waveform physics probe measured exact variance=0.000000 on substation-north-pmu.voltage_kv (${ctx.waveStats.mean} kV).`);
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'signal-physics-analyzer',
        toolUsed: 'query_waveform_stats_readonly',
        timestamp: new Date().toISOString(),
        title: 'Zero-Variance PMU Voltage Flatline',
        detail: `Last ${ctx.waveStats.samples.length} samples locked at ${ctx.waveStats.mean} kV (variance=0.000000 vs normal ±0.42 kV)`,
        relevanceScore: 0.99,
        rawSnippet: ctx.waveStats,
      });
    }

    const freezeChange = ctx.changes.find((c) => c.summary.toLowerCase().includes('adc ring-buffer') || c.summary.includes('zero variance'));
    if (freezeChange) {
      score += 24;
      rationaleParts.push(`Watchdog audit recorded ADC ring-buffer stall on substation-north-pmu.`);
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'ota-and-ntp-audit-log',
        toolUsed: 'inspect_recent_changes_readonly',
        timestamp: freezeChange.timestamp,
        title: 'PMU ADC Ring-Buffer Stall Event',
        detail: freezeChange.summary,
        relevanceScore: 0.95,
        rawSnippet: freezeChange,
      });
    }

    const freezeLog = ctx.logs.find((l) => l.message.includes('ForecastResidualDrift') || l.message.includes('DMA sample counter'));
    if (freezeLog) {
      score += 20;
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'central-grid-syslog',
        toolUsed: 'search_logs_readonly',
        timestamp: freezeLog.timestamp,
        title: 'Silent Flatline Masked by Static Band Thresholds',
        detail: freezeLog.message,
        relevanceScore: 0.93,
        rawSnippet: freezeLog,
      });
    }

    candidates.push({
      id: 'branch_sensor_freeze',
      title: 'Substation PMU Zero-Variance Flatline Freeze',
      targetService: 'substation-north-pmu',
      category: 'Silent Sensor Lockup',
      likelihoodScore: score,
      probeTool: 'query_waveform_stats_readonly',
      probeSummary: `voltage_kv variance = ${ctx.waveStats.variance}`,
      evidence,
      rationaleParts: rationaleParts.length ? rationaleParts : [`PMU voltage variance is healthy (${ctx.waveStats.variance}).`],
      whatWentWrong:
        'substation-north-pmu suffered an ADC DMA ring-buffer lockup and froze voltage telemetry at an exact constant 229.8400 kV (zero variance), bypassing static range alerts while corrupting load-forecast-ml predictions.',
      why:
        'Because 229.84 kV falls inside the nominal 220–240 kV safety band, threshold monitors stayed green even though zero-entropy stale values caused ML forecast residuals to diverge to 19.4% MAPE.',
      causalChain: [
        'substation-north-pmu ADC DMA counter stalled at seq=44019',
        'Gateway continuously re-transmitted cached register 229.8400 kV (variance=0)',
        'Static min/max rules passed silently with zero threshold alerts',
        'load-forecast-ml MAPE spiked to 19.4% from frozen voltage features',
      ],
      recommendedActions: [
        { priority: 'P0', action: 'Reset PMU DMA telemetry buffer / fail over to redundant Substation B bus PMU', note: 'Advisory only — requires substation operator dispatch.' },
        { priority: 'P1', action: 'Add rolling minimum-variance / entropy check to stream-normalizer', note: 'Catches frozen sensors even when values sit inside valid bounds.' },
      ],
    });
  }

  // 3. OTA Firmware v4.8.2 Unit Scaling Overflow (Wh vs kWh)
  {
    const evidence: EvidenceItem[] = [];
    const rationaleParts: string[] = [];
    let score = 4;

    const fwCfg = ctx.gatewayConfigs.find((g) => String(g.firmware_ver) === 'fw-v4.8.2' || String(g.unit_scale).includes('1000x'));
    if (fwCfg) {
      score += 42;
      rationaleParts.push(`edge_gateway_configs shows ${fwCfg.gateway_id} upgraded to ${fwCfg.firmware_ver} (${fwCfg.unit_scale}).`);
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'timescale-grid-db',
        toolUsed: 'query_warehouse_readonly',
        timestamp: String(fwCfg.updated_at),
        title: 'Faulty OTA Firmware & Unit Scale Regression',
        detail: `${fwCfg.gateway_id} running ${fwCfg.firmware_ver} with unit_scale=${fwCfg.unit_scale}`,
        relevanceScore: 0.99,
        rawSnippet: fwCfg,
      });
    }

    const fwChange = ctx.changes.find((c) => c.summary.includes('fw-v4.8.2'));
    if (fwChange) {
      score += 24;
      rationaleParts.push(`OTA audit confirms ${fwChange.summary}.`);
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'ota-and-ntp-audit-log',
        toolUsed: 'inspect_recent_changes_readonly',
        timestamp: fwChange.timestamp,
        title: 'OTA Rollout fw-v4.8.2 Change Record',
        detail: fwChange.summary,
        relevanceScore: 0.96,
        rawSnippet: fwChange,
      });
    }

    const fwDlq = ctx.quarantinedFrames.find((d) => d.rejectionReason.includes('PhysicalRangeViolation'));
    if (fwDlq) {
      score += 22;
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'quarantine-frame-inspector',
        toolUsed: 'inspect_dlq_samples_readonly',
        timestamp: fwDlq.timestamp,
        title: 'Quarantined Frame 1,000x Scaling Sample',
        detail: fwDlq.rejectionReason,
        relevanceScore: 0.94,
        rawSnippet: fwDlq,
      });
    }

    candidates.push({
      id: 'branch_firmware_scale',
      title: 'OTA Firmware v4.8.2 Unit Scaling Overflow (Wh vs kWh)',
      targetService: 'edge-gateway-gw04',
      category: 'Edge Firmware Regression',
      likelihoodScore: score,
      probeTool: 'query_warehouse_readonly',
      probeSummary: fwCfg ? `firmware=${fwCfg.firmware_ver}, scale=${fwCfg.unit_scale}` : 'firmware=fw-v4.8.1 (kWh nominal)',
      evidence,
      rationaleParts: rationaleParts.length ? rationaleParts : ['Gateway firmware remains on verified fw-v4.8.1 (kWh).'],
      whatWentWrong:
        'OTA rollout fw-v4.8.2 on edge-gateway-gw04 emitted raw Watt-hours (Wh) labeled as kWh (1,000x scaling jump), triggering stream-normalizer physical range rejections and starving scada-dispatch-api.',
      why:
        'A register divisor regression in fw-v4.8.2 pushed meter readings to ~46,800 kWh per feeder interval, breaching the 500 kWh physical ceiling and sending 89.5% of frames to quarantine.',
      causalChain: [
        'ota-fleet-deployer pushed fw-v4.8.2 to edge-gateway-gw04',
        'Gateway emitted Wh values (46,800+) in the power_kwh field',
        'stream-normalizer quarantined 16,550 frames on PhysicalRangeViolation',
        'scada-dispatch-api completeness plunged to 10.5% with overload false-alarms',
      ],
      recommendedActions: [
        { priority: 'P0', action: 'Roll back edge-gateway-gw04 OTA firmware from fw-v4.8.2 to fw-v4.8.1', note: 'Advisory only — requires OTA fleet approval.' },
        { priority: 'P1', action: 'Add canary physical-unit invariant test to OTA CI pipeline', note: 'Blocks unit-scale regressions prior to field rollout.' },
      ],
    });
  }

  // 4. MQTT QoS-2 Duplicate Redelivery Storm
  {
    const evidence: EvidenceItem[] = [];
    const rationaleParts: string[] = [];
    let score = 4;

    const qosRun = ctx.pipelineRuns.find((r) => Number(r.dup_count ?? 0) > 1000);
    if (qosRun) {
      score += 42;
      rationaleParts.push(`ingest_pipeline_runs shows ${qosRun.dup_count} duplicate frames in ${qosRun.run_id}.`);
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'timescale-grid-db',
        toolUsed: 'query_warehouse_readonly',
        timestamp: new Date().toISOString(),
        title: 'QoS-2 Duplicate Frame Surge in Pipeline Runs',
        detail: `${qosRun.run_id}: ${qosRun.dup_count} duplicate frames out of ${qosRun.frames_in} (${qosRun.error_summary})`,
        relevanceScore: 0.97,
        rawSnippet: qosRun,
      });
    }

    const qosLog = ctx.logs.find((l) => l.message.includes('QoS-2') || l.message.includes('DedupStateCachePressure'));
    if (qosLog) {
      score += 24;
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'central-grid-syslog',
        toolUsed: 'search_logs_readonly',
        timestamp: qosLog.timestamp,
        title: 'MQTT PUBREL Timeout & Dedup Cache Pressure',
        detail: qosLog.message,
        relevanceScore: 0.95,
        rawSnippet: qosLog,
      });
    }

    const qosChange = ctx.changes.find((c) => c.summary.includes('QoS-2'));
    if (qosChange) {
      score += 18;
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'ota-and-ntp-audit-log',
        toolUsed: 'inspect_recent_changes_readonly',
        timestamp: qosChange.timestamp,
        title: 'Backhaul Flap QoS-2 Fallback Event',
        detail: qosChange.summary,
        relevanceScore: 0.91,
        rawSnippet: qosChange,
      });
    }

    candidates.push({
      id: 'branch_mqtt_qos',
      title: 'MQTT QoS-2 Duplicate Redelivery Storm',
      targetService: 'mqtt-telemetry-broker',
      category: 'Broker Redelivery Storm',
      likelihoodScore: score,
      probeTool: 'query_warehouse_readonly',
      probeSummary: qosRun ? `dup_count = ${qosRun.dup_count}` : 'dup_count <= 15 (nominal)',
      evidence,
      rationaleParts: rationaleParts.length ? rationaleParts : ['Duplicate frame rate remains <0.5% baseline.'],
      whatWentWrong:
        'Cellular backhaul packet loss triggered an MQTT QoS-2 PUBREC/PUBREL redelivery storm on mqtt-telemetry-broker (64.1% duplicate frames), saturating stream-normalizer deduplication state and spiking p99 latency to 8,940ms.',
      why:
        'Unacknowledged QoS-2 handshakes caused aggressive broker redeliveries while keeping in-flight queues at 32,800 messages, starving stream-normalizer memory and window throughput.',
      causalChain: [
        'Cellular backhaul flap triggered QoS-2 fallback on edge-gateway-gw04',
        'mqtt-telemetry-broker accumulated 32,800 queued PUBREL retries',
        'Duplicate frame rate hit 64.1% (32,800 dupes per batch)',
        'stream-normalizer p99 latency jumped 42x (210ms → 8,940ms)',
      ],
      recommendedActions: [
        { priority: 'P0', action: 'Switch telemetry topic to QoS-1 with idempotent frame_id upsert in normalizer', note: 'Eliminates 4-way QoS-2 handshake storms on lossy LTE links.' },
        { priority: 'P1', action: 'Increase broker session inflight window & dedup RocksDB cache allocation', note: 'Smooths transient cellular flaps.' },
      ],
    });
  }

  // 5. Time-Series Chunk Compression Exclusive Lock
  {
    const evidence: EvidenceItem[] = [];
    const rationaleParts: string[] = [];
    let score = 4;

    const blocker = ctx.lockRows.find((r) => String(r.query_preview).includes('ACCESS EXCLUSIVE'));
    const blockedCount = ctx.lockRows.filter((r) => r.blocked_by_pid != null).length;

    if (blocker) {
      score += 46;
      rationaleParts.push(`tsdb_lock_activity shows pid ${blocker.pid} (${blocker.application_name}) holding ACCESS EXCLUSIVE lock on meter_readings_ts.`);
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'timescale-grid-db',
        toolUsed: 'query_warehouse_readonly',
        timestamp: String(blocker.captured_at),
        title: `Blocking TSDB Lock Holder PID ${blocker.pid}`,
        detail: `${blocker.application_name} running "${blocker.query_preview}" for ${blocker.query_duration_ms}ms`,
        relevanceScore: 0.99,
        rawSnippet: blocker,
      });
    }

    if (blockedCount > 0) {
      score += 24;
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'timescale-grid-db',
        toolUsed: 'query_warehouse_readonly',
        timestamp: new Date().toISOString(),
        title: 'Blocked Normalizer & SCADA Query Chain',
        detail: `${blockedCount} active TSDB sessions blocked on Lock/relation by pid ${blocker?.pid ?? 'unknown'}`,
        relevanceScore: 0.95,
        rawSnippet: ctx.lockRows.filter((r) => r.blocked_by_pid != null),
      });
    }

    const lockLog = ctx.logs.find((l) => l.message.includes('blocked_by_pid=7741') || l.message.includes('pid 7741'));
    if (lockLog) {
      score += 18;
      evidence.push({
        id: `ev_${randomUUID().slice(0, 6)}`,
        sourceSystem: 'central-grid-syslog',
        toolUsed: 'search_logs_readonly',
        timestamp: lockLog.timestamp,
        title: 'SCADA & Normalizer Lock Wait Log',
        detail: lockLog.message,
        relevanceScore: 0.92,
        rawSnippet: lockLog,
      });
    }

    candidates.push({
      id: 'branch_tsdb_lock',
      title: 'Time-Series Chunk Compression Exclusive Lock',
      targetService: 'timescale-grid-db',
      category: 'TSDB Lock Contention',
      likelihoodScore: score,
      probeTool: 'query_warehouse_readonly',
      probeSummary: blocker ? `blocked_by_pid = ${blocker.pid} (ACCESS EXCLUSIVE)` : '0 blocking locks',
      evidence,
      rationaleParts: rationaleParts.length ? rationaleParts : ['No ACCESS EXCLUSIVE locks in tsdb_lock_activity.'],
      whatWentWrong:
        'A manual chunk recompression job (pid 7741) acquired an ACCESS EXCLUSIVE lock on meter_readings_ts inside timescale-grid-db, stalling all stream-normalizer writes and starving scada-dispatch-api.',
      why:
        'Recompressing an active hypertable chunk without non-blocking lock_timeout held an exclusive relation lock for 392s+, queuing both ingestion writers and SCADA read queries.',
      causalChain: [
        'manual-chunk-recompress (pid 7741) acquired ACCESS EXCLUSIVE lock on meter_readings_ts',
        'stream-normalizer writer (pid 7755) & scada-dispatch-api (pid 7763) entered Lock/relation wait',
        'stream-normalizer ingestion batches stalled for 142s+',
        'scada-dispatch-api freshness SLA breached 460s stale',
      ],
      recommendedActions: [
        { priority: 'P0', action: 'Cancel pid 7741 (pg_cancel_backend) after DBA sign-off to release meter_readings_ts', note: 'Advisory only — agent is strictly read-only.' },
        { priority: 'P1', action: 'Restrict chunk compression to closed historical partitions with lock_timeout=1500ms', note: 'Prevents exclusive lock contention on hot ingestion chunks.' },
      ],
    });
  }

  return candidates;
}
