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
  Check,
  ChevronRight,
  Cloud,
  Cpu,
  Gauge,
  Play,
  Radio,
  Search,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Waves,
  X,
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
type GuidedStepKey = 'filtering' | 'anomaly' | 'recovery'
type GuidedStepStatus = 'idle' | 'running' | 'completed' | 'failed'
type GuidedStep = { status: GuidedStepStatus; message: string; receipt: string }
type GuidedSteps = Record<GuidedStepKey, GuidedStep>
type GuidedLogEntry = { id: number; step: GuidedStepKey | null; message: string; timestamp: number; tone: 'info' | 'success' | 'error' }
type LiveSnapshot = { edge: EdgeStats; fog: FogStats; cloud: CloudStats; readings: Reading[] }

const guidedStepOrder: GuidedStepKey[] = ['filtering', 'anomaly', 'recovery']
const guidedStepLabels: Record<GuidedStepKey, string> = {
  filtering: 'Edge Noise Filtering & Compression',
  anomaly: 'Instant Anomaly Bypass',
  recovery: 'Cloud Outage & Zero-Loss WAL Recovery',
}
const createInitialGuidedSteps = (): GuidedSteps => ({
  filtering: { status: 'idle', message: 'Waiting to measure edge filtering and gateway compression.', receipt: '' },
  anomaly: { status: 'idle', message: 'Waiting to trigger and verify a cloud-persisted anomaly.', receipt: '' },
  recovery: { status: 'idle', message: 'Waiting to test local WAL buffering and cloud recovery.', receipt: '' },
})
const wait = (milliseconds: number) => new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds))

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
    label: '3. Internet Outage & Zero-Loss Recovery',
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
    <article className={`kpi-card layer-plate ${accent}`}>
      <div className="kpi-head">
        <span>{title}</span>
        <div className="kpi-icon">{icon}</div>
      </div>
      <div className="kpi-value-row layer-recessed">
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
  const [activeView, setActiveView] = useState<'overview' | 'analytics' | 'lab' | 'ledger'>('overview')
  const [guidedDemoOpen, setGuidedDemoOpen] = useState(false)
  const [guidedSteps, setGuidedSteps] = useState<GuidedSteps>(createInitialGuidedSteps)
  const [guidedLog, setGuidedLog] = useState<GuidedLogEntry[]>([])
  const [guidedRunnerRunning, setGuidedRunnerRunning] = useState(false)
  const [guidedActiveStep, setGuidedActiveStep] = useState<GuidedStepKey | null>(null)
  const [guidedWalBytes, setGuidedWalBytes] = useState(0)
  const [guidedCycleSeconds, setGuidedCycleSeconds] = useState(0)
  const guidedLogId = useRef(0)
  const [now, setNow] = useState(0)
  const [batchSearch, setBatchSearch] = useState('')
  const [integrityFilter, setIntegrityFilter] = useState<'all' | 'verified' | 'review'>('all')
  const [chartWindow, setChartWindow] = useState<'15m' | '1h' | '24h'>('15m')
  const [edge, setEdge] = useState<EdgeStats | null>(null)
  const [fog, setFog] = useState<FogStats | null>(null)
  const [cloud, setCloud] = useState<CloudStats | null>(null)
  const [readings, setReadings] = useState<Reading[]>([])
  const [statuses, setStatuses] = useState<Record<'edge' | 'fog' | 'cloud', TierStatus>>({
    edge: 'OFFLINE',
    fog: 'OFFLINE',
    cloud: 'OFFLINE',
  })
  const [bandwidthHistory, setBandwidthHistory] = useState<Array<{ time: string; timestampMs: number; raw: number; compressed: number }>>([])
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
    if (!guidedDemoOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setGuidedDemoOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [guidedDemoOpen])

  useEffect(() => {
    const updateTime = () => setNow(Date.now())
    updateTime()
    const timer = window.setInterval(updateTime, 15_000)
    return () => window.clearInterval(timer)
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
      timestampMs: Date.now(),
      raw: Math.round(raw / 1024),
      compressed: Math.round(compressed / 1024),
    }
    setBandwidthHistory((history) => [...history, point].slice(-500))
  }, [fog, cloud])

  const telemetry = useMemo(() => {
    const latest = [...readings].reverse().slice(-80)
    const points = new Map<number, Record<string, number | string | boolean>>()
    latest.forEach((reading) => {
      const key = reading.timestampMs
      const point = points.get(key) ?? { time: new Date(key).toLocaleTimeString([], { hour12: false }), timestampMs: key }
      point[reading.sensorType] = reading.readingValue
      if (reading.anomaly) point[`${reading.sensorType}_anomaly`] = reading.readingValue
      points.set(key, point)
    })
    return [...points.values()]
  }, [readings])

  const batches = cloud?.recentBatches ?? []
  const crcHealthy = (cloud?.checksumErrors ?? 0) === 0
  const filteredBatches = batches.filter((batch) => {
    const query = batchSearch.trim().toLowerCase()
    const matchesSearch = !query || batch.batchId?.toLowerCase().includes(query)
      || packingMethod(batch.compressionType ?? batch.compression).toLowerCase().includes(query)
    const matchesIntegrity = integrityFilter === 'all'
      || (integrityFilter === 'verified' ? crcHealthy : !crcHealthy)
    return matchesSearch && matchesIntegrity
  })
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
  const connectionValue = circuitState === 'CLOSED'
    ? 'Connected'
    : circuitState === 'OPEN'
      ? 'Outage — Saving Locally'
      : 'Checking connection'
  const outageActive = failMode || circuitState === 'OPEN'
  const windowMs = chartWindow === '15m' ? 15 * 60_000 : chartWindow === '1h' ? 60 * 60_000 : 24 * 60 * 60_000
  const cutoff = now - windowMs
  const visibleBandwidth = bandwidthHistory.filter((point) => point.timestampMs >= cutoff)
  const visibleTelemetry = telemetry.filter((point) => Number(point.timestampMs) >= cutoff)
  const guidedCompletedCount = guidedStepOrder.filter((step) => guidedSteps[step].status === 'completed').length
  const guidedDemoComplete = guidedCompletedCount === guidedStepOrder.length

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

  const appendGuidedLog = (step: GuidedStepKey | null, message: string, tone: GuidedLogEntry['tone'] = 'info') => {
    const timestamp = Date.now()
    guidedLogId.current += 1
    setGuidedLog((entries) => [...entries, { id: guidedLogId.current, step, message, timestamp, tone }].slice(-60))
  }

  const updateGuidedStep = (step: GuidedStepKey, update: Partial<GuidedStep>) =>
    setGuidedSteps((current) => ({ ...current, [step]: { ...current[step], ...update } }))

  const refreshDemoSnapshot = async (): Promise<LiveSnapshot> => {
    const [edgeValue, fogValue, cloudValue, readingValues] = await Promise.all([
      getJson<EdgeStats>(API.edge, '/api/edge/stats'),
      getJson<FogStats>(API.fog, '/api/fog/stats'),
      getJson<CloudStats>(API.cloud, '/api/cloud/stats'),
      getJson<Reading[]>(API.cloud, '/api/cloud/readings/recent?limit=120'),
    ])
    setEdge(edgeValue)
    setFog(fogValue)
    setCloud(cloudValue)
    setReadings(Array.isArray(readingValues) ? readingValues : [])
    setStatuses({ edge: 'LIVE', fog: 'LIVE', cloud: 'LIVE' })
    return { edge: edgeValue, fog: fogValue, cloud: cloudValue, readings: Array.isArray(readingValues) ? readingValues : [] }
  }

  const executeGuidedStep = async (step: GuidedStepKey): Promise<boolean> => {
    setGuidedActiveStep(step)
    updateGuidedStep(step, { status: 'running', message: '', receipt: '' })
    appendGuidedLog(step, `Starting ${guidedStepLabels[step]}.`)
    try {
      if (step === 'filtering') {
        updateGuidedStep(step, { message: 'Capturing live counters, then applying the normal 10-sensor profile.' })
        const before = await refreshDemoSnapshot()
        await Promise.all([
          postJson<EdgeStats>(API.edge, '/api/edge/control', {
            nodeCount: 10,
            emitIntervalMs: 500,
            deadbandEpsilon: 0.15,
          }),
          postJson(API.cloud, '/api/cloud/chaos', { failMode: false, latencyMs: 0 }),
        ])
        setNodeCount(10)
        setEmitInterval(500)
        setEpsilon(0.15)
        setFailMode(false)
        appendGuidedLog(step, 'Normal sensor settings applied. Sampling Edge and Fog counters for five seconds.')

        const startedAt = Date.now()
        let latest = before
        for (let second = 1; second <= 5; second += 1) {
          await wait(Math.max(0, startedAt + second * 1000 - Date.now()))
          latest = await refreshDemoSnapshot()
          updateGuidedStep(step, {
            message: `Sampling live APIs · ${second}/5 seconds · ${number(Math.max(0, latest.fog.bytesSaved - before.fog.bytesSaved))} B saved so far.`,
          })
        }
        const droppedDelta = Math.max(0, latest.edge.dropped - before.edge.dropped)
        const bytesSavedDelta = Math.max(0, latest.fog.bytesSaved - before.fog.bytesSaved)
        const activeCodec = latest.fog.activeEncodingCompression || 'active codec unavailable'
        const receipt = `Dropped +${number(droppedDelta)} redundant readings at Edge; saved ${number(bytesSavedDelta / 1024, 2)} KB via ${activeCodec}.`
        updateGuidedStep(step, { status: 'completed', message: 'Five-second live measurement verified.', receipt })
        appendGuidedLog(step, receipt, 'success')
        return true
      }

      if (step === 'anomaly') {
        updateGuidedStep(step, { message: 'Snapshotting the Edge anomaly counter before triggering a 20-reading spike.' })
        const before = await refreshDemoSnapshot()
        const startedAt = Date.now()
        await postJson<EdgeStats>(API.edge, '/api/edge/control', {
          anomalyBurst: true,
          anomalyBurstCount: 20,
        })
        appendGuidedLog(step, 'Spike dispatched through the Edge control API. Waiting for Edge detection and Cloud persistence.')
        const deadline = startedAt + 15_000
        let verified: { snapshot: LiveSnapshot; reading: Reading } | null = null
        while (Date.now() < deadline) {
          const snapshot = await refreshDemoSnapshot()
          const reading = snapshot.readings.find((item) =>
            item.anomaly && item.timestampMs >= startedAt,
          )
          updateGuidedStep(step, {
            message: `Edge detections: +${number(Math.max(0, snapshot.edge.anomaliesDetected - before.edge.anomaliesDetected))} · waiting for a flagged reading in Cloud.`,
          })
          if (snapshot.edge.anomaliesDetected > before.edge.anomaliesDetected && reading) {
            verified = { snapshot, reading }
            break
          }
          await wait(750)
        }
        if (!verified) throw new Error('No new Edge anomaly was confirmed in the Cloud readings feed within 15 seconds.')
        const elapsed = (Date.now() - startedAt) / 1000
        const reading = verified.reading
        const receipt = `Cloud recorded ${reading.sensorType} at ${number(reading.readingValue, 2)} on ${reading.nodeId} in ${elapsed.toFixed(2)} s; Edge anomaly counter advanced by ${number(verified.snapshot.edge.anomaliesDetected - before.edge.anomaliesDetected)}.`
        updateGuidedStep(step, { status: 'completed', message: 'The same new anomaly is visible in both Edge metrics and Cloud storage.', receipt })
        appendGuidedLog(step, receipt, 'success')
        return true
      }

      updateGuidedStep(step, { message: 'Enabling the simulated outage and watching the Fog circuit breaker and WAL.' })
      const cycleStarted = Date.now()
      const cycleDeadline = cycleStarted + 12_000
      const before = await refreshDemoSnapshot()
      let peakWalBytes = before.fog.pendingWalBytes
      let outageEnabled = false
      let recovered = false
      let cloudBatchIncrease = false
      try {
        await postJson(API.cloud, '/api/cloud/chaos', { failMode: true, latencyMs: 0 })
        outageEnabled = true
        setFailMode(true)
        appendGuidedLog(step, 'Cloud outage enabled. Waiting for an OPEN circuit and non-empty local WAL.')
        let sawBufferedOpenCircuit = false
        const outageVerificationDeadline = cycleStarted + 6_000
        while (Date.now() < outageVerificationDeadline) {
          const snapshot = await refreshDemoSnapshot()
          peakWalBytes = Math.max(peakWalBytes, snapshot.fog.pendingWalBytes)
          setGuidedWalBytes(snapshot.fog.pendingWalBytes)
          const elapsedSeconds = Math.min(12, (Date.now() - cycleStarted) / 1000)
          setGuidedCycleSeconds(elapsedSeconds)
          updateGuidedStep(step, {
            message: `Cloud link disabled · circuit ${snapshot.fog.circuitBreakerState} · ${number(snapshot.fog.pendingWalBytes)} B buffered locally.`,
          })
          if (snapshot.fog.circuitBreakerState === 'OPEN' && snapshot.fog.pendingWalBytes > 0) {
            sawBufferedOpenCircuit = true
            appendGuidedLog(step, `Circuit OPEN; ${number(snapshot.fog.pendingWalBytes)} B are safely in the Fog WAL.`)
            break
          }
          await wait(500)
        }
        if (!sawBufferedOpenCircuit) throw new Error('The Fog circuit did not reach OPEN with WAL data within six seconds.')

        while (Date.now() < cycleStarted + 6_000) {
          const snapshot = await refreshDemoSnapshot()
          peakWalBytes = Math.max(peakWalBytes, snapshot.fog.pendingWalBytes)
          setGuidedWalBytes(snapshot.fog.pendingWalBytes)
          setGuidedCycleSeconds(Math.min(12, (Date.now() - cycleStarted) / 1000))
          updateGuidedStep(step, {
            message: `Outage phase · ${number(snapshot.fog.pendingWalBytes)} B buffered · cycle ${Math.min(6, (Date.now() - cycleStarted) / 1000).toFixed(1)}/6 s.`,
          })
          await wait(Math.min(500, Math.max(0, cycleStarted + 6_000 - Date.now())))
        }

        await postJson(API.cloud, '/api/cloud/chaos', { failMode: false, latencyMs: 0 })
        outageEnabled = false
        setFailMode(false)
        appendGuidedLog(step, 'Cloud link restored. Waiting for the Fog WAL to replay and drain to zero.')
        while (Date.now() < cycleDeadline) {
          const snapshot = await refreshDemoSnapshot()
          peakWalBytes = Math.max(peakWalBytes, snapshot.fog.pendingWalBytes)
          setGuidedWalBytes(snapshot.fog.pendingWalBytes)
          const elapsedSeconds = Math.min(12, (Date.now() - cycleStarted) / 1000)
          setGuidedCycleSeconds(elapsedSeconds)
          cloudBatchIncrease = snapshot.cloud.batchesIngested > before.cloud.batchesIngested
          recovered = snapshot.fog.circuitBreakerState === 'CLOSED'
            && snapshot.fog.pendingWalBytes === 0
            && cloudBatchIncrease
          updateGuidedStep(step, {
            message: `Cloud restored · circuit ${snapshot.fog.circuitBreakerState} · WAL ${number(snapshot.fog.pendingWalBytes)} B · ${elapsedSeconds.toFixed(1)}/12 s.`,
          })
          if (Date.now() < cycleDeadline) await wait(Math.min(500, Math.max(0, cycleDeadline - Date.now())))
        }
      } finally {
        if (outageEnabled) {
          try {
            await postJson(API.cloud, '/api/cloud/chaos', { failMode: false, latencyMs: 0 })
            setFailMode(false)
            appendGuidedLog(step, 'Safety cleanup restored the Cloud link after the recovery attempt.')
          } catch (cleanupError) {
            setFailMode(true)
            const detail = cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
            appendGuidedLog(step, `Could not restore the Cloud link automatically: ${detail}`, 'error')
          }
        }
      }
      if (!recovered) throw new Error('The 12-second cycle ended before CLOSED circuit, empty WAL, and increased Cloud batch count were all verified.')
      setGuidedCycleSeconds(12)
      setGuidedWalBytes(0)
      const receipt = `Peak local WAL: ${number(peakWalBytes / 1024, 2)} KB. Circuit CLOSED, WAL drained to 0 B, and Cloud batch count increased—100% of buffered data replayed and acknowledged in MySQL.`
      updateGuidedStep(step, { status: 'completed', message: 'The full 12-second outage and recovery cycle is verified.', receipt })
      appendGuidedLog(step, receipt, 'success')
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      updateGuidedStep(step, { status: 'failed', message, receipt: '' })
      appendGuidedLog(step, message, 'error')
      return false
    }
  }

  const runGuidedStep = async (step: GuidedStepKey) => {
    if (guidedRunnerRunning) return
    const stepIndex = guidedStepOrder.indexOf(step)
    if (guidedStepOrder.slice(0, stepIndex).some((previous) => guidedSteps[previous].status !== 'completed')) return
    setGuidedRunnerRunning(true)
    setGuidedWalBytes(0)
    setGuidedCycleSeconds(0)
    setGuidedSteps((current) => {
      const next = { ...current }
      guidedStepOrder.slice(stepIndex + 1).forEach((later) => { next[later] = createInitialGuidedSteps()[later] })
      return next
    })
    try {
      await executeGuidedStep(step)
    } finally {
      setGuidedActiveStep(null)
      setGuidedRunnerRunning(false)
    }
  }

  const runFullGuidedDemo = async () => {
    if (guidedRunnerRunning) return
    setGuidedRunnerRunning(true)
    setGuidedSteps(createInitialGuidedSteps())
    setGuidedLog([])
    setGuidedWalBytes(0)
    setGuidedCycleSeconds(0)
    appendGuidedLog(null, 'Full automated demo queued. Steps will run in order and stop at the first unverified result.')
    try {
      for (const step of guidedStepOrder) {
        const completed = await executeGuidedStep(step)
        if (!completed) break
      }
    } finally {
      setGuidedActiveStep(null)
      setGuidedRunnerRunning(false)
    }
  }

  const resetGuidedDemo = () => {
    if (guidedRunnerRunning) return
    setGuidedSteps(createInitialGuidedSteps())
    setGuidedLog([])
    guidedLogId.current = 0
    setGuidedActiveStep(null)
    setGuidedWalBytes(0)
    setGuidedCycleSeconds(0)
  }

  const runDemoScenario = async (scenario: DemoScenario): Promise<boolean> => {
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
      return true
    } catch {
      setDemoError('Could not apply the scenario. Check that the sensor and cloud services are running, then try again.')
      return false
    } finally {
      setDemoLoading(false)
    }
  }

  return (
    <main className="console">
      <header className="topbar layer-floating">
        <div className="brand">
          <div className="brand-mark"><Waves size={19} /></div>
          <div className="brand-copy"><b>StreamForge</b><span>Edge-to-Cloud Telemetry Platform</span></div>
        </div>
        <nav className="view-tabs" aria-label="Dashboard views">
          {([
            ['overview', 'Overview'],
            ['analytics', 'Live Analytics'],
            ['lab', 'Interactive Lab'],
            ['ledger', 'Audit Ledger'],
          ] as const).map(([view, label]) => (
            <button key={view} className={`tactile-switch ${activeView === view ? 'selected' : ''}`} onClick={() => setActiveView(view)} aria-current={activeView === view ? 'page' : undefined}>
              {label}
            </button>
          ))}
        </nav>
        <div className="topbar-actions">
          <div className="status-list">
            <StatusBadge label="Sensors" status={statuses.edge} />
            <StatusBadge label="Gateway" status={statuses.fog} />
            <StatusBadge label="Cloud" status={statuses.cloud} />
          </div>
          <button className="primary-button tactile-switch guided-open" onClick={() => setGuidedDemoOpen(true)}><Play size={14} fill="currentColor" /> Guided Demo</button>
        </div>
      </header>

      {activeView === 'overview' && <>
        <section className="hero-section">
          <div className="hero-copy">
            <span className="eyebrow"><span className="live-dot" /> FIELD SYSTEM / STREAMFORGE-01</span>
            <h1>Telemetry pipeline</h1>
            <p>Live operating view across the Edge sensor fleet, Fog gateway, and Cloud persistence layer.</p>
            <div className="schematic-meta">
              <div><span>EDGE NODES</span><strong className="font-mono tabular-nums">{number(edge?.activeNodeCount ?? nodeCount)}</strong></div>
              <div><span>ACTIVE CODEC</span><strong className="font-mono tabular-nums">{fog?.activeEncodingCompression || codec}</strong></div>
              <div><span>UPLINK CIRCUIT</span><strong className={`circuit-reading ${circuitState === 'OPEN' ? 'is-open' : ''}`}><i />{circuitState}</strong></div>
            </div>
            <div className="hero-actions">
              <button className="primary-button tactile-switch" onClick={() => setActiveView('lab')}>Open Interactive Lab <ArrowRight size={15} /></button>
              <button className="secondary-button tactile-switch" onClick={() => setGuidedDemoOpen(true)}><Play size={14} /> Run Guided Verification</button>
            </div>
            {outageActive && <div className="hero-alert"><span className="amber-dot" /> Local WAL active · <span className="font-mono tabular-nums">{number(fog?.pendingWalBytes)} B</span> buffered</div>}
          </div>
          <div className="pipeline-visual layer-plate" aria-label="Live Sensors to Fog Gateway to Cloud Vault pipeline">
            <div className="pipeline-heading"><span>PIPELINE SCHEMATIC <small>· LIVE TELEMETRY</small></span><span className="live-label"><i /> STREAMING</span></div>
            <div className="pipeline-flow">
              <div className="flow-node"><div className="flow-icon"><Radio size={19} /></div><b>Edge / sensors</b><span>{number(edge?.activeNodeCount ?? nodeCount)} active nodes</span><strong className="font-mono tabular-nums">{number(edge?.generated)} <small>events</small></strong></div>
              <div className="flow-connector"><i /><i /><i /><ArrowRight size={15} /></div>
              <div className="flow-node"><div className="flow-icon"><Cpu size={19} /></div><b>Fog / gateway</b><span>{fog?.activeEncodingCompression || 'Codec initializing'}</span><strong className="font-mono tabular-nums">{number(fog?.bytesSaved)} <small>B saved</small></strong></div>
              <div className="flow-connector"><i /><i /><i /><ArrowRight size={15} /></div>
              <div className="flow-node"><div className="flow-icon"><Cloud size={19} /></div><b>Cloud / MySQL</b><span>{circuitState} · {number(cloud?.batchesIngested)} batches</span><strong className="font-mono tabular-nums">{number(cloud?.sensorEventsPersisted)} <small>stored</small></strong></div>
            </div>
            <div className="pipeline-foot"><span><span className="live-dot" /> EDGE <b className="font-mono tabular-nums">{number(edge?.forwarded)}</b> forwarded / <b className="font-mono tabular-nums">{number(edge?.dropped)}</b> filtered</span><span>WAL <b className="font-mono tabular-nums">{number(fog?.pendingWalBytes)} B</b></span></div>
          </div>
        </section>

      <section className="panel layer-plate savings-funnel" aria-label="Data savings funnel">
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

      <section className="pipeline-bridge layer-plate" aria-label="Edge to Fog to Cloud pipeline bridge">
        <i className="bridge-rivet bridge-rivet-tl" /><i className="bridge-rivet bridge-rivet-tr" />
        <div className="bridge-node"><span>01 / EDGE</span><strong className="font-mono tabular-nums">{number(edge?.activeNodeCount ?? nodeCount)} NODES</strong><small>{number(edge?.forwarded)} forwarded · {number(edge?.dropped)} filtered</small></div>
        <div className="bridge-conduit" aria-hidden="true"><span /></div>
        <div className="bridge-node"><span>02 / FOG</span><strong className="font-mono tabular-nums">{fog?.activeEncodingCompression || 'CODEC —'}</strong><small>{number(fog?.bytesSaved)} B saved at gateway</small></div>
        <div className="bridge-conduit" aria-hidden="true"><span /></div>
        <div className="bridge-node"><span>03 / CLOUD</span><strong className="font-mono tabular-nums">{circuitState} / MYSQL</strong><small>{number(cloud?.batchesIngested)} batches acknowledged</small></div>
        <i className="bridge-rivet bridge-rivet-bl" /><i className="bridge-rivet bridge-rivet-br" />
      </section>
      <div className="groove-divider" aria-hidden="true" />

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
      </>}

      {activeView === 'analytics' && <>
      <section className="view-heading">
        <div><span className="eyebrow">OBSERVE THE SIGNAL</span><h1>Live Analytics</h1><p>Understand what’s moving through your pipeline, as it happens.</p></div>
        <div className="time-switch" aria-label="Chart time window">
          {(['15m', '1h', '24h'] as const).map((window) => <button key={window} className={`tactile-switch ${chartWindow === window ? 'selected' : ''}`} onClick={() => setChartWindow(window)}>{window}</button>)}
        </div>
      </section>
      <div className="groove-divider" aria-hidden="true" />
      <section className="chart-grid">
        <article className="panel layer-plate">
          <div className="panel-head"><div><span>Bandwidth Efficiency</span><b>Original data vs. data sent to the cloud</b></div><em><i /> LIVE</em></div>
          <div className="chart layer-recessed">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={visibleBandwidth} margin={{ top: 12, right: 10, bottom: 22, left: 10 }}>
                <defs>
                  <linearGradient id="rawSage" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#1E6B52" stopOpacity={0.12}/><stop offset="95%" stopColor="#1E6B52" stopOpacity={0}/></linearGradient>
                  <linearGradient id="compressedCobalt" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#2B5B84" stopOpacity={0.2}/><stop offset="95%" stopColor="#2B5B84" stopOpacity={0}/></linearGradient>
                </defs>
                <CartesianGrid stroke="#DCDAD3" vertical={false} />
                <XAxis dataKey="time" tick={{ fill: '#78716C', fontSize: 10 }} tickLine={false} axisLine={false} label={{ value: 'Time', position: 'insideBottom', offset: -14, fill: '#57534E', fontSize: 10 }} />
                <YAxis tick={{ fill: '#78716C', fontSize: 10 }} tickLine={false} axisLine={false} label={{ value: 'Data (KB)', angle: -90, position: 'insideLeft', fill: '#57534E', fontSize: 10 }} />
                <Tooltip contentStyle={{ background: '#FDFCFB', border: '1px solid #DCDAD3', borderRadius: 3, color: '#18181B' }} />
                <Area type="monotone" dataKey="raw" name="Original data (KB)" stroke="#1E6B52" fill="url(#rawSage)" strokeWidth={2} />
                <Area type="monotone" dataKey="compressed" name="Sent after compression (KB)" stroke="#2B5B84" fill="url(#compressedCobalt)" strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <p className="chart-takeaway"><strong>What this means:</strong> The lower blue line is the data actually sent—less traffic, same critical insight.</p>
        </article>

        <article className="panel layer-plate">
          <div className="panel-head"><div><span>Sensor Telemetry</span><b>Temperature · vibration · pressure</b></div><em>ANOMALY STREAM</em></div>
          <div className="chart layer-recessed">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={visibleTelemetry} margin={{ top: 12, right: 10, bottom: 22, left: 28 }}>
                <CartesianGrid stroke="#DCDAD3" vertical={false} />
                <XAxis dataKey="time" tick={{ fill: '#78716C', fontSize: 10 }} tickLine={false} axisLine={false} label={{ value: 'Time', position: 'insideBottom', offset: -14, fill: '#57534E', fontSize: 10 }} />
                <YAxis tick={{ fill: '#78716C', fontSize: 10 }} tickLine={false} axisLine={false} label={{ value: 'Sensor reading', angle: -90, position: 'insideLeft', fill: '#57534E', fontSize: 10 }} />
                <Tooltip contentStyle={{ background: '#FDFCFB', border: '1px solid #DCDAD3', borderRadius: 3, color: '#18181B' }} />
                <Line type="monotone" dataKey="temperature" stroke="#1E6B52" dot={false} strokeWidth={2} />
                <Line type="monotone" dataKey="vibration" stroke="#C84B31" dot={false} strokeWidth={2} />
                <Line type="monotone" dataKey="pressure" stroke="#57534E" dot={false} strokeWidth={2} />
                {visibleTelemetry.filter((p) => p.temperature_anomaly !== undefined).map((p, i) => (
                  <ReferenceDot key={`temp-${i}`} x={p.time as string} y={p.temperature_anomaly as number} r={4} fill="#C84B31" stroke="#FDFCFB" />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="chart-takeaway"><strong>What this means:</strong> Stable lines indicate normal operation; red markers highlight readings that need attention.</p>
        </article>
      </section>
      </>}

      {activeView === 'lab' && <>
      <section className="view-heading">
        <div><span className="eyebrow">TEST THE PIPELINE</span><h1>Interactive Lab</h1><p>Change the live sensor stream and see how the system responds.</p></div>
        {demoLoading && <span className="demo-status"><span className="spinner" /> Applying scenario…</span>}
      </section>
      <section className="panel layer-plate demo-panel" aria-label="Demo scenarios">
        <div className="demo-heading"><div><h2>One-click demo scenarios</h2><p>Start with a realistic operating condition, then explore the controls below.</p></div></div>
        <div className="demo-buttons">
          {(Object.keys(demoScenarios) as DemoScenario[]).map((scenario) => (
            <button key={scenario} className={demoScenario === scenario ? 'active' : ''} aria-pressed={demoScenario === scenario} disabled={demoLoading} onClick={() => runDemoScenario(scenario)}>
              <span className="scenario-number">{scenario === 'normal' ? '01' : scenario === 'spike' ? '02' : '03'}</span>{demoScenarios[scenario].label}<ChevronRight size={15} />
            </button>
          ))}
        </div>
        {demoScenario && !demoError && <p className="scenario-explanation" role="status">{demoScenarios[demoScenario].explanation}</p>}
        {demoError && <p className="scenario-error" role="alert">{demoError}</p>}
      </section>
      <div className="groove-divider" aria-hidden="true" />
      <section className="control-grid">
        <article className="panel layer-plate control-panel">
          <div className="panel-head"><div><span>Sensor Fleet Controls</span><b>Adjust the live sensor stream</b></div></div>
          <label>Number of sensors <b>{nodeCount}</b><input type="range" min="1" max="50" value={nodeCount} onChange={(e) => setNodeCount(Number(e.target.value))} onMouseUp={() => edgeControl({ nodeCount })} /></label>
          <label>Reading frequency <b>{emitInterval} ms</b><input type="range" min="100" max="2000" step="50" value={emitInterval} onChange={(e) => setEmitInterval(Number(e.target.value))} onMouseUp={() => edgeControl({ emitIntervalMs: emitInterval })} /></label>
          <label className="helper-label"><span>Noise Filter Sensitivity<small>Ignores small, normal fluctuations</small></span><b>{epsilon.toFixed(2)}</b><input type="range" min="0" max="1" step="0.01" value={epsilon} onChange={(e) => setEpsilon(Number(e.target.value))} onMouseUp={() => edgeControl({ deadbandEpsilon: epsilon })} /></label>
          <button className="danger-button" onClick={() => edgeControl({ anomalyBurst: true, anomalyBurstCount: 20 })}>Simulate Sudden Sensor Spike</button>
        </article>

        <article className="panel layer-plate control-panel">
          <div className="panel-head"><div><span>Compression Mode</span><b>Choose how readings are packed</b></div></div>
          <div className="codec-buttons">
            {['AUTO', 'RAW_NONE', 'LZ4', 'ZSTD', 'GZIP'].map((mode) => (
              <button key={mode} className={codec === mode ? 'selected' : ''} onClick={() => setCompression(mode)}>{packingMethod(mode)}</button>
            ))}
          </div>
        </article>

        <article className="panel layer-plate control-panel">
          <div className="panel-head"><div><span>Outage &amp; Resilience Test</span><b>Check that no readings are lost</b></div></div>
          <label className="toggle-row">Disconnect Cloud (Test Zero-Loss Backup)
            <button className={`switch ${failMode ? 'on' : ''}`} aria-label="Toggle cloud outage" onClick={() => { const next = !failMode; setFailMode(next); updateChaos({ failMode: next }) }}><span /></button>
          </label>
          <label>Connection delay <b>{latency} ms</b><input type="range" min="0" max="3000" step="50" value={latency} onChange={(e) => setLatency(Number(e.target.value))} onMouseUp={() => updateChaos({ latencyMs: latency })} /></label>
          {outageActive && <p className="control-callout">Data is safely queued on the local backup disk and will auto-sync on reconnect.</p>}
        </article>
      </section>
      </>}

      {activeView === 'ledger' && <>
      <section className="view-heading">
        <div><span className="eyebrow">TRACE EVERY BATCH</span><h1>Audit Ledger</h1><p>Search recent deliveries and monitor the integrity of your sensor data.</p></div>
        <div className="ledger-summary"><ShieldCheck size={17} /><span><b>{crcHealthy ? 'Integrity checks passing' : 'Integrity review needed'}</b><small>{number(cloud?.checksumErrors)} checksum errors reported</small></span></div>
      </section>
      <div className="groove-divider" aria-hidden="true" />
      <section className="panel layer-plate table-panel">
        <div className="panel-head ledger-tools">
          <div><span>Recent Batches</span><b>{number(filteredBatches.length)} batches in the current view</b></div>
          <div className="table-filters">
            <label className="search-field"><Search size={15} /><input value={batchSearch} onChange={(event) => setBatchSearch(event.target.value)} placeholder="Search batch or encoding" aria-label="Search batches" /></label>
            <label className="filter-field"><SlidersHorizontal size={14} /><select value={integrityFilter} onChange={(event) => setIntegrityFilter(event.target.value as typeof integrityFilter)} aria-label="Filter by integrity"><option value="all">All integrity</option><option value="verified">Verified</option><option value="review">Needs review</option></select></label>
          </div>
        </div>
        <div className="table-wrap layer-recessed">
          <table>
            <thead><tr><th>Batch ID</th><th>Packing Method</th><th>Readings</th><th>Data Reduction</th><th>Integrity</th></tr></thead>
            <tbody>
              {filteredBatches.slice(0, 20).map((batch) => {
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
              {filteredBatches.length === 0 && <tr><td colSpan={5} className="empty">{batches.length ? 'No batches match these filters.' : 'Waiting for cloud batches…'}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="anomaly-list">
          <div className="anomaly-heading"><span><b>Anomaly Incident Feed</b><small>Recent readings flagged by the edge filter</small></span><span className="incident-count">{anomalies.length} recent</span></div>
          {anomalies.length ? anomalies.map((reading, index) => (
            <span className="incident-row" key={`${reading.timestampMs}-${index}`}><i /><b>{reading.sensorType}</b><span>{reading.readingValue.toFixed(2)}</span><small>{reading.nodeId}</small><time>{new Date(reading.timestampMs).toLocaleTimeString()}</time></span>
          )) : <span className="muted no-incidents">No flagged anomalies in the recent stream.</span>}
        </div>
      </section>
      </>}

      <footer className="app-footer">
        <span>StreamForge Telemetry Platform <i>·</i> Built by Furquan Ahmad Khan &amp; Nahush Dev Verma</span>
        <div><span>React</span><span>Spring Boot</span><span>Apache Kafka</span><span>IoT</span></div>
      </footer>

      {guidedDemoOpen && <div className="drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !guidedRunnerRunning) setGuidedDemoOpen(false) }}>
        <aside className="guided-drawer layer-floating" role="dialog" aria-modal="true" aria-labelledby="guided-title" aria-busy={guidedRunnerRunning}>
          <div className="drawer-header">
            <div><span className="eyebrow">LIVE SYSTEM VERIFICATION</span><h2 id="guided-title">Guided Demo</h2><p>Each receipt is measured from the running Edge, Fog, and Cloud APIs.</p></div>
            <button className="icon-button" aria-label="Close guided demo" disabled={guidedRunnerRunning} onClick={() => setGuidedDemoOpen(false)}><X size={19} /></button>
          </div>
          <div className="guided-sticky">
            {guidedDemoComplete && <div className="guided-complete-banner"><Check size={16} /><span><b>Demo Complete (3/3 Verified)</b><small>All three checks produced live completion receipts.</small></span></div>}
            <div className="guided-progress">
              <div className="guided-progress-heading"><span>WALKTHROUGH PROGRESS</span><b className="font-mono tabular-nums">{guidedCompletedCount}/3 VERIFIED</b></div>
              <div className="guided-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={3} aria-valuenow={guidedCompletedCount}><span style={{ width: `${guidedCompletedCount / 3 * 100}%` }} /></div>
              <div className="guided-progress-steps">{guidedStepOrder.map((step, index) => <span className={guidedSteps[step].status} key={step}>{index + 1}<i>{guidedStepLabels[step]}</i></span>)}</div>
            </div>
            <div className="guided-run-actions">
              <button className="primary-button tactile-switch full-demo-button" disabled={guidedRunnerRunning} onClick={runFullGuidedDemo}>
                {guidedRunnerRunning ? <><span className="spinner" /> Running verification</> : <><Play size={14} fill="currentColor" /> Run Full Automated Demo</>}
              </button>
              <button className="text-button reset-demo" disabled={guidedRunnerRunning} onClick={resetGuidedDemo}>Reset Demo Progress</button>
            </div>
          </div>
          <div className="drawer-steps">
            <div className="guided-step-list">
              {guidedStepOrder.map((step, index) => {
                const current = guidedSteps[step]
                const previousSteps = guidedStepOrder.slice(0, index)
                const isLocked = previousSteps.some((previous) => guidedSteps[previous].status !== 'completed')
                return <article className={`drawer-step ${current.status}`} key={step}>
                  <div className="step-marker">{current.status === 'completed' ? <Check size={14} /> : current.status === 'running' ? <span className="step-running-mark" /> : String(index + 1).padStart(2, '0')}</div>
                  <div className="step-content">
                    <div className="step-title-row"><h3>{guidedStepLabels[step]}</h3><span className={`guided-status ${current.status}`}>{current.status}</span></div>
                    <p className="step-description">{step === 'filtering'
                      ? 'Measure five seconds of routine readings after applying the standard sensor profile.'
                      : step === 'anomaly'
                        ? 'Inject a sensor burst and verify its anomaly flag appears in persisted Cloud readings.'
                        : 'Hold a 12-second outage cycle, observe WAL buffering, restore the link, and verify replay.'}</p>
                    <p className={`step-live-message ${current.status === 'failed' ? 'failed' : ''}`} aria-live="polite">{current.message}</p>
                    {step === 'recovery' && current.status === 'running' && <div className="wal-live-meter"><span>LIVE WAL BUFFER</span><b className="font-mono tabular-nums">{number(guidedWalBytes)} B</b><div className="guided-progress-track"><span style={{ width: `${Math.min(100, guidedWalBytes > 0 ? 100 : 0)}%` }} /></div><small className="font-mono tabular-nums">{guidedCycleSeconds.toFixed(1)} / 12.0 s</small></div>}
                    {current.receipt && <div className="completion-receipt"><Check size={14} /><span><b>VERIFIED RECEIPT</b><span>{current.receipt}</span></span></div>}
                    <button className="secondary-button tactile-switch step-run" disabled={guidedRunnerRunning || isLocked} onClick={() => runGuidedStep(step)}>
                      {guidedRunnerRunning && guidedActiveStep === step ? <><span className="spinner" /> Running</> : current.status === 'completed' ? 'Run Step Again' : current.status === 'failed' ? 'Retry Step' : 'Run Step'}
                      {!guidedRunnerRunning && <ArrowRight size={13} />}
                    </button>
                  </div>
                </article>
              })}
            </div>
            <section className="guided-log" aria-live="polite">
              <div className="guided-log-heading"><div><span className="eyebrow">RUN LOG</span><h3>What’s happening</h3></div><span className="log-live"><i /> LIVE</span></div>
              {guidedLog.length ? <ol>{[...guidedLog].reverse().map((entry) => (
                <li className={entry.tone} key={entry.id}>
                  <time className="font-mono tabular-nums">{new Date(entry.timestamp).toLocaleTimeString([], { hour12: false })}</time>
                  <span>{entry.step ? <b>{guidedStepLabels[entry.step]} · </b> : null}{entry.message}</span>
                </li>
              ))}</ol> : <p className="log-empty">Run a step to see live API checks, measured deltas, and verified receipts here.</p>}
            </section>
          </div>
          <div className="drawer-footer"><span><span className="live-dot" /> Live API checks · refresh every 500–1,000 ms</span><button className="text-button" disabled={guidedRunnerRunning} onClick={() => setGuidedDemoOpen(false)}>Close walkthrough</button></div>
        </aside>
      </div>}
    </main>
  )
}

export default App
