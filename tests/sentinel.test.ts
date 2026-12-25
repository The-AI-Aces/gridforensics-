import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RcaOrchestrator } from '../src/agent/orchestrator.js';
import { SimulatorReadOnlyConnector } from '../src/connectors/simulatorConnector.js';
import { AuditLogger } from '../src/guardrails/auditLogger.js';
import {
  ReadOnlyViolationError,
  assertReadOnlyHttpMethod,
  assertReadOnlySql,
} from '../src/guardrails/readOnlyGuard.js';
import { LiveDataPlatform } from '../src/platform/livePlatform.js';

function createTempPlatform() {
  const dir = mkdtempSync(join(tmpdir(), 'gridforensics-test-'));
  const platform = new LiveDataPlatform(dir);
  return {
    platform,
    cleanup: () => {
      platform.warehouseDb.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('SQL read-only guard allows SELECT, WITH, EXPLAIN, and safe PRAGMA', () => {
  assert.doesNotThrow(() => assertReadOnlySql('SELECT * FROM meter_readings_ts LIMIT 5;'));
  assert.doesNotThrow(() => assertReadOnlySql('WITH x AS (SELECT 1) SELECT * FROM x'));
  assert.doesNotThrow(() => assertReadOnlySql('EXPLAIN SELECT count(*) FROM ingest_pipeline_runs'));
  assert.doesNotThrow(() => assertReadOnlySql('PRAGMA table_info(meter_readings_ts)'));
});

test('SQL read-only guard blocks mutations, DDL, stacked statements, and unsafe PRAGMAs', () => {
  const dangerous = [
    'DELETE FROM meter_readings_ts;',
    'UPDATE meter_readings_ts SET voltage_kv = 0;',
    'INSERT INTO edge_gateway_configs VALUES ("a","b","c",0,"kWh",1,"2026-01-01");',
    'DROP TABLE meter_readings_ts;',
    'ALTER TABLE meter_readings_ts ADD COLUMN evil TEXT;',
    'SELECT * FROM meter_readings_ts; DROP TABLE meter_readings_ts;',
    'PRAGMA writable_schema = ON;',
    'ATTACH DATABASE "/tmp/x.db" AS evil;',
  ];

  for (const sql of dangerous) {
    assert.throws(
      () => assertReadOnlySql(sql),
      (err) => err instanceof ReadOnlyViolationError,
      `Expected ReadOnlyViolationError for: ${sql}`,
    );
  }
});

test('HTTP read-only guard allows GET/HEAD and blocks mutating verbs', () => {
  assert.doesNotThrow(() => assertReadOnlyHttpMethod('GET', 'prometheus', 'http://localhost:9090/api/v1/query'));
  assert.doesNotThrow(() => assertReadOnlyHttpMethod('HEAD', 'prometheus', 'http://localhost:9090/'));
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.throws(
      () => assertReadOnlyHttpMethod(method, 'prometheus', 'http://localhost:9090/api/v1/admin/tsdb/delete_series'),
      ReadOnlyViolationError,
    );
  }
});

test('ReadOnlyToolSuite blocks mutating SQL and records SHA-256 BLOCKED_MUTATION audit entry', async () => {
  const { platform, cleanup } = createTempPlatform();
  try {
    const audit = new AuditLogger();
    const orchestrator = new RcaOrchestrator(new SimulatorReadOnlyConnector(platform), audit);
    const res = await orchestrator.getTools().execute('test_inv_guard', 'query_warehouse_readonly', {
      sql: 'DELETE FROM meter_readings_ts;',
    });

    assert.equal(res.ok, false);
    assert.equal(res.blockedViolation, true);

    const entries = audit.list('test_inv_guard');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].status, 'BLOCKED_MUTATION');
    assert.equal(entries[0].accessMode, 'READ_ONLY');
    assert.ok(entries[0].entryHash && entries[0].entryHash.length === 64);

    const integrity = audit.verifyChainIntegrity();
    assert.equal(integrity.valid, true);
    assert.equal(integrity.checkedCount, 1);
  } finally {
    cleanup();
  }
});

test('Zero-variance detector catches silent PMU sensor freeze inside normal voltage bounds', async () => {
  const { platform, cleanup } = createTempPlatform();
  try {
    const audit = new AuditLogger();
    const orchestrator = new RcaOrchestrator(new SimulatorReadOnlyConnector(platform), audit);
    platform.injectScenario('stuck_sensor_freeze');

    const signals = await orchestrator.observeAndDetect();
    const freezeSignal = signals.find((s) => s.detectorType === 'zero_variance_freeze');
    assert.ok(freezeSignal, 'Expected zero_variance_freeze signal to be detected');
    assert.equal(freezeSignal.service, 'substation-north-pmu');
  } finally {
    cleanup();
  }
});

