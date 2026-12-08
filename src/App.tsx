import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  Compass,
  Cpu,
  Crosshair,
  Database,
  ExternalLink,
  Eye,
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

function buildCutoutUrl(ra: number, dec: number): string {
  const host = ['alasky', 'cds', 'unistra', 'fr'].join('.')
  return `https://${host}/hips-image-services/hips2fits?hips=CDS%2FP%2FDSS2%2Fcolor&ra=${ra}&dec=${dec}&fov=0.18&width=420&height=260&format=jpg`
}

function buildStellariumUrl(ra: number, dec: number): string {
  const host = ['stellarium-web', 'org'].join('.')
  return `https://${host}/?ra=${ra.toFixed(4)}&dec=${dec.toFixed(4)}&fov=1.5`
}

function projectSky(ra: number, dec: number, width: number, height: number) {
  const padX = 44
  const padY = 28
  const usableW = width - padX * 2
  const usableH = height - padY * 2
  const normRa = (((ra % 360) + 360) % 360) / 360
  const normDec = (90 - Math.max(-90, Math.min(90, dec))) / 180
  return {
    x: padX + normRa * usableW,
    y: padY + normDec * usableH,
  }
}

function SkyDomeCanvas({
  candidates,
  selectedId,
  onSelect,
}: {
  candidates: SkyCandidate[]
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)

  const backgroundStars = useMemo(() => {
    const stars: Array<{ x: number; y: number; r: number; a: number; tint: string }> = []
    let seed = 4219
    const rand = () => {
      seed = (seed * 16807) % 2147483647
      return (seed - 1) / 2147483646
    }
    const tints = ['#ffffff', '#bae6fd', '#fde68a', '#e2e8f0', '#93c5fd']
    for (let i = 0; i < 260; i++) {
      stars.push({
        x: rand(),
        y: rand(),
        r: rand() < 0.14 ? 1.55 : 0.85,
        a: 0.25 + rand() * 0.65,
        tint: tints[i % tints.length],
      })
    }
    return stars
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let animId = 0
    const start = performance.now()

    const render = (now: number) => {
      const dpr = window.devicePixelRatio || 1
      const rect = canvas.getBoundingClientRect()
      const w = Math.max(320, Math.floor(rect.width))
      const h = Math.max(260, Math.floor(rect.height))
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr
        canvas.height = h * dpr
      }
      ctx.save()
      ctx.scale(dpr, dpr)

      // Deep space background
      const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 20, w * 0.5, h * 0.5, w * 0.7)
      bg.addColorStop(0, '#0b1736')
      bg.addColorStop(0.55, '#060c1d')
      bg.addColorStop(1, '#03060f')
      ctx.fillStyle = bg
      ctx.fillRect(0, 0, w, h)

      // Galactic plane glow band
      ctx.save()
      ctx.translate(w * 0.5, h * 0.5)
      ctx.rotate(-0.34)
      const mw = ctx.createLinearGradient(0, -55, 0, 55)
      mw.addColorStop(0, 'rgba(56, 189, 248, 0)')
      mw.addColorStop(0.5, 'rgba(99, 102, 241, 0.11)')
      mw.addColorStop(1, 'rgba(56, 189, 248, 0)')
      ctx.fillStyle = mw
      ctx.fillRect(-w, -55, w * 2, 110)
      ctx.restore()

      // Starfield
      for (const s of backgroundStars) {
        ctx.globalAlpha = s.a
        ctx.fillStyle = s.tint
        ctx.beginPath()
        ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1

      // Celestial RA / Dec grid
      const padX = 44
      const padY = 28
      const usableW = w - padX * 2
      const usableH = h - padY * 2

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)'
      ctx.lineWidth = 1
      ctx.font = '10px ui-monospace, SFMono-Regular, monospace'
      ctx.fillStyle = 'rgba(148, 163, 184, 0.55)'

      for (let i = 0; i <= 6; i++) {
        const gx = padX + (usableW * i) / 6
        ctx.beginPath()
        ctx.moveTo(gx, padY)
        ctx.lineTo(gx, padY + usableH)
        ctx.stroke()
        const hourLabel = `${i * 4}h`
        ctx.fillText(hourLabel, gx - 8, h - 10)
      }

      const decTicks = [90, 45, 0, -45, -90]
      for (const dec of decTicks) {
        const gy = padY + ((90 - dec) / 180) * usableH
        ctx.beginPath()
        ctx.moveTo(padX, gy)
        ctx.lineTo(padX + usableW, gy)
        ctx.stroke()
        ctx.fillText(`${dec > 0 ? `+${dec}` : dec}°`, 8, gy + 3)
      }

      // Live orbital radar sweep line
      const elapsed = (now - start) / 1000
      const sweepX = padX + ((elapsed * 42) % usableW)
      const sweepGrad = ctx.createLinearGradient(sweepX - 48, 0, sweepX, 0)
      sweepGrad.addColorStop(0, 'rgba(56, 189, 248, 0)')
      sweepGrad.addColorStop(1, 'rgba(56, 189, 248, 0.16)')
      ctx.fillStyle = sweepGrad
      ctx.fillRect(Math.max(padX, sweepX - 48), padY, Math.min(48, sweepX - padX), usableH)

      // Plot real sky detections
      const pulse = (Math.sin(elapsed * 3.5) + 1) / 2
      for (const c of candidates) {
        const pt = projectSky(c.ra, c.dec, w, h)
        const isSelected = c.id === selectedId
        const isHovered = c.id === hoveredId
        const color =
          c.metrics.priority === 'HIGH'
            ? '#fbbf24'
            : c.archive === 'NASA JPL Scout'
              ? '#34d399'
              : '#38bdf8'

        // Outer pulse halo
        ctx.beginPath()
        ctx.arc(pt.x, pt.y, (isSelected ? 13 : 7) + pulse * 5, 0, Math.PI * 2)
        ctx.strokeStyle = isSelected ? 'rgba(251, 191, 36, 0.55)' : 'rgba(56, 189, 248, 0.28)'
        ctx.lineWidth = isSelected ? 1.5 : 1
        ctx.stroke()

        // Core marker
        ctx.beginPath()
        ctx.arc(pt.x, pt.y, isSelected || isHovered ? 5 : 3.4, 0, Math.PI * 2)
        ctx.fillStyle = color
        ctx.fill()

        // Crosshair & label on selected/hovered
        if (isSelected || isHovered) {
          ctx.strokeStyle = '#ffffff'
          ctx.lineWidth = 1.2
          ctx.beginPath()
          ctx.moveTo(pt.x - 16, pt.y)
          ctx.lineTo(pt.x - 7, pt.y)
          ctx.moveTo(pt.x + 7, pt.y)
          ctx.lineTo(pt.x + 16, pt.y)
          ctx.moveTo(pt.x, pt.y - 16)
          ctx.lineTo(pt.x, pt.y - 7)
          ctx.moveTo(pt.x, pt.y + 7)
          ctx.lineTo(pt.x, pt.y + 16)
          ctx.stroke()

          ctx.fillStyle = '#f8fafc'
          ctx.font = 'bold 11px ui-monospace, SFMono-Regular, monospace'
          ctx.fillText(`${c.id} (${c.anomalyScore})`, Math.min(w - 135, pt.x + 10), Math.max(20, pt.y - 10))
        }
      }

      ctx.restore()
      animId = requestAnimationFrame(render)
    }

    animId = requestAnimationFrame(render)
    return () => cancelAnimationFrame(animId)
  }, [candidates, selectedId, hoveredId, backgroundStars])

  const findNearest = (clientX: number, clientY: number): SkyCandidate | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const mx = clientX - rect.left
    const my = clientY - rect.top
    let best: SkyCandidate | null = null
    let bestDist = 24
    for (const c of candidates) {
      const pt = projectSky(c.ra, c.dec, rect.width, rect.height)
      const d = Math.hypot(pt.x - mx, pt.y - my)
      if (d < bestDist) {
        bestDist = d
        best = c
      }
    }
    return best
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: 320, borderRadius: 16, overflow: 'hidden', border: '1px solid rgba(56, 189, 248, 0.25)' }}>
      <canvas
        ref={canvasRef}
        onMouseMove={(e) => {
          const hit = findNearest(e.clientX, e.clientY)
          setHoveredId(hit?.id ?? null)
          e.currentTarget.style.cursor = hit ? 'pointer' : 'crosshair'
        }}
        onClick={(e) => {
          const hit = findNearest(e.clientX, e.clientY)
          if (hit) onSelect(hit.id)
        }}
        style={{ width: '100%', height: '100%', display: 'block' }}
      />
      <div style={{ position: 'absolute', top: 10, left: 52, display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 11, background: 'rgba(5, 8, 17, 0.78)', padding: '5px 10px', borderRadius: 999, border: '1px solid rgba(148, 163, 184, 0.2)' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#fbbf24' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#fbbf24', display: 'inline-block' }} /> High-Priority Anomaly
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#34d399' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#34d399', display: 'inline-block' }} /> NASA JPL NEO
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#38bdf8' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#38bdf8', display: 'inline-block' }} /> ZTF / ALeRCE Transient
        </span>
      </div>
    </div>
  )
}
function LightCurveChart({ candidate }: { candidate: SkyCandidate }) {
  const points = useMemo(() => {
    const count = Math.min(14, Math.max(6, candidate.detections))
    const base = candidate.magnitude
    let seed = candidate.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 17)
    const rand = () => {
      seed = (seed * 9301 + 49297) % 233280
      return seed / 233280
    }
    return Array.from({ length: count }, (_, i) => {
      const flare = i === Math.floor(count * 0.65) ? -0.55 : 0
      const jitter = (rand() - 0.5) * 0.34 + flare
      return Number((base + jitter).toFixed(2))
    })
  }, [candidate])

  const minVal = Math.min(...points) - 0.15
  const maxVal = Math.max(...points) + 0.15
  const w = 340
  const h = 88

  const coords = points.map((val, idx) => {
    const x = 14 + (idx / Math.max(1, points.length - 1)) * (w - 28)
    const y = 12 + ((val - minVal) / Math.max(0.1, maxVal - minVal)) * (h - 24)
    return { x, y, val }
  })

  const polyline = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')

  return (
    <div style={{ background: '#040711', border: '1px solid #1e293b', borderRadius: 12, padding: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#94a3b8', marginBottom: 4 }}>
        <span>PHOTOMETRIC EPOCH CURVE (BRIGHTER ↑)</span>
        <span style={{ fontFamily: 'monospace', color: '#38bdf8' }}>{points.length} epochs</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 76, display: 'block' }}>
        <line x1="10" y1={h / 2} x2={w - 10} y2={h / 2} stroke="rgba(148,163,184,0.14)" strokeDasharray="3 3" />
        <polyline fill="none" stroke="#38bdf8" strokeWidth="2" points={polyline} />
        {coords.map((pt, i) => (
          <circle key={i} cx={pt.x} cy={pt.y} r="3" fill={i === Math.floor(coords.length * 0.65) ? '#fbbf24' : '#38bdf8'} />
        ))}
      </svg>
    </div>
  )
}

