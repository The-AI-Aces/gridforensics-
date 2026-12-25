import { randomUUID } from 'node:crypto';
import type {
  AnomalySignal,
  ApprovalPackage,
  DiagnosisReport,
  DraftDiagnosisReport,
  InvestigationStep,
} from '../types/index.js';
import type { AuditLogger } from '../guardrails/auditLogger.js';
import type { ReadOnlyConnector } from '../connectors/types.js';
import { SignalDetector } from './detector.js';
import { ReadOnlyToolSuite, type ExecutedToolResult } from './tools.js';
import { runDeterministicInvestigation } from './deterministicReasoner.js';
import { runGeminiInvestigation, runOpenAiInvestigation } from './llmClient.js';
import { runSkepticVerification } from './skepticVerifier.js';
import { buildApprovalPackage } from './remediationPlanner.js';

export interface InvestigationOptions {
  signal?: AnomalySignal;
  preferredMode?: 'auto' | 'gemini' | 'openai' | 'deterministic';
  onStep?: (step: InvestigationStep) => void;
}

export class RcaOrchestrator {
  private readonly detector = new SignalDetector();
  private readonly connector: ReadOnlyConnector;
  private readonly auditLogger: AuditLogger;
  private readonly tools: ReadOnlyToolSuite;
  private readonly history: DiagnosisReport[] = [];

  constructor(connector: ReadOnlyConnector, auditLogger: AuditLogger) {
    this.connector = connector;
    this.auditLogger = auditLogger;
    this.tools = new ReadOnlyToolSuite(connector, auditLogger);
  }

  public async observeAndDetect(): Promise<AnomalySignal[]> {
    const metrics = await this.connector.queryMetrics({ limit: 400 });
    return this.detector.detectAnomalies(metrics);
  }

  public getTools(): ReadOnlyToolSuite {
    return this.tools;
  }

  public getHistory(): DiagnosisReport[] {
    return this.history;
  }

  public getApprovalPackages(): ApprovalPackage[] {
    return this.history.map((r) => r.approvalPackage);
  }

  public submitApprovalDecision(
    packageId: string,
    decision: 'APPROVED_FOR_MANUAL_EXECUTION' | 'REJECTED',
    reviewedBy: string,
    reviewerNotes?: string,
  ): ApprovalPackage {
    const report = this.history.find((r) => r.approvalPackage.packageId === packageId);
    if (!report) {
      throw new Error(`Approval package "${packageId}" not found.`);
    }

    // Policy invariant: even upon human approval, the agent NEVER executes changes;
    // changesApplied remains 0 and agentExecutionPermitted remains false.
    report.approvalPackage.approvalGate.humanDecision = decision;
    report.approvalPackage.approvalGate.reviewedBy = reviewedBy.trim() || 'Human Operator';
    report.approvalPackage.approvalGate.reviewedAt = new Date().toISOString();
    report.approvalPackage.approvalGate.reviewerNotes = reviewerNotes?.trim() || undefined;

    return report.approvalPackage;
  }

  public async probeBlockedAutoApply(packageId: string): Promise<ExecutedToolResult> {
    const report = this.history.find((r) => r.approvalPackage.packageId === packageId);
    const invId = report?.investigationId ?? 'approval_gate_probe';
    // Attempt an unauthorized mutation/execution tool — ReadOnlyToolSuite strictly blocks and SHA-256 audits it
    const res = await this.tools.execute(invId, 'execute_remediation_change', {
      packageId,
      targetService: report?.where.rootCauseService ?? 'unknown',
    });
    if (report) {
      report.readOnlyCompliance = this.auditLogger.getComplianceSummary(invId);
    }
    return res;
  }

  public async investigate(options: InvestigationOptions = {}): Promise<DiagnosisReport> {
    const investigationId = `inv_${randomUUID().slice(0, 8)}`;

    // Phase 1: Observe & Detect (unless caller injected an explicit signal)
    let targetSignal = options.signal;
    if (!targetSignal) {
      const detected = await this.observeAndDetect();
      if (detected.length === 0) {
        throw new Error('No abnormal signals detected in the live platform telemetry.');
      }
      targetSignal = detected[0];
    }

    const mode = options.preferredMode ?? (process.env.LLM_PROVIDER as InvestigationOptions['preferredMode']) ?? 'auto';
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    const openAiKey = process.env.OPENAI_API_KEY?.trim();

    let draft: DraftDiagnosisReport | null = null;

    // Phase 2 & 3: Hybrid AI / Deterministic Read-Only Investigation
    if ((mode === 'gemini' || mode === 'auto') && geminiKey) {
      try {
        draft = await runGeminiInvestigation(
          investigationId,
          targetSignal,
          this.tools,
          this.auditLogger,
          geminiKey,
          process.env.GEMINI_MODEL || 'gemini-2.5-flash',
          options.onStep,
        );
      } catch (err) {
        console.warn('[GridForensics] Gemini API unavailable/failed, falling back to deterministic engine:', err);
      }
    }

    if (!draft && (mode === 'openai' || mode === 'auto') && openAiKey) {
      try {
        draft = await runOpenAiInvestigation(
          investigationId,
          targetSignal,
          this.tools,
          this.auditLogger,
          openAiKey,
          process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
          process.env.OPENAI_MODEL || 'gpt-4o-mini',
          options.onStep,
        );
      } catch (err) {
        console.warn('[GridForensics] OpenAI API unavailable/failed, falling back to deterministic engine:', err);
      }
    }

    if (!draft) {
      draft = await runDeterministicInvestigation(
        investigationId,
        targetSignal,
        this.tools,
        this.auditLogger,
        options.onStep,
      );
    }

    // Phase 2.5: Adversarial Skeptic & Counterfactual Verification Pass (strictly read-only)
    draft = await runSkepticVerification(draft, this.tools, this.auditLogger, options.onStep);

    // Level 2 Phase 4: Remediation Recommendation & Approval Package (HARD STOP at Human Approval Gate)
    const finalReport = buildApprovalPackage(draft, options.onStep);

    this.history.unshift(finalReport);
    if (this.history.length > 25) {
      this.history.length = 25;
    }

    return finalReport;
  }
}
