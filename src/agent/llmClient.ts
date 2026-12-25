import type { AnomalySignal, DraftDiagnosisReport, InvestigationStep } from '../types/index.js';
import type { AuditLogger } from '../guardrails/auditLogger.js';
import { READ_ONLY_TOOL_DEFINITIONS, type ReadOnlyToolSuite } from './tools.js';

interface LlmDiagnosisPayload {
  whatWentWrong: string;
  rootCauseService: string;
  affectedDownstream: string[];
  why: string;
  causalChain: string[];
  confidenceScore: number;
  confidenceFactors: {
    evidenceCorroboration: number;
    temporalAlignment: number;
    lineageConsistency: number;
    bayesianSeparation: number;
  };
  confidenceExplanation: string;
  supportingEvidence: Array<{
    sourceSystem: string;
    toolUsed: string;
    title: string;
    detail: string;
    relevanceScore: number;
    rawSnippet?: unknown;
  }>;
  hypothesisTree: Array<{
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
  }>;
  recommendedActions: Array<{
    priority: 'P0' | 'P1' | 'P2';
    action: string;
    note: string;
  }>;
}

const SYSTEM_PROMPT = `You are GridForensics, an autonomous READ-ONLY Smart-Grid & IoT Edge Data Platform Root Cause Analysis agent.
Your mission:
1. Investigate the abnormal telemetry signal using ONLY the provided read-only tools.
2. Inspect grid topology, waveform variance, syslogs, OTA/NTP changes, quarantined frames, and run SELECT-only SQL against timescale-grid-db.
3. Never attempt any mutating SQL or write operation.
4. Return ONLY valid JSON matching:
{
  "whatWentWrong": "...",
  "rootCauseService": "...",
  "affectedDownstream": ["..."],
  "why": "...",
  "causalChain": ["step 1", "step 2", ...],
  "confidenceScore": 0-100,
  "confidenceFactors": {
    "evidenceCorroboration": 0-100,
    "temporalAlignment": 0-100,
    "lineageConsistency": 0-100,
    "bayesianSeparation": 0-100
  },
  "confidenceExplanation": "...",
  "supportingEvidence": [
    { "sourceSystem": "...", "toolUsed": "...", "title": "...", "detail": "...", "relevanceScore": 0.0-1.0, "rawSnippet": {} }
  ],
  "hypothesisTree": [
    { "title": "...", "targetService": "...", "category": "...", "priorPct": 20, "posteriorPct": 0-100, "likelihoodRatio": 1.0, "status": "CONFIRMED|PRUNED", "probeTool": "...", "probeSummary": "...", "rationale": "..." }
  ],
  "recommendedActions": [
    { "priority": "P0|P1|P2", "action": "...", "note": "Advisory only" }
  ]
}`;

function extractJsonObject(text: string): LlmDiagnosisPayload {
  const cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) {
    throw new Error('LLM did not return a JSON diagnosis object.');
  }
  return JSON.parse(cleaned.slice(start, end + 1)) as LlmDiagnosisPayload;
}

function toDiagnosisReport(
  investigationId: string,
  engineMode: 'gemini' | 'openai',
  signal: AnomalySignal,
  payload: LlmDiagnosisPayload,
  steps: InvestigationStep[],
  auditLogger: AuditLogger,
): DraftDiagnosisReport {
  const score = Math.max(0, Math.min(100, Math.round(payload.confidenceScore)));
  const level = score >= 90 ? 'VERY_HIGH' : score >= 75 ? 'HIGH' : score >= 55 ? 'MEDIUM' : 'LOW';
  const now = new Date().toISOString();

  return {
    investigationId,
    completedAt: now,
    engineMode,
    signal,
    whatWentWrong: payload.whatWentWrong,
    where: {
      rootCauseService: payload.rootCauseService,
      affectedDownstream: payload.affectedDownstream ?? [],
      blastRadiusCount: (payload.affectedDownstream?.length ?? 0) + 1,
    },
    why: payload.why,
    causalChain: payload.causalChain ?? [],
    causalTimeline: [
      {
        timestamp: signal.detectedAt,
        relativeLabel: 'T+0s (Alert)',
        service: signal.service,
        stage: 'SYMPTOM',
        detail: signal.summary,
      },
    ],
    confidence: {
      overall: score,
      level,
      factors: payload.confidenceFactors ?? {
        evidenceCorroboration: score,
        temporalAlignment: score,
        lineageConsistency: score,
        bayesianSeparation: score,
      },
      explanation: payload.confidenceExplanation ?? 'Synthesized by LLM tool-calling agent.',
    },
    supportingEvidence: (payload.supportingEvidence ?? []).map((ev, idx) => ({
      id: `ev_llm_${idx + 1}`,
      sourceSystem: ev.sourceSystem,
      toolUsed: ev.toolUsed,
      timestamp: now,
      title: ev.title,
      detail: ev.detail,
      relevanceScore: ev.relevanceScore ?? 0.9,
      rawSnippet: ev.rawSnippet ?? {},
    })),
    hypothesisTree: (payload.hypothesisTree ?? []).map((h, idx) => ({
      id: `branch_llm_${idx + 1}`,
      ...h,
    })),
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
    recommendedActions: payload.recommendedActions ?? [],
    readOnlyCompliance: auditLogger.getComplianceSummary(investigationId),
    steps,
  };
}

