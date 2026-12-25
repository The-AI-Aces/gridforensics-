export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type HealthStatus = 'healthy' | 'degraded' | 'failing';

export interface MetricPoint {
  timestamp: string;
  service: string;
  metric: string;
  value: number;
  unit: string;
  baseline: number;
}

export interface LogEntry {
  id: string;
  timestamp: string;
  service: string;
  level: 'INFO' | 'WARN' | 'ERROR' | 'FATAL';
  message: string;
  traceId?: string;
  metadata?: Record<string, unknown>;
}

export interface ChangeEvent {
  id: string;
  timestamp: string;
  service: string;
  type: 'ota_firmware' | 'ntp_sync_event' | 'config_update' | 'db_maintenance';
  author: string;
  summary: string;
  diff?: Record<string, unknown>;
}

export interface QuarantinedFrame {
  id: string;
  timestamp: string;
  topic: string;
  service: string;
  rejectionReason: string;
  payload: Record<string, unknown>;
}

export interface LineageNode {
  id: string;
  name: string;
  kind: 'sensor' | 'mesh' | 'gateway' | 'broker' | 'stream' | 'tsdb' | 'ml' | 'scada';
  tier: number;
  status: HealthStatus;
  owner: string;
}

export interface LineageEdge {
  from: string;
  to: string;
  relationship: string;
}

export interface LineageGraph {
  nodes: LineageNode[];
  edges: LineageEdge[];
}

export interface AnomalySignal {
  id: string;
  detectedAt: string;
  service: string;
  metric: string;
  observedValue: number;
  baselineValue: number;
  unit: string;
  zScore: number;
  deviationPct: number;
  detectorType: 'z_score' | 'zero_variance_freeze' | 'clock_skew_breach' | 'silent_drop' | 'sla_breach' | 'manual_signal';
  severity: Severity;
  summary: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  investigationId: string;
  toolName: string;
  targetSystem: string;
  accessMode: 'READ_ONLY';
  actionDescription: string;
  queryOrParams: Record<string, unknown>;
  status: 'ALLOWED' | 'BLOCKED_MUTATION';
  durationMs: number;
  resultSummary: string;
  prevHash: string;
  entryHash: string;
}

export interface InvestigationStep {
  stepNumber: number;
  phase: 'OBSERVE' | 'DETECT' | 'INVESTIGATE' | 'VERIFY' | 'DIAGNOSE' | 'RECOMMEND' | 'APPROVAL_GATE';
  timestamp: string;
  thought: string;
  toolCall?: {
    toolName: string;
    targetSystem: string;
    params: Record<string, unknown>;
    accessMode: 'READ_ONLY';
  };
  observation?: string;
  durationMs?: number;
}

export interface EvidenceItem {
  id: string;
  sourceSystem: string;
  toolUsed: string;
  timestamp: string;
  title: string;
  detail: string;
  relevanceScore: number;
  rawSnippet: unknown;
}

export interface HypothesisBranch {
  id: string;
  title: string;
  targetService: string;
  category: string;
  priorPct: number;
  posteriorPct: number;
  likelihoodRatio: number;
  status: 'CONFIRMED' | 'PRUNED' | 'INCONCLUSIVE';
  probeTool: string;
  probeSummary: string;
  rationale: string;
}

export interface ConfidenceBreakdown {
  overall: number;
  level: 'LOW' | 'MEDIUM' | 'HIGH' | 'VERY_HIGH';
  factors: {
    evidenceCorroboration: number;
    temporalAlignment: number;
    lineageConsistency: number;
    bayesianSeparation: number;
  };
  explanation: string;
}

export interface CounterfactualCheck {
  id: string;
  question: string;
  toolUsed: string;
  outcome: 'PASSED' | 'WARNING';
  finding: string;
}

export interface CounterfactualReplayResult {
  baselineCompletenessPct: number;
  projectedRecoveryPct: number;
  affectedMegawattsAtRisk: number;
  quarantinedFramesCount: number;
  affectedMetersCount: number;
  simulationNote: string;
}

