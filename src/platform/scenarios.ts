import type { ScenarioDefinition } from '../types/index.js';

export const SCENARIOS: ScenarioDefinition[] = [
  {
    id: 'ntp_clock_skew',
    name: 'Edge Gateway NTP Clock-Skew Window Drop',
    category: 'Temporal Drift / Watermark Poisoning',
    description:
      'edge-gateway-gw04 lost NTP stratum-1 lock and drifted +1,164s ahead; stream-normalizer watermarks rejected 88% of smart-meter frames as future-dated, starving load-forecast-ml.',
    expectedRootService: 'edge-gateway-gw04',
    initialSymptomService: 'load-forecast-ml',
  },
  {
    id: 'stuck_sensor_freeze',
    name: 'Substation PMU Zero-Variance Flatline Freeze',
    category: 'Silent Sensor Lockup / Entropy Collapse',
    description:
      'substation-north-pmu froze voltage telemetry at an exact constant 229.8400 kV (zero variance). Threshold rules stayed green while load-forecast-ml error surged.',
    expectedRootService: 'substation-north-pmu',
    initialSymptomService: 'load-forecast-ml',
  },
  {
    id: 'firmware_endian_bug',
    name: 'OTA Firmware v4.8.2 Unit Scaling Overflow (Wh vs kWh)',
    category: 'Edge Firmware Regression / Schema Scale Fault',
    description:
      'OTA rollout fw-v4.8.2 on edge-gateway-gw04 emitted raw Wh instead of kWh (1,000x spike), triggering timescale-grid-db range rejections and SCADA alarms.',
    expectedRootService: 'edge-gateway-gw04',
    initialSymptomService: 'scada-dispatch-api',
  },
  {
    id: 'mqtt_qos_storm',
    name: 'MQTT QoS-2 Duplicate Redelivery Storm',
    category: 'Backhaul Flap / Dedup State Saturation',
    description:
      'Cellular packet-loss flap caused mqtt-telemetry-broker QoS-2 redeliveries (64% duplicate rate), exhausting stream-normalizer deduplication cache and spiking p99 lag.',
    expectedRootService: 'mqtt-telemetry-broker',
    initialSymptomService: 'stream-normalizer',
  },
  {
    id: 'tsdb_retention_lock',
    name: 'Time-Series Chunk Compression Exclusive Lock',
    category: 'Storage Concurrency / TSDB Stall',
    description:
      'Manual chunk recompression job (pid 7741) acquired an exclusive lock on meter_readings_ts in timescale-grid-db, stalling ingestion batches and SCADA dispatch.',
    expectedRootService: 'timescale-grid-db',
    initialSymptomService: 'scada-dispatch-api',
  },
];
