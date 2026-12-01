import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  Activity,
  ArrowRight,
  Gauge,
  Radio,
  Server,
  ShieldCheck,
  Waves,
  Zap,
} from 'lucide-react'
import { API, getJson, postJson } from './api'

type EdgeStats = {
  generated: number
  forwarded: number
  dropped: number
  anomaliesDetected: number
  reductionPercent: number
  activeNodeCount: number
  deadbandEpsilon: number
  emitIntervalMs: number
}

type FogStats = {
  ingressRateEventsPerSec: number
  batchesForwarded: number
  rawBytes: number
  compressedBytes: number
  bytesSaved: number
  activeEncodingCompression: string
  circuitBreakerState: string
  pendingWalSegmentCount: number
  pendingWalBytes: number
  ingesionQueueSize?: number
}

type CloudStats = {
  batchesIngested: number
  sensorEventsPersisted: number
  duplicateBatchesReplayed: number
  checksumErrors: number
  rawBytes: number
  compressedBytes: number
  recentBatches?: Batch[]
}

type Reading = {
  id?: number
  batchId?: string
  nodeId: string
  sensorType: string
  readingValue: number
  anomaly: boolean
  timestampMs: number
}

type Batch = {
  batchId: string
  gatewayId?: string
  encodingType: string
  encoding?: string
  compressionType: string
  compression?: string
  eventCount: number
  events?: number
  uncompressedBytes?: number
  rawBytes?: number
  compressedBytes: number
  crc32Checksum?: number
}

type TierStatus = 'LIVE' | 'OFFLINE'
type DemoScenario = 'normal' | 'spike' | 'outage'

const demoScenarios: Record<DemoScenario, { label: string; explanation: string }> = {
  normal: {
    label: '1. Normal Operation',
    explanation: 'Watch routine readings flow through the noise filter and arrive at the cloud with less data to send.',
  },
  spike: {
    label: '2. Sudden Equipment Spike',
    explanation: 'A burst of unusual sensor readings is being sent through the filter immediately. Watch for red alert points in the sensor chart and recent anomalies.',
  },
  outage: {
    label: '3. Simulate Internet Outage',
    explanation: 'The cloud link is paused. New readings remain safely queued on the local gateway and will sync when the connection returns.',
  },
}

const number = (value?: number, digits = 0) =>
  (value ?? 0).toLocaleString(undefined, { maximumFractionDigits: digits })

function StatusBadge({ label, status }: { label: string; status: TierStatus }) {
  return (
    <div className="status-badge">
      <span className={status === 'LIVE' ? 'live-dot' : 'offline-dot'} />
      <b>{label}</b>
      <span>{status === 'LIVE' ? 'Running' : 'Waiting for connection'}</span>
    </div>
  )
}

function KpiCard({
  title,
  value,
  secondaryValue,
  detail,
  visual,
  icon,
  accent = 'teal',
}: {
  title: string
  value: string
  secondaryValue?: string
  detail: string
  visual?: React.ReactNode
  icon: React.ReactNode
  accent?: 'teal' | 'amber' | 'rose'
}) {
  return (
    <article className={`kpi-card ${accent}`}>
      <div className="kpi-head">
        <span>{title}</span>
        <div className="kpi-icon">{icon}</div>
      </div>
      <div className="kpi-value-row">
        <strong>{value}</strong>
        {secondaryValue && <span>{secondaryValue}</span>}
      </div>
      <p>{detail}</p>
      {visual}
    </article>
  )
}

function ProgressBar({ label, value, width, tone = 'teal' }: { label: string; value: string; width: number; tone?: 'teal' | 'slate' }) {
  return (
    <div className="progress-row">
      <div><span>{label}</span><b>{value}</b></div>
      <div className="progress-track"><span className={`progress-fill ${tone}`} style={{ width: `${Math.min(100, Math.max(0, width))}%` }} /></div>
    </div>
  )
}

