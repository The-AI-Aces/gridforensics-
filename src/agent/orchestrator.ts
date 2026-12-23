import { randomUUID } from 'node:crypto';
import type { AnomalySignal, DiagnosisReport, InvestigationStep } from '../types/index.js';
import type { AuditLogger } from '../guardrails/auditLogger.js';
import type { ReadOnlyConnector } from '../connectors/types.js';
import { SignalDetector } from './detector.js';
import { ReadOnlyToolSuite } from './tools.js';
import { runDeterministicInvestigation } from './deterministicReasoner.js';
import { runGeminiInvestigation, runOpenAiInvestigation } from './llmClient.js';
import { runSkepticVerification } from './skepticVerifier.js';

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

    let report: DiagnosisReport | null = null;

    // Phase 2 & 3: Hybrid AI / Deterministic Read-Only Investigation
    if ((mode === 'gemini' || mode === 'auto') && geminiKey) {
      try {
        report = await runGeminiInvestigation(
          investigationId,
          targetSignal,
          this.tools,
          this.auditLogger,
          geminiKey,
          process.env.GEMINI_MODEL || 'gemini-2.5-flash',
          options.onStep,
        );
      } catch (err) {
        console.warn('[SentinelRCA] Gemini API unavailable/failed, falling back to deterministic engine:', err);
      }
    }

    if (!report && (mode === 'openai' || mode === 'auto') && openAiKey) {
      try {
        report = await runOpenAiInvestigation(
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
        console.warn('[SentinelRCA] OpenAI API unavailable/failed, falling back to deterministic engine:', err);
      }
    }

    if (!report) {
      report = await runDeterministicInvestigation(
        investigationId,
        targetSignal,
        this.tools,
        this.auditLogger,
        options.onStep,
      );
    }

    // Phase 2.5: Adversarial Skeptic & Counterfactual Verification Pass (strictly read-only)
    report = await runSkepticVerification(report, this.tools, this.auditLogger, options.onStep);

    this.history.unshift(report);
    if (this.history.length > 25) {
      this.history.length = 25;
    }

    return report;
  }
}
