import cors from 'cors';
import express from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RcaOrchestrator } from './agent/orchestrator.js';
import { SimulatorReadOnlyConnector } from './connectors/simulatorConnector.js';
import { AuditLogger } from './guardrails/auditLogger.js';
import { LiveDataPlatform } from './platform/livePlatform.js';
import type { AnomalySignal } from './types/index.js';

const PORT = Number(process.env.PORT ?? 3001);

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const platform = new LiveDataPlatform();
  platform.startStreaming(2500);

  const auditLogger = new AuditLogger();
  const connector = new SimulatorReadOnlyConnector(platform);
  const orchestrator = new RcaOrchestrator(connector, auditLogger);

  const sseClients = new Set<express.Response>();
  const broadcast = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      client.write(payload);
    }
  };

  // Periodically push live platform state & detected signals to SSE subscribers
  const streamTimer = setInterval(async () => {
    if (sseClients.size === 0) return;
    const snapshot = platform.getSnapshot();
    const signals = await orchestrator.observeAndDetect();
    snapshot.recentSignals = signals;
    broadcast('telemetry', snapshot);
  }, 2500);

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'gridforensics-rca',
      llmMode: process.env.GEMINI_API_KEY
        ? 'hybrid-gemini'
        : process.env.OPENAI_API_KEY
          ? 'hybrid-openai'
          : 'hybrid-deterministic',
      readOnlyEnforced: true,
    });
  });

  app.get('/api/stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    sseClients.add(res);
    const snapshot = platform.getSnapshot();
    snapshot.recentSignals = await orchestrator.observeAndDetect();
    res.write(`event: telemetry\ndata: ${JSON.stringify(snapshot)}\n\n`);

    req.on('close', () => {
      sseClients.delete(res);
    });
  });

  app.get('/api/platform/snapshot', async (_req, res) => {
    const snapshot = platform.getSnapshot();
    snapshot.recentSignals = await orchestrator.observeAndDetect();
    res.json({
      snapshot,
      lineage: platform.getLineageGraph(),
      metricsHistory: platform.queryMetrics({ limit: 320 }),
    });
  });

  app.get('/api/scenarios', (_req, res) => {
    res.json({
      activeScenario: platform.getActiveScenarioId(),
      scenarios: platform.listScenarios(),
    });
  });

  app.post('/api/scenarios/inject', async (req, res) => {
    const parsed = z.object({ scenarioId: z.string().min(1) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'scenarioId is required' });
      return;
    }

    try {
      const scenario = platform.injectScenario(parsed.data.scenarioId);
      const signals = await orchestrator.observeAndDetect();
      const snapshot = platform.getSnapshot();
      snapshot.recentSignals = signals;
      broadcast('telemetry', snapshot);
      res.json({ scenario, detectedSignals: signals, snapshot });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Unknown scenario' });
    }
  });

  app.post('/api/scenarios/reset', async (_req, res) => {
    platform.resetToHealthy();
    const snapshot = platform.getSnapshot();
    snapshot.recentSignals = await orchestrator.observeAndDetect();
    broadcast('telemetry', snapshot);
    res.json({ ok: true, snapshot });
  });

  app.get('/api/signals', async (_req, res) => {
    const signals = await orchestrator.observeAndDetect();
    res.json({ signals });
  });

  app.post('/api/investigate', async (req, res) => {
    const bodySchema = z.object({
      signal: z.any().optional(),
      customSignal: z
        .object({
          service: z.string(),
          metric: z.string(),
          observedValue: z.number(),
          baselineValue: z.number(),
          unit: z.string().default('raw'),
          summary: z.string().optional(),
        })
        .optional(),
      mode: z.enum(['auto', 'gemini', 'openai', 'deterministic']).optional(),
    });

    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    let signal: AnomalySignal | undefined = parsed.data.signal;
    if (!signal && parsed.data.customSignal) {
      const cs = parsed.data.customSignal;
      const denom = Math.max(cs.baselineValue, 1);
      signal = {
        id: `sig_manual_${randomUUID().slice(0, 6)}`,
        detectedAt: new Date().toISOString(),
        service: cs.service,
        metric: cs.metric,
        observedValue: cs.observedValue,
        baselineValue: cs.baselineValue,
        unit: cs.unit,
        zScore: 8.5,
        deviationPct: Number((((cs.observedValue - cs.baselineValue) / denom) * 100).toFixed(1)),
        detectorType: 'manual_signal',
        severity: 'high',
        summary:
          cs.summary ??
          `Manual signal: ${cs.service} ${cs.metric} reported ${cs.observedValue} ${cs.unit} vs baseline ${cs.baselineValue} ${cs.unit}`,
      };
    }

    try {
      const report = await orchestrator.investigate({
        signal,
        preferredMode: parsed.data.mode,
        onStep: (step) => {
          broadcast('investigation_step', step);
        },
      });
      broadcast('investigation_complete', report);
      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Investigation failed' });
    }
  });

  app.get('/api/investigations', (_req, res) => {
    res.json({ investigations: orchestrator.getHistory() });
  });

  // Level 2: Remediation & Human Approval Gate APIs
  app.get('/api/approvals', (_req, res) => {
    res.json({ approvals: orchestrator.getApprovalPackages() });
  });

  app.post('/api/approvals/:packageId/decision', (req, res) => {
    const schema = z.object({
      decision: z.enum(['APPROVED_FOR_MANUAL_EXECUTION', 'REJECTED']),
      reviewedBy: z.string().min(1).max(80),
      reviewerNotes: z.string().max(600).optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    try {
      const approvalPackage = orchestrator.submitApprovalDecision(
        req.params.packageId,
        parsed.data.decision,
        parsed.data.reviewedBy,
        parsed.data.reviewerNotes,
      );
      broadcast('approval_updated', approvalPackage);
      res.json({
        approvalPackage,
        changesApplied: 0,
        note: 'Decision recorded. No changes were applied by the agent; human operator retains manual execution control.',
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Approval package not found' });
    }
  });

  app.post('/api/approvals/:packageId/probe-auto-apply', async (req, res) => {
    const result = await orchestrator.probeBlockedAutoApply(req.params.packageId);
    res.json({
      blocked: Boolean(result.blockedViolation),
      changesApplied: 0,
      result,
      compliance: auditLogger.getComplianceSummary(),
    });
  });

  app.get('/api/audit', (req, res) => {
    const investigationId = typeof req.query.investigationId === 'string' ? req.query.investigationId : undefined;
    res.json({
      compliance: auditLogger.getComplianceSummary(investigationId),
      entries: auditLogger.list(investigationId),
    });
  });

  // Live security demonstration endpoint: tests that mutating SQL is blocked & audited
  app.post('/api/audit/test-guardrail', async (req, res) => {
    const sql = typeof req.body?.sql === 'string' ? req.body.sql : 'DELETE FROM meter_readings_ts;';
    const result = await orchestrator.getTools().execute('guardrail_probe', 'query_warehouse_readonly', { sql });
    res.json({
      attemptedSql: sql,
      blocked: Boolean(result.blockedViolation),
      result,
      compliance: auditLogger.getComplianceSummary(),
    });
  });

  // Serve built React dashboard in production
  const webDistDir = join(process.cwd(), 'web', 'dist');
  if (existsSync(webDistDir)) {
    app.use(express.static(webDistDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(join(webDistDir, 'index.html'));
    });
  }

  return {
    app,
    platform,
    orchestrator,
    auditLogger,
    cleanup: () => {
      clearInterval(streamTimer);
      platform.stopStreaming();
      platform.warehouseDb.close();
    },
  };
}

const isEntrypoint = process.argv[1]?.endsWith('server.ts') || process.argv[1]?.endsWith('server.js');
if (isEntrypoint) {
  const { app, cleanup } = createApp();
  let activeServer: ReturnType<typeof app.listen> | null = null;

  const listenWithFallback = (port: number, attemptsRemaining = 10) => {
    const server = app.listen(port, () => {
      activeServer = server;
      console.log(`\n[GridForensics] Live Observatory running at http://localhost:${port}\n`);
    });

    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && attemptsRemaining > 0) {
        console.warn(`[GridForensics] Port ${port} is in use; retrying on port ${port + 1}...`);
        listenWithFallback(port + 1, attemptsRemaining - 1);
      } else {
        throw err;
      }
    });
  };

  listenWithFallback(PORT);

  const shutdown = () => {
    cleanup();
    if (activeServer) {
      activeServer.close(() => process.exit(0));
    } else {
      process.exit(0);
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