export async function runGeminiInvestigation(
  investigationId: string,
  signal: AnomalySignal,
  tools: ReadOnlyToolSuite,
  auditLogger: AuditLogger,
  apiKey: string,
  model = 'gemini-2.5-flash',
  onStep?: (step: InvestigationStep) => void,
): Promise<DraftDiagnosisReport> {
  const steps: InvestigationStep[] = [];
  let stepCounter = 0;

  const pushStep = (step: Omit<InvestigationStep, 'stepNumber' | 'timestamp'>) => {
    stepCounter += 1;
    const full: InvestigationStep = { stepNumber: stepCounter, timestamp: new Date().toISOString(), ...step };
    steps.push(full);
    onStep?.(full);
  };

  pushStep({
    phase: 'OBSERVE',
    thought: `Gemini agent received abnormal signal: ${signal.summary}`,
    observation: signal.summary,
  });

  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [
    {
      role: 'user',
      parts: [{ text: `Investigate this abnormal Smart-Grid telemetry signal:\n${JSON.stringify(signal, null, 2)}` }],
    },
  ];

  const functionDeclarations = READ_ONLY_TOOL_DEFINITIONS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parametersSchema,
  }));

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  for (let turn = 0; turn < 8; turn++) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        tools: [{ functionDeclarations }],
        generationConfig: { temperature: 0.1 },
      }),
    });

    if (!res.ok) throw new Error(`Gemini API HTTP ${res.status}: ${await res.text()}`);

    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<Record<string, unknown>> } }>;
    };
    const parts = json.candidates?.[0]?.content?.parts ?? [];
    contents.push({ role: 'model', parts });

    const fnCalls = parts.filter((p) => p.functionCall);
    if (fnCalls.length === 0) {
      const textPart = parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join('\n');
      const parsed = extractJsonObject(textPart);
      pushStep({
        phase: 'DIAGNOSE',
        thought: `Root cause isolated at ${parsed.rootCauseService} (${parsed.confidenceScore}% confidence).`,
        observation: parsed.whatWentWrong,
      });
      return toDiagnosisReport(investigationId, 'gemini', signal, parsed, steps, auditLogger);
    }

    const fnResponseParts: Array<Record<string, unknown>> = [];
    for (const part of fnCalls) {
      const call = part.functionCall as { name: string; args?: Record<string, unknown> };
      const toolResult = await tools.execute(investigationId, call.name, call.args ?? {});
      pushStep({
        phase: 'INVESTIGATE',
        thought: `Invoking read-only tool ${call.name} against ${toolResult.targetSystem}.`,
        toolCall: { toolName: call.name, targetSystem: toolResult.targetSystem, params: call.args ?? {}, accessMode: 'READ_ONLY' },
        observation: toolResult.summary,
        durationMs: toolResult.durationMs,
      });

      fnResponseParts.push({
        functionResponse: {
          name: call.name,
          response: { result: toolResult.data, ok: toolResult.ok, summary: toolResult.summary },
        },
      });
    }
    contents.push({ role: 'user', parts: fnResponseParts });
  }

  throw new Error('Gemini agent exceeded maximum tool-calling iterations.');
}

export async function runOpenAiInvestigation(
  investigationId: string,
  signal: AnomalySignal,
  tools: ReadOnlyToolSuite,
  auditLogger: AuditLogger,
  apiKey: string,
  baseUrl = 'https://api.openai.com/v1',
  model = 'gpt-4o-mini',
  onStep?: (step: InvestigationStep) => void,
): Promise<DraftDiagnosisReport> {
  const steps: InvestigationStep[] = [];
  let stepCounter = 0;

  const pushStep = (step: Omit<InvestigationStep, 'stepNumber' | 'timestamp'>) => {
    stepCounter += 1;
    const full: InvestigationStep = { stepNumber: stepCounter, timestamp: new Date().toISOString(), ...step };
    steps.push(full);
    onStep?.(full);
  };

  pushStep({
    phase: 'OBSERVE',
    thought: `OpenAI agent received abnormal signal: ${signal.summary}`,
    observation: signal.summary,
  });

  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `Investigate this abnormal Smart-Grid telemetry signal:\n${JSON.stringify(signal, null, 2)}` },
  ];

  const openAiTools = READ_ONLY_TOOL_DEFINITIONS.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parametersSchema },
  }));

  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;

  for (let turn = 0; turn < 8; turn++) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, temperature: 0.1, messages, tools: openAiTools }),
    });

    if (!res.ok) throw new Error(`OpenAI API HTTP ${res.status}: ${await res.text()}`);

    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          role: string;
          content?: string | null;
          tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        };
      }>;
    };

    const msg = json.choices?.[0]?.message;
    if (!msg) throw new Error('Empty response from OpenAI API.');
    messages.push(msg as Record<string, unknown>);

    const toolCalls = msg.tool_calls ?? [];
    if (toolCalls.length === 0) {
      const parsed = extractJsonObject(msg.content ?? '');
      pushStep({
        phase: 'DIAGNOSE',
        thought: `Root cause isolated at ${parsed.rootCauseService} (${parsed.confidenceScore}% confidence).`,
        observation: parsed.whatWentWrong,
      });
      return toDiagnosisReport(investigationId, 'openai', signal, parsed, steps, auditLogger);
    }

    for (const tc of toolCalls) {
      const args = tc.function.arguments ? (JSON.parse(tc.function.arguments) as Record<string, unknown>) : {};
      const toolResult = await tools.execute(investigationId, tc.function.name, args);
      pushStep({
        phase: 'INVESTIGATE',
        thought: `Invoking read-only tool ${tc.function.name} against ${toolResult.targetSystem}.`,
        toolCall: { toolName: tc.function.name, targetSystem: toolResult.targetSystem, params: args, accessMode: 'READ_ONLY' },
        observation: toolResult.summary,
        durationMs: toolResult.durationMs,
      });

      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify({ ok: toolResult.ok, summary: toolResult.summary, data: toolResult.data }),
      });
    }
  }

  throw new Error('OpenAI agent exceeded maximum tool-calling iterations.');
}
