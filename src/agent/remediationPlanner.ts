import { createHash, randomUUID } from 'node:crypto';
import type {
  ApprovalPackage,
  DiagnosisReport,
  DraftDiagnosisReport,
  InvestigationStep,
  RemediationRisk,
  RemediationValidation,
  RollbackPlan,
} from '../types/index.js';

interface Blueprint {
  title: string;
  changeType: string;
  remediationSummary: string;
  estimatedExecutionWindow: string;
  requiredApproverRoles: string[];
  proposedDryRunSteps: ApprovalPackage['proposedDryRunSteps'];
  risks: RemediationRisk[];
  validationApproach: RemediationValidation;
  rollbackConsiderations: RollbackPlan;
}

function selectBlueprint(report: DraftDiagnosisReport): Blueprint {
  const confirmed = report.hypothesisTree.find((h) => h.status === 'CONFIRMED');
  const branchId = confirmed?.id ?? '';
  const root = report.where.rootCauseService;

  if (branchId === 'branch_ntp_skew' || report.whatWentWrong.includes('NTP')) {
    return {
      title: 'Restore Stratum-1 NTP Synchronization & Replay Future-Skewed Frames',
      changeType: 'Edge Time-Sync & Non-Destructive Quarantine Replay',
      remediationSummary:
        'Re-establish chronyd Stratum-1 NTP lock on edge-gateway-gw04, verify monotonic clock convergence (<50ms offset), and replay quarantined frames with ingest_ts fallback.',
      estimatedExecutionWindow: '~45 seconds (zero gateway reboot required)',
      requiredApproverRoles: ['OT Edge Operations Lead', 'Grid Telemetry Reliability Engineer'],
      proposedDryRunSteps: [
        {
          order: 1,
          label: 'Verify NTP peer reachability from edge-gateway-gw04',
          commandOrAction: 'ssh edge-gateway-gw04 "chronyc sources -v && chronyc tracking"',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
        {
          order: 2,
          label: 'Restore Stratum-1 NTP server & step clock cleanly',
          commandOrAction: 'chronyc -a "add server ntp1.grid.internal iburst" && chronyc -a makestep',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
        {
          order: 3,
          label: 'Replay quarantined frames from grid.telemetry.quarantine using ingest_ts',
          commandOrAction: 'grid-replay-cli --topic grid.telemetry.quarantine --gateway edge-gateway-gw04 --align-by ingest_ts --dry-run',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
      ],
      risks: [
        {
          id: 'risk_ntp_1',
          severity: 'MEDIUM',
          risk: 'Stepping the gateway clock backward by 1,164s can create a 19-minute duplicate/overlapping timestamp window for active meters.',
          mitigation: 'Use idempotent frame_id deduplication in stream-normalizer and pause normalizer watermark advance for 60s during step.',
        },
        {
          id: 'risk_ntp_2',
          severity: 'LOW',
          risk: 'NTP server ntp1.grid.internal could still be unreachable over the field VLAN.',
          mitigation: 'Pre-check UDP/123 reachability to both ntp1.grid.internal and secondary ntp2.grid.internal before stepping clock.',
        },
      ],
      validationApproach: {
        approachSummary: 'Read-only pre-flight peer verification followed by 5-minute post-change watermark & MAPE soak check.',
        soakWindowMinutes: 5,
        checks: [
          {
            phase: 'PRE_CHECK',
            description: 'Confirm NTP peers reachable & record current offset',
            readOnlyProbe: 'SELECT gateway_id, ntp_server, ntp_offset_ms FROM edge_gateway_configs WHERE gateway_id = \'edge-gateway-gw04\';',
            expectedPassCondition: 'Baseline offset documented; secondary NTP reachable.',
          },
          {
            phase: 'POST_CHECK',
            description: 'Verify NTP clock skew returns under 2 seconds',
            readOnlyProbe: 'query_metrics_readonly(service="edge-gateway-gw04", metric="ntp_clock_skew_sec")',
            expectedPassCondition: 'ntp_clock_skew_sec < 2.0s across 5 consecutive intervals.',
          },
          {
            phase: 'POST_CHECK',
            description: 'Confirm watermark drops cease and ML forecast MAPE recovers',
            readOnlyProbe: 'SELECT status, frames_dropped FROM ingest_pipeline_runs ORDER BY started_at DESC LIMIT 3;',
            expectedPassCondition: 'frames_dropped = 0 and load-forecast-ml MAPE <= 3.0%.',
          },
        ],
        successCriteria: [
          'ntp_clock_skew_sec < 2.0s for 5 consecutive minutes',
          'stream-normalizer watermark_drop_pct < 0.5%',
          'scada-dispatch-api completeness_pct >= 99.0%',
        ],
      },
      rollbackConsiderations: {
        triggerConditions: [
          'Gateway loses network/MQTT connectivity for > 60s after chronyc step',
          'stream-normalizer rejects replayed frames with sequence-order violations',
        ],
        rollbackSteps: [
          'Revert chronyd configuration to previous local drift file (/etc/chrony/chrony.conf.bak) and restart chronyd.',
          'Abort quarantine replay job (replay writes are idempotent and non-destructive; original quarantine offsets remain intact).',
          'Isolate edge-gateway-gw04 stream from load-forecast-ml feature feed until field tech inspects RTC battery.',
        ],
        recoveryTimeObjective: '< 2 minutes',
        statePreservationGuarantee: 'All 16,370 rejected frames remain preserved in grid.telemetry.quarantine; no TSDB rows are overwritten.',
      },
    };
  }

  if (branchId === 'branch_sensor_freeze' || root === 'substation-north-pmu') {
    return {
      title: 'Fail Over North Substation Telemetry to Redundant Bus-B PMU & Reset DMA Ring-Buffer',
      changeType: 'OT Sensor Failover & DMA Buffer Reset',
      remediationSummary:
        'Switch active synchrophasor feed from frozen substation-north-pmu (Bus-A) to standby Bus-B PMU, then reset Bus-A ADC DMA ring-buffer.',
      estimatedExecutionWindow: '~30 seconds failover window',
      requiredApproverRoles: ['Substation Protection Engineer', 'Grid Operations Shift Lead'],
      proposedDryRunSteps: [
        {
          order: 1,
          label: 'Verify standby Bus-B PMU health and non-zero voltage variance',
          commandOrAction: 'pmu-ctl status --substation north --bus B --read-only',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
        {
          order: 2,
          label: 'Switch edge-gateway-gw04 synchrophasor source to Bus-B PMU',
          commandOrAction: 'gateway-cfg set --gateway edge-gateway-gw04 --pmu-source north-bus-b',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
        {
          order: 3,
          label: 'Reset Bus-A PMU DMA sample counter during maintenance window',
          commandOrAction: 'pmu-ctl reset-dma --substation north --bus A --confirm-human',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
      ],
      risks: [
        {
          id: 'risk_pmu_1',
          severity: 'HIGH',
          risk: 'Resetting Bus-A PMU directly without failing over first causes a 30–60s blind spot on North Substation protection telemetry.',
          mitigation: 'Mandatory pre-switch to verified healthy Bus-B PMU before issuing any DMA reset on Bus-A.',
        },
        {
          id: 'risk_pmu_2',
          severity: 'LOW',
          risk: 'Phase angle calibration offset between Bus-A and Bus-B C37.118 streams.',
          mitigation: 'Compare Bus-B voltage_kv and grid_freq_hz against adjacent substation readings in read-only mode prior to cutover.',
        },
      ],
      validationApproach: {
        approachSummary: 'Verify non-zero rolling variance on voltage_kv and stabilization of load-forecast-ml residuals.',
        soakWindowMinutes: 5,
        checks: [
          {
            phase: 'PRE_CHECK',
            description: 'Confirm Bus-B PMU exhibits healthy natural variance (sigma > 0.05 kV)',
            readOnlyProbe: 'query_waveform_stats_readonly(service="substation-north-pmu", metric="voltage_kv")',
            expectedPassCondition: 'Bus-B variance > 0.01 kV^2 across 10 samples.',
          },
          {
            phase: 'POST_CHECK',
            description: 'Confirm zero-variance freeze clears on live stream',
            readOnlyProbe: 'query_waveform_stats_readonly(service="substation-north-pmu", metric="voltage_kv")',
            expectedPassCondition: 'variance > 0.02 and sample sequence counters advancing monotonically.',
          },
          {
            phase: 'POST_CHECK',
            description: 'Verify ML forecast MAPE recovers below 3%',
            readOnlyProbe: 'query_metrics_readonly(service="load-forecast-ml", metric="forecast_mape_pct")',
            expectedPassCondition: 'forecast_mape_pct <= 3.0% for 5 minutes.',
          },
        ],
        successCriteria: [
          'PMU voltage_kv rolling variance > 0.02 (no flatline)',
          'load-forecast-ml MAPE drops from 19.4% to <= 3.0%',
          'scada-dispatch-api freshness_lag_sec <= 20s',
        ],
      },
      rollbackConsiderations: {
        triggerConditions: [
          'Bus-B PMU fails C37.118 CRC checks or shows > 2Hz frequency deviation',
          'edge-gateway-gw04 rejects Bus-B frame schema',
        ],
        rollbackSteps: [
          'Revert edge-gateway-gw04 PMU source flag back to north-bus-a.',
          'Mark substation-north-pmu voltage feature as imputed/excluded in load-forecast-ml until field maintenance completes.',
        ],
        recoveryTimeObjective: '< 1 minute',
        statePreservationGuarantee: 'Historical frozen frames remain tagged ZERO_VARIANCE_SUSPECT in meter_readings_ts for auditability.',
      },
    };
  }

  if (branchId === 'branch_firmware_scale' || report.whatWentWrong.includes('fw-v4.8.2')) {
    return {
      title: 'Roll Back Edge Gateway OTA Firmware fw-v4.8.2 → fw-v4.8.1 & Replay Quarantined Frames',
      changeType: 'OTA Firmware Rollback & Unit-Scaled Replay',
      remediationSummary:
        'Pin edge-gateway-gw04 back to verified firmware fw-v4.8.1 (restoring kWh register divisor) and replay quarantined Wh frames with 0.001x normalization.',
      estimatedExecutionWindow: '~90 seconds (includes 25s gateway reboot)',
      requiredApproverRoles: ['OT Firmware Release Manager', 'Grid Data Platform Lead'],
      proposedDryRunSteps: [
        {
          order: 1,
          label: 'Halt further fleet propagation of fw-v4.8.2 in OTA controller',
          commandOrAction: 'ota-fleet pause --version fw-v4.8.2 --reason "1000x Wh/kWh scaling regression"',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
        {
          order: 2,
          label: 'Stage and activate verified fw-v4.8.1 partition on edge-gateway-gw04',
          commandOrAction: 'ota-fleet rollback --gateway edge-gateway-gw04 --target-version fw-v4.8.1',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
        {
          order: 3,
          label: 'Replay quarantined frames with Wh-to-kWh (÷1000) transform',
          commandOrAction: 'grid-replay-cli --topic grid.telemetry.quarantine --firmware fw-v4.8.2 --scale 0.001 --dry-run',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
      ],
      risks: [
        {
          id: 'risk_fw_1',
          severity: 'MEDIUM',
          risk: 'OTA partition reboot on edge-gateway-gw04 causes a ~25-second telemetry blackout while bootloader swaps A/B slots.',
          mitigation: 'Gateway buffers smart-meter RF frames in local flash ring-buffer during reboot and flushes on reconnect.',
        },
        {
          id: 'risk_fw_2',
          severity: 'MEDIUM',
          risk: 'Applying 0.001x scale factor to non-affected frames during replay would corrupt valid kWh values.',
          mitigation: 'Filter replay strictly by firmware_ver = \'fw-v4.8.2\' AND quality_flag = \'REJECTED_RANGE_OVERFLOW\'.',
        },
      ],
      validationApproach: {
        approachSummary: 'Confirm fw-v4.8.1 active in edge_gateway_configs and verify power_kwh returns to 15–120 kWh physical band.',
        soakWindowMinutes: 5,
        checks: [
          {
            phase: 'PRE_CHECK',
            description: 'Confirm fw-v4.8.1 image checksum in A/B inactive slot',
            readOnlyProbe: 'SELECT gateway_id, firmware_ver, unit_scale FROM edge_gateway_configs WHERE gateway_id = \'edge-gateway-gw04\';',
            expectedPassCondition: 'Active version confirmed as fw-v4.8.2; fallback slot verified.',
          },
          {
            phase: 'POST_CHECK',
            description: 'Confirm gateway reports fw-v4.8.1 and kWh scale',
            readOnlyProbe: 'SELECT gateway_id, firmware_ver, unit_scale FROM edge_gateway_configs WHERE gateway_id = \'edge-gateway-gw04\';',
            expectedPassCondition: 'firmware_ver = \'fw-v4.8.1\' and unit_scale = \'kWh\'.',
          },
          {
            phase: 'POST_CHECK',
            description: 'Confirm SCADA completeness recovers and DLQ drops to zero',
            readOnlyProbe: 'query_metrics_readonly(service="scada-dispatch-api", metric="completeness_pct")',
            expectedPassCondition: 'completeness_pct >= 99.0% and dlq_frames_fps = 0.',
          },
        ],
        successCriteria: [
          'edge_gateway_configs.firmware_ver = fw-v4.8.1',
          'mean_power_kwh back within 35–55 kWh nominal range',
          'stream-normalizer dlq_frames_fps = 0 for 5 minutes',
        ],
      },
      rollbackConsiderations: {
        triggerConditions: [
          'edge-gateway-gw04 fails to reconnect within 120s of A/B slot swap',
          'Bootloader reports CRC failure on fallback slot',
        ],
        rollbackSteps: [
          'Gateway hardware watchdog automatically reverts to last booted slot after 3 failed health heartbeats.',
          'If unit scaling persists, deploy emergency stream-normalizer transform rule dividing fw-v4.8.2 power_kwh by 1000.',
        ],
        recoveryTimeObjective: '< 3 minutes',
        statePreservationGuarantee: 'Local gateway flash buffers retain unacknowledged meter frames across reboot; quarantine retains overflow frames.',
      },
    };
  }

  if (branchId === 'branch_mqtt_qos' || root === 'mqtt-telemetry-broker') {
    return {
      title: 'Switch Telemetry QoS-2 → QoS-1 with Idempotent Dedup & Clear Broker Inflight Queue',
      changeType: 'MQTT Broker Policy & Backhaul Stabilization',
      remediationSummary:
        'Transition edge-gateway-gw04 MQTT publishing from QoS-2 to QoS-1 (relying on stream-normalizer frame_id deduplication) and expand inflight window.',
      estimatedExecutionWindow: '~20 seconds live config reload',
      requiredApproverRoles: ['Telemetry Messaging Lead', 'Edge Network Operations'],
      proposedDryRunSteps: [
        {
          order: 1,
          label: 'Inspect cellular link RSSI & broker inflight session depth',
          commandOrAction: 'mqtt-admin sessions inspect --client edge-gateway-gw04 --read-only',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
        {
          order: 2,
          label: 'Update telemetry topic policy from QoS-2 to QoS-1',
          commandOrAction: 'gateway-cfg set --gateway edge-gateway-gw04 --mqtt-qos 1 --inflight-max 500',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
        {
          order: 3,
          label: 'Drain stale PUBREL retries on mqtt-telemetry-broker',
          commandOrAction: 'mqtt-admin session trim-stale-pubrel --client edge-gateway-gw04 --older-than 120s',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
      ],
      risks: [
        {
          id: 'risk_qos_1',
          severity: 'LOW',
          risk: 'QoS-1 guarantees at-least-once delivery instead of exactly-once at the broker layer, producing occasional 0.2–0.5% duplicates.',
          mitigation: 'stream-normalizer already enforces frame_id primary-key idempotency on timescale-grid-db.',
        },
        {
          id: 'risk_qos_2',
          severity: 'MEDIUM',
          risk: 'Trimming stale PUBREL entries prematurely could drop unconfirmed frames if backhaul is still flapping.',
          mitigation: 'Only trim PUBREL entries older than 120s whose frame_id is already verified present in meter_readings_ts.',
        },
      ],
      validationApproach: {
        approachSummary: 'Monitor duplicate_rate_pct, broker_queue_depth, and stream-normalizer p99 latency over a 5-minute soak.',
        soakWindowMinutes: 5,
        checks: [
          {
            phase: 'PRE_CHECK',
            description: 'Verify stream-normalizer idempotent upsert is enabled',
            readOnlyProbe: 'SELECT run_id, dup_count, frames_accepted FROM ingest_pipeline_runs ORDER BY started_at DESC LIMIT 3;',
            expectedPassCondition: 'frames_accepted matches unique frame_id count without constraint errors.',
          },
          {
            phase: 'POST_CHECK',
            description: 'Confirm duplicate rate drops below 1% and broker queue drains',
            readOnlyProbe: 'query_metrics_readonly(service="mqtt-telemetry-broker", metric="duplicate_rate_pct")',
            expectedPassCondition: 'duplicate_rate_pct < 1.0% and broker_queue_depth < 500.',
          },
          {
            phase: 'POST_CHECK',
            description: 'Confirm normalizer p99 latency recovers below 400ms',
            readOnlyProbe: 'query_metrics_readonly(service="stream-normalizer", metric="latency_p99_ms")',
            expectedPassCondition: 'latency_p99_ms < 400ms for 5 consecutive windows.',
          },
        ],
        successCriteria: [
          'duplicate_rate_pct drops from 64.1% to < 1.0%',
          'broker_queue_depth drains below 500 messages',
          'stream-normalizer p99 latency < 400ms',
        ],
      },
      rollbackConsiderations: {
        triggerConditions: [
          'Duplicate or missing frames exceed 2% after QoS-1 cutover',
          'Broker CPU or connection flaps increase',
        ],
        rollbackSteps: [
          'Restore gateway QoS setting to QoS-2 with reduced batch rate (100 fps throttle) to prevent PUBREL saturation.',
          'Fail over edge-gateway-gw04 cellular modem to secondary SIM carrier.',
        ],
        recoveryTimeObjective: '< 90 seconds',
        statePreservationGuarantee: 'No telemetry frames are deleted from gateway flash or broker persistent queue prior to TSDB commit confirmation.',
      },
    };
  }

  if (branchId === 'branch_tsdb_lock' || root === 'timescale-grid-db') {
    return {
      title: 'Terminate Blocking Chunk Compression PID 7741 & Enforce Safe lock_timeout',
      changeType: 'Database Lock Release & Maintenance Guardrail',
      remediationSummary:
        'Cancel blocking manual-chunk-recompress session (pid 7741) holding ACCESS EXCLUSIVE lock on meter_readings_ts, freeing stalled normalizer & SCADA queries.',
      estimatedExecutionWindow: '~5 seconds online lock release',
      requiredApproverRoles: ['Database Reliability Engineer (DBA)', 'SCADA Operations Lead'],
      proposedDryRunSteps: [
        {
          order: 1,
          label: 'Confirm pid 7741 identity and blocked waiters via read-only view',
          commandOrAction: 'SELECT pid, application_name, state, query_duration_ms FROM tsdb_lock_activity WHERE pid = 7741;',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
        {
          order: 2,
          label: 'Gracefully cancel blocking backend pid 7741',
          commandOrAction: 'SELECT pg_cancel_backend(7741); -- escalate to pg_terminate_backend(7741) only if cancel stalls >10s',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
        {
          order: 3,
          label: 'Apply session lock_timeout policy to maintenance roles',
          commandOrAction: 'ALTER ROLE tsdb_admin SET lock_timeout = \'1500ms\';',
          executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES',
        },
      ],
      risks: [
        {
          id: 'risk_tsdb_1',
          severity: 'MEDIUM',
          risk: 'Canceling pid 7741 rolls back its uncommitted chunk recompression transaction, briefly triggering MVCC/WAL undo IO.',
          mitigation: 'Prefer pg_cancel_backend(7741) before pg_terminate_backend(7741); chunk compression is transactional and safe to abort.',
        },
        {
          id: 'risk_tsdb_2',
          severity: 'LOW',
          risk: 'Queued stream-normalizer batches will burst against timescale-grid-db immediately once the lock clears.',
          mitigation: 'Monitor active write connections and allow MQTT broker inflight buffer to pace catch-up over 30s.',
        },
      ],
      validationApproach: {
        approachSummary: 'Verify zero blocked PIDs in tsdb_lock_activity and confirm write latency & SCADA freshness normalize.',
        soakWindowMinutes: 5,
        checks: [
          {
            phase: 'PRE_CHECK',
            description: 'Verify pid 7741 is still the sole head blocker',
            readOnlyProbe: 'SELECT pid, blocked_by_pid, query_preview FROM tsdb_lock_activity ORDER BY query_duration_ms DESC;',
            expectedPassCondition: 'Confirmed pid 7741 is root blocker with no cascading DDL dependencies.',
          },
          {
            phase: 'POST_CHECK',
            description: 'Confirm active_locks returns to baseline (<= 1) and blocked queries clear',
            readOnlyProbe: 'SELECT COUNT(*) AS blocked_sessions FROM tsdb_lock_activity WHERE blocked_by_pid IS NOT NULL;',
            expectedPassCondition: 'blocked_sessions = 0 and write_latency_ms < 100ms.',
          },
          {
            phase: 'POST_CHECK',
            description: 'Confirm SCADA freshness SLA recovers below 20s',
            readOnlyProbe: 'query_metrics_readonly(service="scada-dispatch-api", metric="freshness_lag_sec")',
            expectedPassCondition: 'freshness_lag_sec <= 20s for 5 consecutive minutes.',
          },
        ],
        successCriteria: [
          'tsdb_lock_activity blocked_by_pid count = 0',
          'timescale-grid-db write_latency_ms < 100ms',
          'scada-dispatch-api freshness_lag_sec <= 20s',
        ],
      },
      rollbackConsiderations: {
        triggerConditions: [
          'Uncommitted rollback IO degrades TSDB read latency > 2,000ms for > 60s',
          'Autovacuum / chunk worker immediately re-acquires exclusive lock',
        ],
        rollbackSteps: [
          'Temporarily pause automated Timescale compression policy until off-peak maintenance window.',
          'Route SCADA read queries to read-replica pool while primary completes rollback IO.',
        ],
        recoveryTimeObjective: '< 1 minute',
        statePreservationGuarantee: 'Transactional DDL/compression rollback preserves 100% of committed meter_readings_ts rows.',
      },
    };
  }

  // Generic fallback for any custom/LLM-diagnosed fault
  return {
    title: `Targeted Read-Only-Verified Remediation for ${root}`,
    changeType: 'Operator-Approved Service Remediation',
    remediationSummary: `Execute validated mitigation on ${root} to resolve: ${report.whatWentWrong}`,
    estimatedExecutionWindow: '~2 minutes',
    requiredApproverRoles: ['Site Reliability Lead', 'Data Platform Owner'],
    proposedDryRunSteps: report.recommendedActions.map((act, idx) => ({
      order: idx + 1,
      label: `[${act.priority}] ${act.action}`,
      commandOrAction: `# Manual operator execution required: ${act.action}`,
      executionMode: 'DRY_RUN_ONLY_HUMAN_EXECUTES' as const,
    })),
    risks: [
      {
        id: 'risk_gen_1',
        severity: 'MEDIUM',
        risk: `Applying configuration or state changes to ${root} can temporarily perturb downstream consumers (${report.where.affectedDownstream.join(', ')}).`,
        mitigation: 'Run pre-change read-only checks and monitor downstream freshness SLAs during a 5-minute soak window.',
      },
    ],
    validationApproach: {
      approachSummary: 'Verify root-cause metric returns within 2 sigma of baseline and downstream freshness stabilizes.',
      soakWindowMinutes: 5,
      checks: [
        {
          phase: 'PRE_CHECK',
          description: `Capture baseline state on ${root}`,
          readOnlyProbe: `query_metrics_readonly(service="${root}")`,
          expectedPassCondition: 'Pre-change state snapshotted cleanly.',
        },
        {
          phase: 'POST_CHECK',
          description: `Confirm signal ${report.signal.metric} returns to nominal range`,
          readOnlyProbe: `query_metrics_readonly(service="${report.signal.service}", metric="${report.signal.metric}")`,
          expectedPassCondition: `Metric converges toward baseline ${report.signal.baselineValue} ${report.signal.unit}.`,
        },
      ],
      successCriteria: [
        `${report.signal.service} ${report.signal.metric} recovers within baseline tolerance`,
        'Zero new ERROR/FATAL log bursts over 5-minute soak',
      ],
    },
    rollbackConsiderations: {
      triggerConditions: ['Primary signal worsens > 20% or downstream error rate rises post-change'],
      rollbackSteps: [`Revert configuration/deployment change on ${root} to last known healthy state.`],
      recoveryTimeObjective: '< 3 minutes',
      statePreservationGuarantee: 'No destructive deletes or schema drops permitted.',
    },
  };
}

export function buildApprovalPackage(
  report: DraftDiagnosisReport,
  onStep?: (step: InvestigationStep) => void,
): DiagnosisReport {
  const blueprint = selectBlueprint(report);
  const packageId = `apr_${randomUUID().slice(0, 8)}`;
  const createdAt = new Date().toISOString();

  const partialPackage = {
    packageId,
    investigationId: report.investigationId,
    createdAt,
    title: blueprint.title,
    targetService: report.where.rootCauseService,
    changeType: blueprint.changeType,
    remediationSummary: blueprint.remediationSummary,
    proposedDryRunSteps: blueprint.proposedDryRunSteps,
    risks: blueprint.risks,
    impact: {
      targetService: report.where.rootCauseService,
      blastRadiusServices: report.where.affectedDownstream,
      projectedRecoveryPct: report.skepticReview.replaySimulation.projectedRecoveryPct,
      affectedMetersCount: report.skepticReview.replaySimulation.affectedMetersCount,
      affectedMegawattsAtRisk: report.skepticReview.replaySimulation.affectedMegawattsAtRisk,
      estimatedExecutionWindow: blueprint.estimatedExecutionWindow,
      operationalImpactSummary: `Remediating ${report.where.rootCauseService} restores telemetry completeness from ${report.skepticReview.replaySimulation.baselineCompletenessPct}% to ${report.skepticReview.replaySimulation.projectedRecoveryPct}% across ${report.where.blastRadiusCount} topology nodes.`,
    },
    validationApproach: blueprint.validationApproach,
    rollbackConsiderations: blueprint.rollbackConsiderations,
    approvalGate: {
      gateStatus: 'STOPPED_AT_HUMAN_APPROVAL_GATE' as const,
      agentExecutionPermitted: false as const,
      changesApplied: 0 as const,
      requiredApproverRoles: blueprint.requiredApproverRoles,
      humanDecision: 'PENDING' as const,
    },
  };

  const packageDigestSha256 = createHash('sha256').update(JSON.stringify(partialPackage)).digest('hex');

  const approvalPackage: ApprovalPackage = {
    ...partialPackage,
    packageDigestSha256,
  };

  let nextStep = report.steps.length;
  const pushStep = (step: Omit<InvestigationStep, 'stepNumber' | 'timestamp'>) => {
    nextStep += 1;
    const full: InvestigationStep = {
      stepNumber: nextStep,
      timestamp: new Date().toISOString(),
      ...step,
    };
    report.steps.push(full);
    onStep?.(full);
  };

  pushStep({
    phase: 'RECOMMEND',
    thought: `Synthesized Level 2 Remediation Recommendation & Approval Package (${packageId}) including ${blueprint.risks.length} risk mitigations, impact estimate, pre/post validation probes, and rollback plan.`,
    observation: blueprint.remediationSummary,
  });

  pushStep({
    phase: 'APPROVAL_GATE',
    thought: `HARD STOP at Human Approval Gate (${packageId}). Agent execution is disabled by policy (changesApplied=0); awaiting sign-off from ${blueprint.requiredApproverRoles.join(' / ')}.`,
    observation: `STOPPED_AT_HUMAN_APPROVAL_GATE · SHA-256 Digest: ${packageDigestSha256.slice(0, 16)}…`,
  });

  return {
    ...report,
    approvalPackage,
  };
}
