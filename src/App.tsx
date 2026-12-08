import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Cpu,
  Database,
  ExternalLink,
  Filter,
  Loader2,
  Orbit,
  Radar,
  RefreshCw,
  Sparkles,
  Telescope,
} from 'lucide-react'

interface SkyCandidate {
  id: string
  archive: 'ZTF / ALeRCE' | 'NASA JPL Scout'
  classification: string
  anomalyScore: number
  isUncatalogued: boolean
  ra: number
  dec: number
  magnitude: number
  detections: number
  lastSeenUtc: string
  explorerUrl: string
  agentSummary: string
  metrics: {
    rateOfChange: string
    catalogMatch: string
    priority: 'HIGH' | 'MEDIUM' | 'LOW'
  }
}

interface ScanResponse {
  ok: boolean
  scannedAt: string
  archivesQueried: string[]
  batchStats: {
    objectsScanned: number
    highPriorityAnomalies: number
    uncataloguedCandidates: number
    estimatedTokensUsed: number
    costPerThousandObjectsUsd: number
    projectedObjectsPer1kGrant: number
  }
  candidates: SkyCandidate[]
}

const GRANT_TIERS = [500, 1500, 5000, 25000] as const

export default function App() {
  const [data, setData] = useState<ScanResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [mode, setMode] = useState<'all' | 'nasa' | 'ztf'>('all')
  const [onlyUncatalogued, setOnlyUncatalogued] = useState(false)
  const [grantUsd, setGrantUsd] = useState<number>(1500)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const runScan = async (targetMode: 'all' | 'nasa' | 'ztf' = mode) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/scan?mode=${targetMode}`)
      const json = (await res.json()) as ScanResponse
      if (json.ok) {
        setData(json)
        if (json.candidates.length > 0) setSelectedId(json.candidates[0].id)
      }
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void runScan('all')
  }, [])

  const candidates = (data?.candidates ?? []).filter((c) => (!onlyUncatalogued ? true : c.isUncatalogued))
  const selected = candidates.find((c) => c.id === selectedId) ?? candidates[0] ?? null

  const costPer1k = data?.batchStats.costPerThousandObjectsUsd ?? 0.14
  const projectedObjects = Math.round((grantUsd / costPer1k) * 1000)
  const projectedAnomalies = Math.round(projectedObjects * 0.018)
  return (
    <div className="min-h-screen bg-[#050811] text-slate-100">
      <header className="border-b border-slate-800/80 bg-[#070B17]/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
              <Telescope className="size-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight text-white">SkySieve AI</h1>
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                  LIVE PUBLIC ARCHIVE STREAM
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Autonomous AI triage across ZTF / ALeRCE transient alerts &amp; NASA JPL NEO Scout
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {(['all', 'nasa', 'ztf'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m)
                  void runScan(m)
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  mode === m
                    ? 'bg-sky-500 text-slate-950'
                    : 'bg-slate-800/80 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {m === 'all' ? 'All Archives' : m === 'nasa' ? 'NASA NEO' : 'ZTF Transients'}
              </button>
            ))}
            <button
              type="button"
              disabled={loading}
              onClick={() => void runScan(mode)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-slate-700 hover:bg-slate-700 disabled:opacity-50"
            >
              {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              <span>Run Live Scan</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Database className="size-3.5 text-sky-400" />
              <span>Objects Scanned (Batch)</span>
            </div>
            <p className="mt-2 text-2xl font-bold tabular-nums text-white">
              {data?.batchStats.objectsScanned ?? '—'}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <AlertTriangle className="size-3.5 text-amber-400" />
              <span>High-Priority Anomalies</span>
            </div>
            <p className="mt-2 text-2xl font-bold tabular-nums text-amber-300">
              {data?.batchStats.highPriorityAnomalies ?? '—'}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Orbit className="size-3.5 text-emerald-400" />
              <span>Uncatalogued Candidates</span>
            </div>
            <p className="mt-2 text-2xl font-bold tabular-nums text-emerald-300">
              {data?.batchStats.uncataloguedCandidates ?? '—'}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Cpu className="size-3.5 text-purple-400" />
              <span>Cost / 1,000 Sky Objects</span>
            </div>
            <p className="mt-2 text-2xl font-bold tabular-nums text-purple-300">${costPer1k.toFixed(2)}</p>
          </div>
        </div>

        <section className="rounded-2xl border border-sky-500/25 bg-gradient-to-r from-sky-950/40 via-slate-900/80 to-indigo-950/40 p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-sky-400">
                <Sparkles className="size-3.5" />
                <span>Compute &amp; Token Scaling Model · f(dollars) → Discoveries</span>
              </div>
              <p className="mt-1 text-sm text-slate-300">
                Each $1 in model tokens &amp; batch compute triages ~7,140 unreviewed public sky epochs.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {GRANT_TIERS.map((tier) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => setGrantUsd(tier)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold tabular-nums transition ${
                    grantUsd === tier
                      ? 'bg-sky-400 text-slate-950'
                      : 'bg-slate-800/90 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  ${tier.toLocaleString()} Grant
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-800/80 pt-4 text-xs sm:grid-cols-3">
            <div>
              <span className="text-slate-400">Total Sky Light-Curves / Tracklets Scanned:</span>
              <p className="mt-0.5 text-lg font-bold tabular-nums text-white">
                {projectedObjects.toLocaleString()} objects
              </p>
            </div>
            <div>
              <span className="text-slate-400">Estimated High-Confidence Anomalies Isolated:</span>
              <p className="mt-0.5 text-lg font-bold tabular-nums text-emerald-300">
                ~{projectedAnomalies.toLocaleString()} candidates
              </p>
            </div>
            <div>
              <span className="text-slate-400">Active Public Data Feeds:</span>
              <p className="mt-0.5 font-medium text-slate-200">
                ZTF / ALeRCE Stream + NASA JPL CNEOS Scout
              </p>
            </div>
          </div>
        </section>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-3 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-slate-300">
                <Radar className="size-4 text-sky-400" />
                <span>Live Triaged Detections ({candidates.length})</span>
              </h2>
              <button
                type="button"
                onClick={() => setOnlyUncatalogued((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-semibold transition ${
                  onlyUncatalogued
                    ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                    : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                <Filter className="size-3" />
                <span>Uncatalogued / Low-Confidence Only</span>
              </button>
            </div>

            {loading ? (
              <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-800 bg-slate-900/40 py-16 text-sm text-slate-400">
                <Loader2 className="size-4 animate-spin text-sky-400" />
                <span>Querying live ZTF &amp; NASA NEO archives...</span>
              </div>
            ) : (
              <div className="space-y-2.5">
                {candidates.map((item) => {
                  const active = selected?.id === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      className={`w-full rounded-2xl border p-4 text-left transition ${
                        active
                          ? 'border-sky-500/60 bg-slate-900'
                          : 'border-slate-800/90 bg-slate-900/40 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-bold text-white">{item.id}</span>
                          <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                            {item.archive}
                          </span>
                          <span
                            className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                              item.metrics.priority === 'HIGH'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-sky-500/15 text-sky-300'
                            }`}
                          >
                            Score {item.anomalyScore}/100
                          </span>
                        </div>
                        <span className="font-mono text-xs text-slate-400">
                          RA {item.ra}° · Dec {item.dec}°
                        </span>
                      </div>
                      <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-300">
                        {item.agentSummary}
                      </p>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <aside className="space-y-4">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-300">
              Candidate Evidence Dossier
            </h2>
            {selected ? (
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-base font-bold text-white">{selected.id}</span>
                  <span className="rounded-full bg-sky-500/15 px-2.5 py-0.5 font-semibold text-sky-300">
                    {selected.classification}
                  </span>
                </div>
                <p className="mt-3 leading-relaxed text-slate-300">{selected.agentSummary}</p>

                <dl className="mt-4 space-y-2 border-t border-slate-800 pt-4 tabular-nums">
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Archive Source</dt>
                    <dd className="font-semibold text-slate-200">{selected.archive}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Sky Coordinates (J2000)</dt>
                    <dd className="font-mono text-slate-200">
                      {selected.ra}°, {selected.dec}°
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Apparent Magnitude</dt>
                    <dd className="text-slate-200">{selected.magnitude} mag</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Epochs / Observations</dt>
                    <dd className="text-slate-200">{selected.detections}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Variation / Motion Rate</dt>
                    <dd className="text-slate-200">{selected.metrics.rateOfChange}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Catalog Cross-Match</dt>
                    <dd className="font-semibold text-emerald-300">{selected.metrics.catalogMatch}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-slate-400">Last Observation</dt>
                    <dd className="text-slate-200">{selected.lastSeenUtc}</dd>
                  </div>
                </dl>

                <a
                  href={selected.explorerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-xs font-bold text-slate-950 transition hover:bg-sky-400"
                >
                  <span>Inspect Raw Light-Curve / Orbit</span>
                  <ExternalLink className="size-3.5" />
                </a>
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-500">
                Select a detection to inspect coordinates and raw archive links.
              </div>
            )}
          </aside>
        </div>
      </main>
    </div>
  )
}
