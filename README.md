# GridForensics — Autonomous Read-Only Smart-Grid & IoT RCA Agent

**GridForensics** is an autonomous, strictly **read-only** AI agentic workflow built for a live **Smart-Grid & IoT Edge Telemetry Data Platform**. Instead of generic e-commerce log-watching, GridForensics investigates physical-meets-data faults across substations, smart-meter RF meshes, NTP edge concentrators, MQTT brokers, stream normalizers, Timescale time-series storage, ML load forecasters, and SCADA dispatch feeds.

---

## What Makes GridForensics Unique

1. **Smart-Grid & IoT Edge Telemetry Platform**:
   - Models an 8-tier live telemetry topology (`substation-north-pmu`, `smart-meter-mesh`, `edge-gateway-gw04`, `mqtt-telemetry-broker`, `stream-normalizer`, `timescale-grid-db`, `load-forecast-ml`, `scada-dispatch-api`).
2. **Signal Physics & Zero-Variance Freeze Detection (`src/agent/detector.ts`)**:
   - Detects both statistical spikes/clock-skew breaches *and* silent **zero-variance sensor freezes** (where a PMU flatlines at `229.8400 kV` inside normal thresholds).
3. **Bayesian Branching Hypothesis Tree (`src/agent/deterministicReasoner.ts`)**:
   - Evaluates 5 competing technical hypotheses from a 20% uniform prior, runs read-only probes, computes likelihood ratios and posterior probabilities, and visually prunes disproved branches.
4. **Adversarial Skeptic & Read-Only Counterfactual Replay (`src/agent/skepticVerifier.ts`)**:
   - Challenges the winning diagnosis with upstream boundary isolation and runs read-only SQL counterfactual replay to project completeness recovery (`%`), affected smart meters, and megawatts at risk.
5. **Four-Layer Read-Only Enforcement & SHA-256 Audit Chain**:
   - SQLite `{ readOnly: true }` connection handle + `assertReadOnlySql()` + `readOnlyFetch()` + SHA-256 hash-chained `AuditLogger` (`src/guardrails/`).
6. **Swiss Precision Lab Observatory UI (`web/`)**:
   - Alabaster millimeter-grid canvas with unified `Plus Jakarta Sans` typography, live waveforms, Bayesian Hypothesis Tree visualization, Custom Signal Playground, and one-click Markdown Postmortem export.

---

## Built-In Field Fault Scenarios

| ID | Fault Scenario | Symptom Surface | Origin Node |
|---|---|---|---|
| `ntp_clock_skew` | Edge Gateway NTP Clock-Skew Window Drop | `load-forecast-ml` MAPE surge & drops | `edge-gateway-gw04` |
| `stuck_sensor_freeze` | Substation PMU Zero-Variance Flatline Freeze | Static thresholds green, ML residuals spike | `substation-north-pmu` |
| `firmware_endian_bug` | OTA Firmware v4.8.2 Unit Scaling Overflow (Wh vs kWh) | `scada-dispatch-api` overload false-alarms | `edge-gateway-gw04` |
| `mqtt_qos_storm` | MQTT QoS-2 Duplicate Redelivery Storm | `stream-normalizer` p99 latency 42x spike | `mqtt-telemetry-broker` |
| `tsdb_retention_lock` | Time-Series Chunk Compression Exclusive Lock | `scada-dispatch-api` 460s freshness breach | `timescale-grid-db` |

---

## Quickstart

```bash
npm install
npm --prefix web install
npm run build
npm test
npm start
# Observatory UI: http://localhost:3001
```

### Run Headless CLI Across All 5 Scenarios
```bash
npx tsx src/cli.ts --all
```