function CloudSafetySteps({ outageActive }: { outageActive: boolean }) {
  const steps = outageActive
    ? ['Saved locally', 'Waiting to reconnect', 'Auto-sync next']
    : ['Local backup ready', 'Cloud connected', 'Auto-sync ready']

  return (
    <div className={`safety-steps ${outageActive ? 'is-outage' : ''}`}>
      {steps.map((step, index) => (
        <div className="safety-step" key={step}>
          <span>{index + 1}</span>
          <b>{step}</b>
        </div>
      ))}
    </div>
  )
}

function packingMethod(method?: string) {
  if (!method) return '—'
  const normalized = method.toUpperCase()
  if (normalized.includes('ZSTD')) return 'Max Savings (ZSTD)'
  if (normalized.includes('LZ4')) return 'Fast (LZ4)'
  if (normalized.includes('GZIP')) return 'Standard (GZIP)'
  if (normalized.includes('NONE') || normalized.includes('RAW')) return 'None (Uncompressed)'
  if (normalized.includes('AUTO')) return 'Smart Auto (Recommended)'
  return method || '—'
}

function App() {
  const [edge, setEdge] = useState<EdgeStats | null>(null)
  const [fog, setFog] = useState<FogStats | null>(null)
  const [cloud, setCloud] = useState<CloudStats | null>(null)
  const [readings, setReadings] = useState<Reading[]>([])
  const [statuses, setStatuses] = useState<Record<'edge' | 'fog' | 'cloud', TierStatus>>({
    edge: 'OFFLINE',
    fog: 'OFFLINE',
    cloud: 'OFFLINE',
  })
  const [bandwidthHistory, setBandwidthHistory] = useState<Array<{ time: string; raw: number; compressed: number }>>([])
  const [nodeCount, setNodeCount] = useState(10)
  const [emitInterval, setEmitInterval] = useState(500)
  const [epsilon, setEpsilon] = useState(0.15)
  const [codec, setCodec] = useState('AUTO')
  const [failMode, setFailMode] = useState(false)
  const [latency, setLatency] = useState(0)
  const [demoScenario, setDemoScenario] = useState<DemoScenario | null>(null)
  const [demoError, setDemoError] = useState('')
  const [demoLoading, setDemoLoading] = useState(false)
  const lastBandRef = useRef({ raw: 0, compressed: 0 })

  useEffect(() => {
    let active = true

    const poll = async () => {
      const edgeTask = getJson<EdgeStats>(API.edge, '/api/edge/stats')
        .then((value) => { if (active) { setEdge(value); setStatuses((s) => ({ ...s, edge: 'LIVE' })) } })
        .catch(() => { if (active) setStatuses((s) => ({ ...s, edge: 'OFFLINE' })) })
      const fogTask = getJson<FogStats>(API.fog, '/api/fog/stats')
        .then((value) => { if (active) { setFog(value); setStatuses((s) => ({ ...s, fog: 'LIVE' })) } })
        .catch(() => { if (active) setStatuses((s) => ({ ...s, fog: 'OFFLINE' })) })
      const cloudTask = getJson<CloudStats>(API.cloud, '/api/cloud/stats')
        .then((value) => { if (active) { setCloud(value); setStatuses((s) => ({ ...s, cloud: 'LIVE' })) } })
        .catch(() => { if (active) setStatuses((s) => ({ ...s, cloud: 'OFFLINE' })) })
      const readingsTask = getJson<Reading[]>(API.cloud, '/api/cloud/readings/recent?limit=120')
        .then((value) => { if (active) setReadings(Array.isArray(value) ? value : []) })
        .catch(() => undefined)
      await Promise.all([edgeTask, fogTask, cloudTask, readingsTask])
    }

    poll()
    const timer = window.setInterval(poll, 1500)
    return () => { active = false; window.clearInterval(timer) }
  }, [])

  useEffect(() => {
    let source: EventSource | null = null
    let reconnect: number | null = null
    const connect = () => {
      source = new EventSource(`${API.cloud}/api/cloud/stream`)
      source.addEventListener('pipeline', (event) => {
        const snapshot = JSON.parse((event as MessageEvent).data) as CloudStats & { recentBatches?: Batch[] }
        setCloud((previous) => ({ ...previous, ...snapshot }))
      })
      source.onerror = () => {
        source?.close()
        reconnect = window.setTimeout(connect, 3000)
      }
    }
    connect()
    return () => { source?.close(); if (reconnect) window.clearTimeout(reconnect) }
  }, [])

  useEffect(() => {
    const raw = fog?.rawBytes ?? cloud?.rawBytes ?? 0
    const compressed = fog?.compressedBytes ?? cloud?.compressedBytes ?? 0
    if (raw === lastBandRef.current.raw && compressed === lastBandRef.current.compressed) return
    lastBandRef.current = { raw, compressed }
    const point = {
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      raw: Math.round(raw / 1024),
      compressed: Math.round(compressed / 1024),
    }
    setBandwidthHistory((history) => [...history, point].slice(-24))
  }, [fog, cloud])

  const telemetry = useMemo(() => {
    const latest = [...readings].reverse().slice(-80)
    const points = new Map<number, Record<string, number | string | boolean>>()
    latest.forEach((reading) => {
      const key = reading.timestampMs
      const point = points.get(key) ?? { time: new Date(key).toLocaleTimeString([], { hour12: false }) }
      point[reading.sensorType] = reading.readingValue
      if (reading.anomaly) point[`${reading.sensorType}_anomaly`] = reading.readingValue
      points.set(key, point)
    })
    return [...points.values()]
  }, [readings])

  const batches = cloud?.recentBatches ?? []
  const anomalies = readings.filter((reading) => reading.anomaly).slice(-8).reverse()
  const edgeReduction = edge?.reductionPercent ?? 0
  const compressionRatio = fog?.compressedBytes && (fog.rawBytes ?? 0) > 0
    ? (fog.rawBytes ?? 0) / fog.compressedBytes
    : 1
  const bandwidthSaved = (1 - 1 / compressionRatio) * 100
  const edgeRetainedPercent = Math.min(100, Math.max(0, 100 - edgeReduction))
  const compressionRetainedPercent = Math.min(100, Math.max(0, 100 / compressionRatio))
  const finalBandwidthPercent = edgeRetainedPercent * compressionRetainedPercent / 100
  const totalBandwidthSaved = 100 - finalBandwidthPercent
  const circuitState = fog?.circuitBreakerState ?? 'UNKNOWN'
  const crcHealthy = (cloud?.checksumErrors ?? 0) === 0
  const connectionValue = circuitState === 'CLOSED'
    ? 'Connected'
    : circuitState === 'OPEN'
      ? 'Outage — Saving Locally'
      : 'Checking connection'
  const outageActive = failMode || circuitState === 'OPEN'

  const updateEdge = async (partial: Record<string, number | boolean>) =>
    postJson<EdgeStats>(API.edge, '/api/edge/control', partial)

  const edgeControl = async (partial: Record<string, number | boolean>) => {
    try {
      const value = await updateEdge(partial)
      setEdge(value)
    } catch { /* status polling exposes service availability */ }
  }

  const setCompression = async (mode: string) => {
    setCodec(mode)
    try { await postJson(API.fog, '/api/fog/compression-override', { mode }) }
    catch { /* status polling exposes service availability */ }
  }

  const updateChaos = async (partial: { failMode?: boolean; latencyMs?: number }) => {
    try { await postJson(API.cloud, '/api/cloud/chaos', partial) }
    catch { /* status polling exposes service availability */ }
  }

  const runDemoScenario = async (scenario: DemoScenario) => {
    const config = {
      nodeCount: 10,
      emitIntervalMs: 500,
      deadbandEpsilon: 0.15,
    }
    const outage = scenario === 'outage'
    setDemoScenario(scenario)
    setDemoError('')
    setDemoLoading(true)
    setNodeCount(config.nodeCount)
    setEmitInterval(config.emitIntervalMs)
    setEpsilon(config.deadbandEpsilon)
    setFailMode(outage)
    setLatency(0)

    try {
      const edgeRequest = {
        ...config,
        ...(scenario === 'spike' ? { anomalyBurst: true, anomalyBurstCount: 20 } : {}),
      }
      const [edgeValue] = await Promise.all([
        postJson<EdgeStats>(API.edge, '/api/edge/control', edgeRequest),
        postJson(API.cloud, '/api/cloud/chaos', { failMode: outage, latencyMs: 0 }),
      ])
      setEdge(edgeValue)
    } catch {
      setDemoError('Could not apply the scenario. Check that the sensor and cloud services are running, then try again.')
    } finally {
      setDemoLoading(false)
    }
  }

  return (
    <main className="console">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><Waves size={20} /></div>
          <div><b>STREAMFORGE</b><span>Telemetry Operations</span></div>
        </div>
        <div className="status-list">
          <StatusBadge label="Sensors" status={statuses.edge} />
          <StatusBadge label="Gateway" status={statuses.fog} />
          <StatusBadge label="Cloud" status={statuses.cloud} />
        </div>
      </header>

      <section className="dashboard-intro">
        <h1>Telemetry pipeline</h1>
        <p>Real-time sensor filtering, data compression, and zero-loss cloud backup</p>
      </section>

      <section className="panel demo-panel" aria-label="Demo scenarios">
        <div className="demo-heading">
          <div><h2>Demo Scenarios</h2><p>Choose an example to see how the pipeline responds.</p></div>
          {demoLoading && <span className="demo-status">Setting up scenario…</span>}
        </div>
        <div className="demo-buttons">
          {(Object.keys(demoScenarios) as DemoScenario[]).map((scenario) => (
            <button
              key={scenario}
              className={demoScenario === scenario ? 'active' : ''}
              aria-pressed={demoScenario === scenario}
              disabled={demoLoading}
              onClick={() => runDemoScenario(scenario)}
            >
              {demoScenarios[scenario].label}
            </button>
          ))}
        </div>
        {demoScenario && !demoError && (
          <p className="scenario-explanation" role="status">{demoScenarios[demoScenario].explanation}</p>
        )}
        {demoError && <p className="scenario-error" role="alert">{demoError}</p>}
      </section>

      <section className="panel savings-funnel" aria-label="Data savings funnel">
        <div className="funnel-heading">
          <div><h2>Data Savings Funnel</h2><p>See how much of the original sensor data needs to travel to the cloud.</p></div>
          <div className="total-savings"><span>Total Bandwidth Saved</span><strong>{totalBandwidthSaved.toFixed(0)}%</strong></div>
        </div>
        <div className="funnel-stages">
          <div className="funnel-stage">
            <div className="funnel-stage-heading"><span>Raw Sensor Output</span><strong>100%</strong></div>
            <div className="funnel-track"><span style={{ width: '100%' }} /></div>
            <small>All readings before filtering</small>
          </div>
          <ArrowRight className="funnel-arrow" size={18} />
          <div className="funnel-stage">
            <div className="funnel-stage-heading"><span>After Edge Noise Filter</span><strong>{edgeRetainedPercent.toFixed(0)}%</strong></div>
            <div className="funnel-track"><span style={{ width: `${edgeRetainedPercent}%` }} /></div>
            <small>{number(edge?.dropped)} routine readings removed</small>
          </div>
          <ArrowRight className="funnel-arrow" size={18} />
          <div className="funnel-stage">
            <div className="funnel-stage-heading"><span>After Gateway Compression</span><strong>{finalBandwidthPercent.toFixed(0)}%</strong></div>
            <div className="funnel-track"><span style={{ width: `${finalBandwidthPercent}%` }} /></div>
            <small>{bandwidthSaved.toFixed(0)}% smaller than filtered data</small>
          </div>
          <ArrowRight className="funnel-arrow" size={18} />
          <div className="funnel-stage final-stage">
            <div className="funnel-stage-heading"><span>Final Cloud Bandwidth Used</span><strong>{finalBandwidthPercent.toFixed(0)}%</strong></div>
            <div className="funnel-track"><span style={{ width: `${finalBandwidthPercent}%` }} /></div>
            <small>Compared with the original sensor output</small>
          </div>
        </div>
      </section>

      <section className="pipeline-strip">
        <div className="pipeline-node"><Radio size={16} /><span>1. Factory Sensors (Edge)</span><b>{number(edge?.generated)} readings · {number(edge?.activeNodeCount ?? nodeCount)} sensors</b></div>
        <ArrowRight className="flow-arrow" size={18} />
        <div className="pipeline-node"><Server size={16} /><span>2. Local Smart Gateway (Fog)</span><b>{number(fog?.batchesForwarded)} batches · {number(fog?.bytesSaved)} bytes saved</b></div>
        <ArrowRight className="flow-arrow" size={18} />
        <div className="pipeline-node"><ShieldCheck size={16} /><span>3. Central Database (Cloud)</span><b>{number(cloud?.sensorEventsPersisted)} readings stored</b></div>
      </section>

      <section className="kpi-grid">
        <KpiCard
          title="Noise Filtered at Source"
          value={`${edgeReduction.toFixed(1)}%`}
          detail={`Filters routine sensor chatter while important changes continue through. ${number(edge?.dropped)} readings removed so far.`}
          visual={<ProgressBar label="Readings passed to gateway" value={`${edgeRetainedPercent.toFixed(0)}%`} width={edgeRetainedPercent} />}
          icon={<Gauge size={17} />}
        />
        <KpiCard
          title="Bandwidth Saved"
          value={`${bandwidthSaved.toFixed(0)}% saved`}
          secondaryValue={`${compressionRatio.toFixed(2)}x smaller`}
          detail="Smaller batches mean less data sent across the internet."
          visual={<div className="comparison-bars">
            <ProgressBar label="Original size" value="100%" width={100} tone="slate" />
            <ProgressBar label="Sent to cloud" value={`${compressionRetainedPercent.toFixed(0)}%`} width={compressionRetainedPercent} />
          </div>}
          icon={<Activity size={17} />}
        />
        <KpiCard
          title="Cloud Connection & Safety Net"
          value={connectionValue}
          detail={outageActive
            ? `${number((fog?.pendingWalBytes ?? 0) / (1024 * 1024), 2)} MB is safely queued until the cloud returns.`
            : 'Local backup is ready if the internet connection drops.'}
          visual={<CloudSafetySteps outageActive={outageActive} />}
          icon={<Zap size={17} />}
          accent={circuitState === 'OPEN' ? 'amber' : 'teal'}
        />
        <KpiCard
          title="Safely Stored in Cloud"
          value={number(cloud?.sensorEventsPersisted)}
          detail={cloud
            ? `${number(cloud.sensorEventsPersisted)} readings are stored in the cloud. ${crcHealthy ? 'No data integrity problems detected.' : `${number(cloud.checksumErrors)} integrity problems detected.`}`
            : 'Cloud storage is waiting for its first update.'}
          visual={<div className={`integrity-progress ${crcHealthy && cloud ? 'verified' : 'needs-review'}`}>
            <span />
            <b>{cloud ? (crcHealthy ? 'Data checks passing' : 'Data checks need review') : 'Checking incoming data'}</b>
          </div>}
          icon={<Server size={17} />}
        />
      </section>

      {outageActive && (
        <aside className="outage-banner" role="status">
          <strong>Cloud connection paused for testing.</strong>
          <span>New data is being buffered safely to disk and will automatically sync when the connection is restored.</span>
        </aside>
      )}

      <section className="chart-grid">
        <article className="panel">
          <div className="panel-head"><div><span>Bandwidth Efficiency</span><b>Original data vs. data sent to the cloud</b></div><em>LIVE</em></div>
          <div className="chart">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={bandwidthHistory} margin={{ top: 12, right: 10, bottom: 22, left: 10 }}>
                <defs>
                  <linearGradient id="compressed" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#0D9488" stopOpacity={0.24}/><stop offset="95%" stopColor="#0D9488" stopOpacity={0}/></linearGradient>
                </defs>
                <CartesianGrid stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="time" tick={{ fill: '#64748B', fontSize: 10 }} tickLine={false} axisLine={false} label={{ value: 'Time', position: 'insideBottom', offset: -14, fill: '#475569', fontSize: 10 }} />
                <YAxis tick={{ fill: '#64748B', fontSize: 10 }} tickLine={false} axisLine={false} label={{ value: 'Data (KB)', angle: -90, position: 'insideLeft', fill: '#475569', fontSize: 10 }} />
                <Tooltip contentStyle={{ background: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: 8, color: '#0F172A' }} />
                <Area type="monotone" dataKey="raw" name="Original data (KB)" stroke="#94A3B8" fill="transparent" strokeWidth={2} />
                <Area type="monotone" dataKey="compressed" name="Sent after compression (KB)" stroke="#0D9488" fill="url(#compressed)" strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <p className="chart-takeaway">Lower teal line = bandwidth saved on every batch.</p>
        </article>

        <article className="panel">
          <div className="panel-head"><div><span>Sensor Telemetry</span><b>Temperature · vibration · pressure</b></div><em>ANOMALY STREAM</em></div>
          <div className="chart">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={telemetry} margin={{ top: 12, right: 10, bottom: 22, left: 28 }}>
                <CartesianGrid stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="time" tick={{ fill: '#64748B', fontSize: 10 }} tickLine={false} axisLine={false} label={{ value: 'Time', position: 'insideBottom', offset: -14, fill: '#475569', fontSize: 10 }} />
                <YAxis tick={{ fill: '#64748B', fontSize: 10 }} tickLine={false} axisLine={false} label={{ value: 'Sensor reading', angle: -90, position: 'insideLeft', fill: '#475569', fontSize: 10 }} />
                <Tooltip contentStyle={{ background: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: 8, color: '#0F172A' }} />
                <Line type="monotone" dataKey="temperature" stroke="#0D9488" dot={false} strokeWidth={2} />
                <Line type="monotone" dataKey="vibration" stroke="#D97706" dot={false} strokeWidth={2} />
                <Line type="monotone" dataKey="pressure" stroke="#64748B" dot={false} strokeWidth={2} />
                {telemetry.filter((p) => p.temperature_anomaly !== undefined).map((p, i) => (
                  <ReferenceDot key={`temp-${i}`} x={p.time as string} y={p.temperature_anomaly as number} r={4} fill="#DC2626" stroke="#FFFFFF" />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="chart-takeaway">Flat lines = normal operation; sharp spikes = immediate alerts.</p>
        </article>
      </section>

      <section className="control-grid">
        <article className="panel control-panel">
          <div className="panel-head"><div><span>Sensor Fleet Controls</span><b>Adjust the live sensor stream</b></div></div>
          <label>Number of sensors <b>{nodeCount}</b><input type="range" min="1" max="50" value={nodeCount} onChange={(e) => setNodeCount(Number(e.target.value))} onMouseUp={() => edgeControl({ nodeCount })} /></label>
          <label>Reading frequency <b>{emitInterval} ms</b><input type="range" min="100" max="2000" step="50" value={emitInterval} onChange={(e) => setEmitInterval(Number(e.target.value))} onMouseUp={() => edgeControl({ emitIntervalMs: emitInterval })} /></label>
          <label className="helper-label"><span>Noise Filter Sensitivity<small>Ignores small, normal fluctuations</small></span><b>{epsilon.toFixed(2)}</b><input type="range" min="0" max="1" step="0.01" value={epsilon} onChange={(e) => setEpsilon(Number(e.target.value))} onMouseUp={() => edgeControl({ deadbandEpsilon: epsilon })} /></label>
          <button className="danger-button" onClick={() => edgeControl({ anomalyBurst: true, anomalyBurstCount: 20 })}>Simulate Sudden Sensor Spike</button>
        </article>

        <article className="panel control-panel">
          <div className="panel-head"><div><span>Compression Mode</span><b>Choose how readings are packed</b></div></div>
          <div className="codec-buttons">
            {['AUTO', 'RAW_NONE', 'LZ4', 'ZSTD', 'GZIP'].map((mode) => (
              <button key={mode} className={codec === mode ? 'selected' : ''} onClick={() => setCompression(mode)}>{packingMethod(mode)}</button>
            ))}
          </div>
        </article>

        <article className="panel control-panel">
          <div className="panel-head"><div><span>Outage &amp; Resilience Test</span><b>Check that no readings are lost</b></div></div>
          <label className="toggle-row">Disconnect Cloud (Test Zero-Loss Backup)
            <button className={`switch ${failMode ? 'on' : ''}`} aria-label="Toggle cloud outage" onClick={() => { const next = !failMode; setFailMode(next); updateChaos({ failMode: next }) }}><span /></button>
          </label>
          <label>Connection delay <b>{latency} ms</b><input type="range" min="0" max="3000" step="50" value={latency} onChange={(e) => setLatency(Number(e.target.value))} onMouseUp={() => updateChaos({ latencyMs: latency })} /></label>
          {outageActive && <p className="control-callout">Data is safely queued on the local backup disk and will auto-sync on reconnect.</p>}
        </article>
      </section>

      <section className="panel table-panel">
        <div className="panel-head"><div><span>Recent Batches &amp; Audit</span><b>Recent readings received and checked</b></div></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Batch ID</th><th>Packing Method</th><th>Readings</th><th>Data Reduction</th><th>Integrity</th></tr></thead>
            <tbody>
              {batches.slice(0, 8).map((batch) => {
                const raw = batch.uncompressedBytes ?? batch.rawBytes ?? 0
                const savedPercent = raw > 0 ? Math.round((1 - batch.compressedBytes / raw) * 100) : null
                return (
                  <tr key={batch.batchId}>
                    <td>{batch.batchId?.slice(0, 8) ?? '—'}</td>
                    <td>{packingMethod(batch.compressionType ?? batch.compression)}</td>
                    <td>{number(batch.eventCount ?? batch.events)}</td>
                    <td className="reduction-cell">
                      <span>{number(raw)} B → {number(batch.compressedBytes)} B</span>
                      {savedPercent !== null && <span className={`saved-pill ${savedPercent >= 0 ? '' : 'expanded'}`}>{savedPercent >= 0 ? `${savedPercent}% saved` : `${Math.abs(savedPercent)}% larger`}</span>}
                    </td>
                    <td><span className={`integrity-pill ${crcHealthy ? 'valid' : 'invalid'}`}>{crcHealthy ? 'Verified' : 'Review'}</span></td>
                  </tr>
                )
              })}
              {batches.length === 0 && <tr><td colSpan={5} className="empty">Waiting for cloud batches…</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="anomaly-list">
          <b>Recent Anomalies</b>
          {anomalies.length ? anomalies.map((reading, index) => (
            <span key={`${reading.timestampMs}-${index}`}><i />{reading.sensorType} · {reading.readingValue.toFixed(2)} · {new Date(reading.timestampMs).toLocaleTimeString()}</span>
          )) : <span className="muted">No flagged anomalies</span>}
        </div>
      </section>
    </main>
  )
}

export default App
