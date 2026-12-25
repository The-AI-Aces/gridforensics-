import { RcaOrchestrator } from './agent/orchestrator.js';
import { SimulatorReadOnlyConnector } from './connectors/simulatorConnector.js';
import { AuditLogger } from './guardrails/auditLogger.js';
import { LiveDataPlatform } from './platform/livePlatform.js';

function printDivider(title: string) {
  console.log(`\n${'='.repeat(72)}\n${title}\n${'='.repeat(72)}`);
}

async function main() {
  const args = process.argv.slice(2);
  const scenarioArg = args.find((a) => a.startsWith('--scenario='))?.split('=')[1];
  const runAll = args.includes('--all');

  const platform = new LiveDataPlatform();
  const auditLogger = new AuditLogger();
  const connector = new SimulatorReadOnlyConnector(platform);
  const orchestrator = new RcaOrchestrator(connector, auditLogger);

  const scenarioIds = runAll
    ? platform.listScenarios().map((s) => s.id)
    : [scenarioArg || 'ntp_clock_skew'];

  try {
    for (const id of scenarioIds) {
      const scenario = platform.injectScenario(id);
      printDivider(`SCENARIO: ${scenario.name} (${scenario.id})`);

      const signals = await orchestrator.observeAndDetect();
      console.log(`Detected ${signals.length} abnormal signals. Top signal:`);
      console.log(`  -> [${signals[0].severity.toUpperCase()}] ${signals[0].summary}`);

      const report = await orchestrator.investigate({ signal: signals[0] });

      console.log(`\n[WHAT WENT WRONG]\n  ${report.whatWentWrong}`);
      console.log(
        `\n[WHERE]\n  Root Cause Service: ${report.where.rootCauseService}\n  Downstream Blast Radius (${report.where.affectedDownstream.length}): ${report.where.affectedDownstream.join(', ')}`,
      );
      console.log(`\n[WHY]\n  ${report.why}`);
      console.log(`\n[CONFIDENCE]\n  ${report.confidence.overall}% (${report.confidence.level}) — ${report.confidence.explanation}`);
      console.log(`\n[SUPPORTING EVIDENCE (${report.supportingEvidence.length})]`);
      for (const ev of report.supportingEvidence) {
        console.log(`  • [${ev.sourceSystem} via ${ev.toolUsed}] ${ev.title}: ${ev.detail}`);
      }
      if (report.skepticReview) {
        console.log(`\n[ADVERSARIAL SKEPTIC REVIEW: ${report.skepticReview.verdict}]`);
        console.log(`  ${report.skepticReview.summary}`);
        for (const ck of report.skepticReview.checks) {
          console.log(`  • [${ck.outcome}] ${ck.question} -> ${ck.finding}`);
        }
      }
      if (report.approvalPackage) {
        const pkg = report.approvalPackage;
        console.log(`\n[LEVEL 2 REMEDIATION & APPROVAL PACKAGE: ${pkg.packageId}]`);
        console.log(`  Title: ${pkg.title}`);
        console.log(`  Gate Status: ${pkg.approvalGate.gateStatus} | Changes Applied: ${pkg.approvalGate.changesApplied}`);
        console.log(`  Risks: ${pkg.risks.length} | Validation Checks: ${pkg.validationApproach.checks.length} | Rollback RTO: ${pkg.rollbackConsiderations.recoveryTimeObjective}`);
        console.log(`  Impact: ${pkg.impact.operationalImpactSummary}`);
      }
      console.log(
        `\n[READ-ONLY COMPLIANCE]\n  Tool calls: ${report.readOnlyCompliance.totalToolCalls} | Blocked mutations: ${report.readOnlyCompliance.blockedMutationAttempts} | All Read-Only: ${report.readOnlyCompliance.allSystemsReadOnly} | Audit Chain Valid: ${report.readOnlyCompliance.chainIntegrityValid ?? true}`,
      );
    }
  } finally {
    platform.warehouseDb.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
