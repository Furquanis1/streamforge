# StreamForge — Intelligent Edge-to-Cloud Telemetry Pipeline

Raw IoT sensors can send far more data than a cloud service needs, wasting network bandwidth, and an internet outage can interrupt delivery. StreamForge addresses both problems in three stages: it filters routine noise at the **Edge**, compresses batches at the **Fog Gateway**, and buffers data for reliable, zero-loss delivery to the **Cloud** when connectivity returns.

![StreamForge Dashboard](docs/dashboard-overview.png)

## Architecture

```mermaid
flowchart LR
    edge["Edge Sensors<br/>(:8083)"] -- MQTT --> broker["Mosquitto<br/>(:1883)"]
    broker -- MQTT --> fog["Fog Gateway<br/>(:8082)"]
    fog -- gRPC + Protobuf --> cloud["Cloud Ingest<br/>(:8081)"]
    cloud --> mysql["MySQL<br/>(host :3308)"]
    cloud --> redis["Redis"]
    dashboard["React Dashboard<br/>(:5173)"] -. "Live stats" .-> edge
    dashboard -. "Live stats" .-> fog
    dashboard -. "Live stats" .-> cloud
```

In Docker Compose, MySQL listens on port `3306` inside the network and is published as host port `3308`. The dashboard reads live telemetry from each tier; the Fog-to-Cloud ingestion path uses gRPC and Protobuf.

## Key Capabilities and Benchmark Results

The figures below summarize representative end-to-end runs. Results vary with sensor traffic and compression mode; the verification script reports several measurements but does not enforce every benchmark range as a pass threshold.

| Capability | Representative result | What the end-to-end check verifies |
|---|---|---|
| **Edge semantic filtering** | About **34%–39%** of routine readings filtered by the adaptive deadband; benchmark runs reported **0 missed danger spikes** with Welford Z-score anomaly bypass. | Sends an anomaly burst and reports the resulting edge reduction and anomaly count. The script does not assert the percentage range or a zero-miss threshold. |
| **Fog adaptive compression** | About **1.24x–1.37x** compression ratio using Columnar Delta encoding and LZ4/ZSTD over Protobuf micro-batches. | Reports the cumulative compression ratio and active codec; the ratio range is not a pass threshold. |
| **Fault-tolerant resilience** | Resilience4j circuit breaking and a CRC32-verified disk Write-Ahead Log (WAL) buffered **11+ MB** in representative outage runs; buffered data was delivered after recovery. | Confirms the circuit opens and the WAL grows during the outage, then checks that the WAL drains, the cloud batch count does not decrease, and checksum errors remain at zero. The script does not require an 11 MB minimum or compare exact event totals. |
| **Idempotent cloud persistence** | MySQL stores batches and readings; Redis deduplicates replays, with end-to-end CRC32 checksum verification. | Checks that cloud persistence does not report checksum errors during the recovery run. |

## Quick Start — Run in 2 Minutes

### Prerequisites

- Docker Desktop with Docker Compose
- Git

### Start the stack

From the repository root, build and start all **7 containers**:

```powershell
docker compose up --build -d
```

Open the dashboard at [http://localhost:5173](http://localhost:5173). To run the automated end-to-end outage and recovery test while the stack is running:

```powershell
.\scripts\verify-e2e.ps1
```

Stop the stack cleanly when finished:

```powershell
docker compose down
```

The first build may take longer depending on image downloads and your machine.

## Dashboard Walkthrough

The dashboard offers three one-click **Demo Scenarios**:

1. **Normal Operation** — Restores the standard sensor settings and cloud connection. Watch readings flow through the pipeline, noise filtering, and bandwidth savings.
2. **Sudden Equipment Spike** — Sends a burst of anomalous readings. Look for red alert points in the sensor chart and new entries in Recent Anomalies; important spikes bypass routine noise filtering.
3. **Simulate Internet Outage** — Pauses the cloud connection. Watch the outage banner and local backup status as readings are buffered, then automatically synced after reconnecting.

The savings funnel shows how the edge filter and gateway compression reduce the data sent compared with the original sensor output. The charts and recent-batch audit update as live data arrives.

## Repository Structure

```text
streamforge/
├── pipeline-proto/          Shared Protobuf message definitions
├── pipeline-common/          Shared pipeline utilities and contracts
├── edge-node/                Sensor simulator, filtering, and control API
├── fog-gateway/              MQTT batching, compression, circuit breaker, and WAL
├── cloud-ingest/             gRPC ingestion, persistence, and cloud APIs
├── telemetry-dashboard/      React live dashboard and demo controls
├── scripts/                  End-to-end verification scripts
├── mosquitto/                MQTT broker configuration
├── docker-compose.yml        Local seven-container stack
└── pom.xml                   Maven multi-module build
```