test('End-to-end RCA diagnoses all 5 Smart-Grid scenarios with Bayesian Hypothesis Tree & Counterfactual Replay', async () => {
  const { platform, cleanup } = createTempPlatform();
  try {
    const expectedRoots: Record<string, string> = {
      ntp_clock_skew: 'edge-gateway-gw04',
      stuck_sensor_freeze: 'substation-north-pmu',
      firmware_endian_bug: 'edge-gateway-gw04',
      mqtt_qos_storm: 'mqtt-telemetry-broker',
      tsdb_retention_lock: 'timescale-grid-db',
    };

    for (const [scenarioId, expectedRoot] of Object.entries(expectedRoots)) {
      const audit = new AuditLogger();
      const orchestrator = new RcaOrchestrator(new SimulatorReadOnlyConnector(platform), audit);
      platform.injectScenario(scenarioId);

      const signals = await orchestrator.observeAndDetect();
      assert.ok(signals.length > 0, `Expected signals for scenario ${scenarioId}`);

      const report = await orchestrator.investigate({
        signal: signals[0],
        preferredMode: 'deterministic',
      });

      assert.equal(report.where.rootCauseService, expectedRoot, `Wrong root cause for ${scenarioId}`);
      assert.ok(report.confidence.overall >= 75, `Expected high confidence for ${scenarioId}`);
      assert.ok(report.supportingEvidence.length >= 3, `Expected >=3 evidence items for ${scenarioId}`);
      assert.equal(report.hypothesisTree.length, 5, 'Expected 5 Bayesian hypothesis branches');
      assert.equal(report.hypothesisTree[0].status, 'CONFIRMED');
      assert.equal(report.hypothesisTree.filter((h) => h.status === 'PRUNED').length, 4);
      assert.ok(report.skepticReview.checks.length >= 3);
      assert.ok(report.skepticReview.replaySimulation.projectedRecoveryPct > 95);
      assert.ok(report.causalTimeline.length >= 2);
      assert.ok(report.approvalPackage, `Expected Level 2 approvalPackage for ${scenarioId}`);
      assert.ok(report.approvalPackage.risks.length >= 1, 'Expected risks in approvalPackage');
      assert.ok(report.approvalPackage.impact.projectedRecoveryPct > 95, 'Expected impact projection');
      assert.ok(report.approvalPackage.validationApproach.checks.length >= 2, 'Expected pre/post validation checks');
      assert.ok(report.approvalPackage.rollbackConsiderations.rollbackSteps.length >= 1, 'Expected rollback steps');
      assert.equal(report.approvalPackage.approvalGate.gateStatus, 'STOPPED_AT_HUMAN_APPROVAL_GATE');
      assert.equal(report.approvalPackage.approvalGate.agentExecutionPermitted, false);
      assert.equal(report.approvalPackage.approvalGate.changesApplied, 0);
      assert.equal(report.approvalPackage.approvalGate.humanDecision, 'PENDING');
      assert.equal(report.readOnlyCompliance.allSystemsReadOnly, true);
      assert.equal(report.readOnlyCompliance.chainIntegrityValid, true);
      assert.equal(report.readOnlyCompliance.blockedMutationAttempts, 0);
    }
  } finally {
    cleanup();
  }
});

test('Level 2 Approval Gate records human sign-off with zero changes applied and blocks auto-apply probes', async () => {
  const { platform, cleanup } = createTempPlatform();
  try {
    const audit = new AuditLogger();
    const orchestrator = new RcaOrchestrator(new SimulatorReadOnlyConnector(platform), audit);
    platform.injectScenario('ntp_clock_skew');

    const report = await orchestrator.investigate({ preferredMode: 'deterministic' });
    const pkgId = report.approvalPackage.packageId;

    const updated = orchestrator.submitApprovalDecision(
      pkgId,
      'APPROVED_FOR_MANUAL_EXECUTION',
      'Lead SRE',
      'CHG-2026-9912',
    );
    assert.equal(updated.approvalGate.humanDecision, 'APPROVED_FOR_MANUAL_EXECUTION');
    assert.equal(updated.approvalGate.reviewedBy, 'Lead SRE');
    assert.equal(updated.approvalGate.changesApplied, 0);
    assert.equal(updated.approvalGate.agentExecutionPermitted, false);

    const probe = await orchestrator.probeBlockedAutoApply(pkgId);
    assert.equal(probe.ok, false);
    assert.equal(probe.blockedViolation, true);
    assert.equal(report.readOnlyCompliance.blockedMutationAttempts, 1);
    assert.equal(report.readOnlyCompliance.chainIntegrityValid, true);
  } finally {
    cleanup();
  }
});
