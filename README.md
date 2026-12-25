# GridForensics — Autonomous Read-Only RCA & Human-Gated Remediation Platform

**GridForensics** is an end-to-end **Level 1 + Level 2** agentic reliability platform built for a live **Smart-Grid & IoT Edge Telemetry Data Platform**. It observes live waveforms, detects physical and data anomalies, investigates autonomously across systems using strictly read-only tools, diagnoses root cause with calibrated confidence and verifiable evidence, and produces a **Level 2 Remediation & Approval Package** — stopping strictly at the **Human Approval Gate** with zero changes applied.

---

## End-to-End Architecture (Level 1 + Level 2)

1. **Level 1 — Observe & Detect (`src/agent/detector.ts`)**:
   - Monitors an 8-tier Smart-Grid & Edge IoT topology (`substation-north-pmu`, `smart-meter-mesh`, `edge-gateway-gw04`, `mqtt-telemetry-broker`, `stream-normalizer`, `timescale-grid-db`, `load-forecast-ml`, `scada-dispatch-api`).
   - Detects statistical Z-score spikes, NTP clock-skew breaches, completeness SLA drops, and silent **zero-variance sensor freezes**.
2. **Level 1 — Read-Only Investigation & Bayesian Hypothesis Tree (`src/agent/deterministicReasoner.ts`, `src/agent/skepticVerifier.ts`)**:
   - Executes 7 strictly read-only tools (topology, waveforms, signal physics variance, syslog, OTA/NTP audit, quarantined frames, and Timescale SQLite queries).
   - Evaluates 5 competing hypotheses from a 20% prior and prunes disproved branches.
   - Runs an **Adversarial Skeptic** counterfactual replay pass to verify upstream boundaries and project recovery %.
3. **Level 2 — Remediation Recommendation & Human Approval Gate (`src/agent/remediationPlanner.ts`)**:
   - Synthesizes a structured **Approval Package** (`pkgId`, SHA-256 package digest) containing:
     - **Proposed Dry-Run Runbook** (`DRY_RUN_ONLY_HUMAN_EXECUTES`)
     - **Risks & Mitigations** (`LOW` / `MEDIUM` / `HIGH`)
     - **Impact Assessment** (blast radius, recovery %, affected smart meters, MW at risk, execution window)
     - **Validation Approach** (read-only pre-checks, post-checks, soak window, measurable success criteria)
     - **Rollback Considerations** (abort triggers, rollback steps, RTO, state preservation guarantee)
   - **Stops permanently at `STOPPED_AT_HUMAN_APPROVAL_GATE`** (`changesApplied = 0`, `agentExecutionPermitted = false`).
4. **Four-Layer Read-Only Enforcement & SHA-256 Audit Chain (`src/guardrails/`)**:
   - SQLite `{ readOnly: true }` connection handle + `assertReadOnlySql()` + `readOnlyFetch()` + SHA-256 hash-chained `AuditLogger`.
   - Any attempt to execute a remediation or mutating SQL query is trapped as `BLOCKED_MUTATION`.

---

## Quickstart & Live Demo Walkthrough

```bash
npm install
npm --prefix web install
npm run build
npm test
npm start
```

### Live Demo Steps
1. **Observe & Detect + Level 1 Diagnosis**: Select any Smart-Grid fault (e.g. *Edge Gateway NTP Clock-Skew* or *Substation PMU Zero-Variance Freeze*) and click **Inject & Diagnose**. Inspect the live waveforms, dual-agent trace, Bayesian Hypothesis Tree, and Counterfactual Replay.
2. **Level 2 Approval Package**: Open the **Approval Gate** tab to review the dry-run runbook, risks, impact, pre/post validation checks, and rollback plan.
3. **Prove Zero-Mutation Gate Enforcement**: Click **Demo: Probe Auto-Apply Block** to verify the agent blocks automatic execution (`changesApplied = 0`) and records `BLOCKED_MUTATION` in the SHA-256 Audit Ledger.
4. **Human Sign-Off & Export**: Record an approval/rejection decision for manual execution and export the signed `.json` Approval Package or `.md` Postmortem.