export interface SkepticReview {
  verdict: 'CONFIRMED' | 'CAUTION';
  summary: string;
  checks: CounterfactualCheck[];
  replaySimulation: CounterfactualReplayResult;
}

export interface CausalTimelineEvent {
  timestamp: string;
  relativeLabel: string;
  service: string;
  stage: 'TRIGGER' | 'PROPAGATION' | 'SYMPTOM';
  detail: string;
}

export interface RemediationRisk {
  id: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  risk: string;
  mitigation: string;
}

export interface RemediationImpact {
  targetService: string;
  blastRadiusServices: string[];
  projectedRecoveryPct: number;
  affectedMetersCount: number;
  affectedMegawattsAtRisk: number;
  estimatedExecutionWindow: string;
  operationalImpactSummary: string;
}

export interface ValidationCheck {
  phase: 'PRE_CHECK' | 'POST_CHECK';
  description: string;
  readOnlyProbe: string;
  expectedPassCondition: string;
}

export interface RemediationValidation {
  approachSummary: string;
  checks: ValidationCheck[];
  soakWindowMinutes: number;
  successCriteria: string[];
}

export interface RollbackPlan {
  triggerConditions: string[];
  rollbackSteps: string[];
  recoveryTimeObjective: string;
  statePreservationGuarantee: string;
}

export interface ApprovalGateState {
  gateStatus: 'STOPPED_AT_HUMAN_APPROVAL_GATE';
  agentExecutionPermitted: false;
  changesApplied: 0;
  requiredApproverRoles: string[];
  humanDecision: 'PENDING' | 'APPROVED_FOR_MANUAL_EXECUTION' | 'REJECTED';
  reviewedBy?: string;
  reviewedAt?: string;
  reviewerNotes?: string;
}

export interface ApprovalPackage {
  packageId: string;
  investigationId: string;
  createdAt: string;
  title: string;
  targetService: string;
  changeType: string;
  remediationSummary: string;
  proposedDryRunSteps: Array<{
    order: number;
    label: string;
    commandOrAction: string;
    executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES';
  }>;
  risks: RemediationRisk[];
  impact: RemediationImpact;
  validationApproach: RemediationValidation;
  rollbackConsiderations: RollbackPlan;
  approvalGate: ApprovalGateState;
  packageDigestSha256: string;
}

export interface DiagnosisReport {
  investigationId: string;
  completedAt: string;
  engineMode: 'gemini' | 'openai' | 'deterministic';
  signal: AnomalySignal;
  whatWentWrong: string;
  where: {
    rootCauseService: string;
    affectedDownstream: string[];
    blastRadiusCount: number;
  };
  why: string;
  causalChain: string[];
  causalTimeline: CausalTimelineEvent[];
  confidence: ConfidenceBreakdown;
  supportingEvidence: EvidenceItem[];
  hypothesisTree: HypothesisBranch[];
  skepticReview: SkepticReview;
  recommendedActions: {
    priority: 'P0' | 'P1' | 'P2';
    action: string;
    note: string;
  }[];
  approvalPackage: ApprovalPackage;
  readOnlyCompliance: {
    totalToolCalls: number;
    blockedMutationAttempts: number;
    allSystemsReadOnly: boolean;
    chainIntegrityValid: boolean;
    auditHeadHash: string;
  };
  steps: InvestigationStep[];
}

export type DraftDiagnosisReport = Omit<DiagnosisReport, 'approvalPackage'>;

export interface ScenarioDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  expectedRootService: string;
  initialSymptomService: string;
}

export interface PlatformSnapshot {
  tick: number;
  timestamp: string;
  activeScenario: string | null;
  services: LineageNode[];
  latestMetrics: Record<string, Record<string, number>>;
  recentSignals: AnomalySignal[];
  recentLogs: LogEntry[];
  recentChanges: ChangeEvent[];
}