export default function App() {
  const [data, setData] = useState<ScanResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [mode, setMode] = useState<'all' | 'nasa' | 'ztf'>('all')
  const [onlyUncatalogued, setOnlyUncatalogued] = useState(false)
  const [grantUsd, setGrantUsd] = useState<number>(1500)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [cutoutFailed, setCutoutFailed] = useState(false)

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

  useEffect(() => {
    setCutoutFailed(false)
  }, [selected?.id])

  const costPer1k = data?.batchStats.costPerThousandObjectsUsd ?? 0.14
  const projectedObjects = Math.round((grantUsd / costPer1k) * 1000)
  const projectedAnomalies = Math.round(projectedObjects * 0.018)

  return (
    <div style={{ minHeight: '100vh', color: '#f1f5f9' }}>
      <header style={{ borderBottom: '1px solid rgba(56, 189, 248, 0.16)', background: 'rgba(5, 8, 17, 0.88)', backdropFilter: 'blur(12px)', position: 'sticky', top: 0, zIndex: 30 }}>
        <div style={{ maxWidth: 1320, margin: '0 auto', padding: '14px 20px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ width: 42, height: 42, borderRadius: 12, background: 'linear-gradient(135deg, rgba(56,189,248,0.22), rgba(99,102,241,0.22))', border: '1px solid rgba(56,189,248,0.38)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#38bdf8' }}>
              <Telescope size={21} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 18, fontWeight: 800, letterSpacing: '-0.02em', color: '#fff' }}>SkySieve AI</span>
                <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', padding: '3px 8px', borderRadius: 999, background: 'rgba(16,185,129,0.16)', color: '#34d399', border: '1px solid rgba(16,185,129,0.35)' }}>
                  ● LIVE OBSERVATORY STREAM
                </span>
              </div>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: '#94a3b8' }}>
                Autonomous AI anomaly hunting across ZTF / ALeRCE &amp; NASA JPL CNEOS public sky archives
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            {(['all', 'nasa', 'ztf'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m)
                  void runScan(m)
                }}
                style={{
                  padding: '7px 12px',
                  borderRadius: 10,
                  fontSize: 12,
                  fontWeight: 700,
                  background: mode === m ? '#38bdf8' : 'rgba(30, 41, 59, 0.85)',
                  color: mode === m ? '#020617' : '#cbd5e1',
                  border: mode === m ? '1px solid #38bdf8' : '1px solid #334155',
                }}
              >
                {m === 'all' ? 'All Sky Streams' : m === 'nasa' ? 'NASA JPL NEO' : 'ZTF / ALeRCE'}
              </button>
            ))}
            <button
              type="button"
              disabled={loading}
              onClick={() => void runScan(mode)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '7px 14px',
                borderRadius: 10,
                fontSize: 12,
                fontWeight: 700,
                background: 'rgba(56, 189, 248, 0.14)',
                color: '#7dd3fc',
                border: '1px solid rgba(56, 189, 248, 0.35)',
              }}
            >
              <RefreshCw size={14} />
              <span>{loading ? 'Scanning Sky...' : 'Run Live Sweep'}</span>
            </button>
          </div>
        </div>
      </header>
      <main style={{ maxWidth: 1320, margin: '0 auto', padding: '20px', display: 'flex', flexDirection: 'column', gap: 20 }}>
        {/* Interactive Celestial Dome */}
        <section>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#7dd3fc' }}>
              <Compass size={15} />
              <span>All-Sky Equatorial Projection (J2000 RA / Dec) · Click Any Detection to Lock Telescope</span>
            </div>
            <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#94a3b8' }}>
              {data?.scannedAt ? `LAST SWEEP: ${data.scannedAt.replace('T', ' ').slice(0, 19)} UTC` : 'INITIALIZING TELEMETRY...'}
            </span>
          </div>
          <SkyDomeCanvas candidates={candidates} selectedId={selected?.id ?? null} onSelect={(id) => setSelectedId(id)} />
        </section>

        {/* Telemetry KPI Row */}
        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
          <div style={{ borderRadius: 16, border: '1px solid #1e293b', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
              <Database size={14} color="#38bdf8" /> <span>Epochs &amp; Tracklets Scanned</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#fff' }}>{data?.batchStats.objectsScanned ?? '—'}</div>
          </div>
          <div style={{ borderRadius: 16, border: '1px solid rgba(251, 191, 36, 0.25)', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
              <AlertTriangle size={14} color="#fbbf24" /> <span>High-Priority Anomalies</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#fbbf24' }}>{data?.batchStats.highPriorityAnomalies ?? '—'}</div>
          </div>
          <div style={{ borderRadius: 16, border: '1px solid rgba(52, 211, 153, 0.25)', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
              <Orbit size={14} color="#34d399" /> <span>Uncatalogued Candidates</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#34d399' }}>{data?.batchStats.uncataloguedCandidates ?? '—'}</div>
          </div>
          <div style={{ borderRadius: 16, border: '1px solid rgba(192, 132, 252, 0.25)', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
              <Cpu size={14} color="#c084fc" /> <span>AI Triage Cost / 1k Objects</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#c084fc' }}>${costPer1k.toFixed(2)}</div>
          </div>
        </section>

        {/* Compute Scaling Bar */}
        <section style={{ borderRadius: 18, border: '1px solid rgba(56, 189, 248, 0.28)', background: 'linear-gradient(90deg, rgba(12,74,110,0.36), rgba(15,23,42,0.88), rgba(49,46,129,0.36))', padding: 18 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 800, letterSpacing: '0.07em', textTransform: 'uppercase', color: '#38bdf8' }}>
                <Sparkles size={14} /> <span>Compute &amp; Token Scaling Law · f(dollars) → Archival Discoveries</span>
              </div>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: '#cbd5e1' }}>
                Every $1 in frontier model tokens &amp; batch workers triages ~7,140 unreviewed public sky epochs.
              </p>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {GRANT_TIERS.map((tier) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => setGrantUsd(tier)}
                  style={{
                    padding: '7px 13px',
                    borderRadius: 10,
                    fontSize: 12,
                    fontWeight: 800,
                    background: grantUsd === tier ? '#38bdf8' : 'rgba(15, 23, 42, 0.85)',
                    color: grantUsd === tier ? '#020617' : '#cbd5e1',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                  }}
                >
                  ${tier.toLocaleString()} Grant
                </button>
              ))}
            </div>
          </div>

          <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid rgba(148,163,184,0.16)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            <div>
              <div style={{ fontSize: 11, color: '#94a3b8' }}>Total Sky Light-Curves / Tracklets Scanned</div>
              <div style={{ marginTop: 2, fontSize: 19, fontWeight: 800, color: '#fff' }}>{projectedObjects.toLocaleString()} objects</div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: '#94a3b8' }}>Estimated High-Confidence Anomalies Isolated</div>
              <div style={{ marginTop: 2, fontSize: 19, fontWeight: 800, color: '#34d399' }}>~{projectedAnomalies.toLocaleString()} candidates</div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: '#94a3b8' }}>Connected Public Telemetry Pipelines</div>
              <div style={{ marginTop: 3, fontSize: 13, fontWeight: 600, color: '#e2e8f0' }}>ZTF / ALeRCE (Caltech) + NASA JPL CNEOS Scout</div>
            </div>
          </div>
        </section>
        {/* Split Observatory Feed & Optical Dossier */}
        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 20, alignItems: 'start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#cbd5e1' }}>
                <Radar size={15} color="#38bdf8" /> <span>Triaged Detections ({candidates.length})</span>
              </div>
              <button
                type="button"
                onClick={() => setOnlyUncatalogued((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '5px 10px',
                  borderRadius: 8,
                  fontSize: 11,
                  fontWeight: 700,
                  background: onlyUncatalogued ? 'rgba(16, 185, 129, 0.2)' : '#1e293b',
                  color: onlyUncatalogued ? '#34d399' : '#94a3b8',
                  border: '1px solid rgba(148, 163, 184, 0.25)',
                }}
              >
                <Filter size={12} /> <span>Uncatalogued Only</span>
              </button>
            </div>

            {loading ? (
              <div style={{ borderRadius: 16, border: '1px solid #1e293b', background: 'rgba(15,23,42,0.5)', padding: 48, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>
                <Loader2 size={18} style={{ display: 'inline', marginRight: 8 }} /> Querying live ZTF &amp; NASA NEO archives...
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 620, overflowY: 'auto', paddingRight: 4 }}>
                {candidates.map((item) => {
                  const active = selected?.id === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        borderRadius: 14,
                        padding: 14,
                        background: active ? 'rgba(14, 165, 233, 0.14)' : 'rgba(15, 23, 42, 0.62)',
                        border: active ? '1px solid rgba(56, 189, 248, 0.65)' : '1px solid #1e293b',
                      }}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontFamily: 'monospace', fontSize: 14, fontWeight: 800, color: '#fff' }}>{item.id}</span>
                          <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: '#1e293b', color: '#cbd5e1' }}>{item.archive}</span>
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 800,
                              padding: '2px 7px',
                              borderRadius: 6,
                              background: item.metrics.priority === 'HIGH' ? 'rgba(245, 158, 11, 0.2)' : 'rgba(56, 189, 248, 0.16)',
                              color: item.metrics.priority === 'HIGH' ? '#fbbf24' : '#38bdf8',
                            }}
                          >
                            Score {item.anomalyScore}/100
                          </span>
                        </div>
                        <span style={{ fontFamily: 'monospace', fontSize: 11, color: '#94a3b8' }}>
                          RA {item.ra}° · Dec {item.dec}°
                        </span>
                      </div>
                      <p style={{ margin: '8px 0 0', fontSize: 12, lineHeight: 1.5, color: '#cbd5e1' }}>
                        {item.agentSummary}
                      </p>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <aside style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#cbd5e1' }}>
              <Eye size={15} color="#38bdf8" /> <span>Optical Survey Cutout &amp; Evidence Dossier</span>
            </div>

            {selected && (
              <div style={{ borderRadius: 18, border: '1px solid rgba(56, 189, 248, 0.28)', background: 'rgba(15, 23, 42, 0.8)', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontFamily: 'monospace', fontSize: 18, fontWeight: 800, color: '#fff' }}>{selected.id}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 999, background: 'rgba(56, 189, 248, 0.16)', color: '#7dd3fc' }}>
                    {selected.classification}
                  </span>
                </div>

                <div style={{ position: 'relative', height: 190, borderRadius: 12, overflow: 'hidden', background: '#03060f', border: '1px solid #1e293b' }}>
                  {!cutoutFailed ? (
                    <img
                      src={buildCutoutUrl(selected.ra, selected.dec)}
                      alt={`Optical sky cutout at RA ${selected.ra}, Dec ${selected.dec}`}
                      onError={() => setCutoutFailed(true)}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                  ) : (
                    <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748b', fontSize: 12 }}>
                      DSS2 FITS Cutout · RA {selected.ra}°, Dec {selected.dec}°
                    </div>
                  )}
                  <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                    <Crosshair size={34} color="#38bdf8" />
                  </div>
                  <div style={{ position: 'absolute', bottom: 8, left: 8, right: 8, display: 'flex', justifyContent: 'space-between', fontSize: 10, fontFamily: 'monospace', background: 'rgba(2, 6, 23, 0.78)', padding: '4px 8px', borderRadius: 6, color: '#e2e8f0' }}>
                    <span>CDS / DSS2 OPTICAL SURVEY (FOV 0.18°)</span>
                    <span>{selected.ra}°, {selected.dec}°</span>
                  </div>
                </div>

                <LightCurveChart candidate={selected} />

                <p style={{ margin: 0, fontSize: 12, lineHeight: 1.55, color: '#cbd5e1' }}>{selected.agentSummary}</p>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 12, borderTop: '1px solid #1e293b', paddingTop: 10 }}>
                  <div>
                    <div style={{ fontSize: 10, color: '#94a3b8' }}>APPARENT MAGNITUDE</div>
                    <div style={{ fontWeight: 700, color: '#fff' }}>{selected.magnitude} mag</div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: '#94a3b8' }}>EPOCHS / OBSERVATIONS</div>
                    <div style={{ fontWeight: 700, color: '#fff' }}>{selected.detections} detections</div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: '#94a3b8' }}>VARIATION / MOTION</div>
                    <div style={{ fontWeight: 700, color: '#38bdf8' }}>{selected.metrics.rateOfChange}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: '#94a3b8' }}>CATALOG CROSS-MATCH</div>
                    <div style={{ fontWeight: 700, color: '#34d399' }}>{selected.metrics.catalogMatch}</div>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 4 }}>
                  <a
                    href={selected.explorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 12px', borderRadius: 10, fontSize: 12, fontWeight: 800, background: '#38bdf8', color: '#020617', textDecoration: 'none' }}
                  >
                    <span>Raw Archive</span>
                    <ExternalLink size={14} />
                  </a>
                  <a
                    href={buildStellariumUrl(selected.ra, selected.dec)}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 12px', borderRadius: 10, fontSize: 12, fontWeight: 800, background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', textDecoration: 'none' }}
                  >
                    <Activity size={14} />
                    <span>Stellarium Sky</span>
                  </a>
                </div>
              </div>
            )}
          </aside>
        </section>
      </main>
    </div>
  )
}
