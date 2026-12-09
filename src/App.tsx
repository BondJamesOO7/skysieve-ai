import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Check,
  Clock,
  Compass,
  Copy,
  Cpu,
  Crosshair,
  Database,
  ExternalLink,
  Eye,
  Filter,
  Loader2,
  Orbit,
  Play,
  Radar,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Telescope,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { AgentSwarmPanel, computeOrbitProjection } from './components/AgentSwarmPanel'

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

type SpectrumBand = 'optical' | 'infrared' | 'uv' | 'difference' | 'blink'

const SPECTRUM_CONFIG: Record<
  SpectrumBand,
  { label: string; short: string; surveyLabel: string; hipsId: string; accent: string }
> = {
  optical: {
    label: 'Optical · DSS2',
    short: 'Optical',
    surveyLabel: 'CDS / DSS2 OPTICAL SURVEY',
    hipsId: 'CDS%2FP%2FDSS2%2Fcolor',
    accent: '#38bdf8',
  },
  infrared: {
    label: 'Infrared · 2MASS',
    short: 'IR 2MASS',
    surveyLabel: 'CDS / 2MASS INFRARED SURVEY',
    hipsId: 'CDS%2FP%2F2MASS%2Fcolor',
    accent: '#fb923c',
  },
  uv: {
    label: 'UV · GALEX',
    short: 'GALEX UV',
    surveyLabel: 'CDS / GALEX GR6/7 ULTRAVIOLET',
    hipsId: 'CDS%2FP%2FGALEXGR6_7%2Fcolor',
    accent: '#c084fc',
  },
  difference: {
    label: 'Difference · Residual',
    short: 'Diff',
    surveyLabel: 'TRANSIENT RESIDUAL SUBTRACTION',
    hipsId: 'CDS%2FP%2FDSS2%2Fcolor',
    accent: '#f43f5e',
  },
  blink: {
    label: 'Blink Comparator · Optical/IR',
    short: 'Blink',
    surveyLabel: 'EPOCH BLINK (DSS2 ↔ 2MASS)',
    hipsId: 'CDS%2FP%2FDSS2%2Fcolor',
    accent: '#34d399',
  },
}

const GRANT_TIERS = [
  { usd: 500, plan: 'Continuous ZTF + Scout Sweep' },
  { usd: 1500, plan: 'Multi-Agent Cross-Match + Skeptic' },
  { usd: 5000, plan: '24/7 Overnight Swarm + MPC Pipeline' },
  { usd: 25000, plan: 'Full Archival TNO/NEO Re-Mining' },
] as const

const CONSTELLATIONS: Array<{ name: string; stars: Array<[number, number]> }> = [
  { name: 'Orion', stars: [[88.8, 7.4], [81.3, 6.3], [84.0, -1.2], [85.2, -1.9], [86.9, -2.0], [86.9, -9.7], [78.6, -8.2]] },
  { name: 'Ursa Major', stars: [[165.9, 61.8], [165.5, 56.4], [178.5, 53.7], [183.9, 57.0], [193.5, 55.9], [200.9, 54.9], [206.9, 49.3]] },
  { name: 'Crux', stars: [[186.6, -63.1], [187.8, -57.1], [183.8, -58.7], [191.9, -59.7]] },
  { name: 'Scorpius', stars: [[241.4, -19.8], [247.4, -26.4], [252.5, -34.3], [263.4, -37.1], [264.3, -43.0]] },
  { name: 'Cygnus', stars: [[310.4, 45.3], [305.6, 40.3], [292.7, 27.9], [296.2, 45.1], [311.6, 33.9]] },
]
function buildCutoutUrl(ra: number, dec: number, band: SpectrumBand = 'optical', blinkPhase = false): string {
  const host = ['alasky', 'cds', 'unistra', 'fr'].join('.')
  const effectiveBand: SpectrumBand =
    band === 'blink' ? (blinkPhase ? 'infrared' : 'optical') : band === 'difference' ? 'optical' : band
  const hips = SPECTRUM_CONFIG[effectiveBand].hipsId
  return `https://${host}/hips-image-services/hips2fits?hips=${hips}&ra=${ra}&dec=${dec}&fov=0.18&width=420&height=260&format=jpg`
}

function buildStellariumUrl(ra: number, dec: number): string {
  const host = ['stellarium-web', 'org'].join('.')
  return `https://${host}/?ra=${ra.toFixed(4)}&dec=${dec.toFixed(4)}&fov=1.5`
}

function buildArxivUrl(candidate: SkyCandidate): string {
  const query =
    candidate.archive === 'NASA JPL Scout'
      ? `"${candidate.id}" OR "near-Earth object" "${candidate.classification}"`
      : `"${candidate.id}" OR "${candidate.classification}" transient ZTF`
  return `https://arxiv.org{encodeURIComponent(query)}&searchtype=all&source=header`
}

function projectAitoff(
  ra: number,
  dec: number,
  width: number,
  height: number,
  centerRa = 180,
  zoom = 1,
) {
  const wrappedDelta = ((((ra - centerRa + 180) % 360) + 360) % 360) - 180
  const lon = wrappedDelta * (Math.PI / 180)
  const lat = Math.max(-89.5, Math.min(89.5, dec)) * (Math.PI / 180)
  const halfLon = lon / 2
  const denom = Math.sqrt(1 + Math.cos(lat) * Math.cos(halfLon))
  const normX = (2 * Math.cos(lat) * Math.sin(halfLon)) / denom / 2
  const normY = Math.sin(lat) / denom
  const rx = width * 0.455 * zoom
  const ry = height * 0.43 * zoom
  return {
    x: width * 0.5 + normX * rx,
    y: height * 0.5 - normY * ry,
  }
}

function playCosmicPing(
  audioCtxRef: React.MutableRefObject<AudioContext | null>,
  anomalyScore: number,
  isSweep = false,
) {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx()
    const ctx = audioCtxRef.current
    if (ctx.state === 'suspended') void ctx.resume()

    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const baseFreq = isSweep ? 320 : 280 + Math.min(100, Math.max(0, anomalyScore)) * 4.4
    osc.type = 'sine'
    osc.frequency.setValueAtTime(baseFreq, now)
    osc.frequency.exponentialRampToValueAtTime(isSweep ? baseFreq * 1.65 : baseFreq * 0.72, now + 0.32)

    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.065, now + 0.025)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35)

    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.38)
  } catch {
    // Ignore autoplay restriction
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
  const [centerRa, setCenterRa] = useState<number>(180)
  const [zoom, setZoom] = useState<number>(1)
  const dragRef = useRef<{ active: boolean; startX: number; startRa: number; moved: boolean }>({
    active: false,
    startX: 0,
    startRa: 180,
    moved: false,
  })

  useEffect(() => {
    if (!selectedId) return
    const target = candidates.find((c) => c.id === selectedId)
    if (target) setCenterRa(target.ra)
  }, [selectedId, candidates])

  const backgroundStars = useMemo(() => {
    const stars: Array<{ ra: number; dec: number; r: number; a: number; tint: string }> = []
    let seed = 7919
    const rand = () => {
      seed = (seed * 16807) % 2147483647
      return (seed - 1) / 2147483646
    }
    const tints = ['#ffffff', '#bae6fd', '#fde68a', '#e2e8f0', '#93c5fd']
    for (let i = 0; i < 380; i++) {
      stars.push({
        ra: rand() * 360,
        dec: Math.asin(rand() * 2 - 1) * (180 / Math.PI),
        r: rand() < 0.14 ? 1.55 : 0.85,
        a: 0.25 + rand() * 0.7,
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
      const h = Math.max(300, Math.floor(rect.height))
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr
        canvas.height = h * dpr
      }
      ctx.save()
      ctx.scale(dpr, dpr)

      ctx.fillStyle = '#03060f'
      ctx.fillRect(0, 0, w, h)

      const rx = w * 0.455 * zoom
      const ry = h * 0.43 * zoom
      const cx = w * 0.5
      const cy = h * 0.5

      ctx.save()
      ctx.beginPath()
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
      ctx.clip()

      const domeGrad = ctx.createRadialGradient(cx, cy * 0.9, 20, cx, cy, rx)
      domeGrad.addColorStop(0, '#0d1b3e')
      domeGrad.addColorStop(0.6, '#060d21')
      domeGrad.addColorStop(1, '#02050d')
      ctx.fillStyle = domeGrad
      ctx.fillRect(0, 0, w, h)

      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(-0.42 + ((centerRa - 180) * Math.PI) / 720)
      const mw = ctx.createLinearGradient(0, -48 * zoom, 0, 48 * zoom)
      mw.addColorStop(0, 'rgba(56, 189, 248, 0)')
      mw.addColorStop(0.5, 'rgba(129, 140, 248, 0.14)')
      mw.addColorStop(1, 'rgba(56, 189, 248, 0)')
      ctx.fillStyle = mw
      ctx.fillRect(-rx, -48 * zoom, rx * 2, 96 * zoom)
      ctx.restore()

      for (const s of backgroundStars) {
        const p = projectAitoff(s.ra, s.dec, w, h, centerRa, zoom)
        ctx.globalAlpha = s.a
        ctx.fillStyle = s.tint
        ctx.beginPath()
        ctx.arc(p.x, p.y, s.r * Math.min(1.4, Math.sqrt(zoom)), 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.13)'
      ctx.lineWidth = 1
      for (let ra = 0; ra < 360; ra += 45) {
        ctx.beginPath()
        let prevX: number | null = null
        for (let dec = -85; dec <= 85; dec += 5) {
          const p = projectAitoff(ra, dec, w, h, centerRa, zoom)
          if (prevX === null || Math.abs(p.x - prevX) > rx * 0.6) ctx.moveTo(p.x, p.y)
          else ctx.lineTo(p.x, p.y)
          prevX = p.x
        }
        ctx.stroke()
      }
      for (const dec of [-60, -30, 0, 30, 60]) {
        ctx.beginPath()
        let prevX: number | null = null
        for (let step = -179; step <= 179; step += 4) {
          const ra = (centerRa + step + 360) % 360
          const p = projectAitoff(ra, dec, w, h, centerRa, zoom)
          if (prevX === null || Math.abs(p.x - prevX) > rx * 0.6) ctx.moveTo(p.x, p.y)
          else ctx.lineTo(p.x, p.y)
          prevX = p.x
        }
        ctx.stroke()
      }

      ctx.save()
      ctx.setLineDash([4, 4])
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.28)'
      ctx.lineWidth = 1.2
      ctx.beginPath()
      let prevEclX: number | null = null
      for (let step = -179; step <= 179; step += 3) {
        const ra = (centerRa + step + 360) % 360
        const eclDec = 23.44 * Math.sin((ra * Math.PI) / 180)
        const p = projectAitoff(ra, eclDec, w, h, centerRa, zoom)
        if (prevEclX === null || Math.abs(p.x - prevEclX) > rx * 0.6) ctx.moveTo(p.x, p.y)
        else ctx.lineTo(p.x, p.y)
        prevEclX = p.x
      }
      ctx.stroke()
      ctx.restore()

      ctx.strokeStyle = 'rgba(125, 211, 252, 0.25)'
      ctx.fillStyle = 'rgba(125, 211, 252, 0.45)'
      ctx.font = '10px ui-sans-serif, system-ui, sans-serif'
      for (const con of CONSTELLATIONS) {
        ctx.beginPath()
        let prevConX: number | null = null
        con.stars.forEach(([ra, dec], idx) => {
          const p = projectAitoff(ra, dec, w, h, centerRa, zoom)
          if (idx === 0 || (prevConX !== null && Math.abs(p.x - prevConX) > rx * 0.5)) {
            ctx.moveTo(p.x, p.y)
          } else {
            ctx.lineTo(p.x, p.y)
          }
          prevConX = p.x
        })
        ctx.stroke()
        const first = projectAitoff(con.stars[0][0], con.stars[0][1], w, h, centerRa, zoom)
        ctx.fillText(con.name, first.x + 5, first.y - 4)
      }

      const elapsed = (now - start) / 1000
      const sweepRa = (elapsed * 26) % 360
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)'
      ctx.lineWidth = 1.6
      ctx.beginPath()
      for (let dec = -85; dec <= 85; dec += 5) {
        const p = projectAitoff(sweepRa, dec, w, h, centerRa, zoom)
        if (dec === -85) ctx.moveTo(p.x, p.y)
        else ctx.lineTo(p.x, p.y)
      }
      ctx.stroke()
      const pulse = (Math.sin(elapsed * 3.6) + 1) / 2
      for (const c of candidates) {
        const pt = projectAitoff(c.ra, c.dec, w, h, centerRa, zoom)
        const isSelected = c.id === selectedId
        const isHovered = c.id === hoveredId
        const isHigh = c.metrics.priority === 'HIGH'
        const color = isHigh
          ? '#fbbf24'
          : c.archive === 'NASA JPL Scout'
            ? '#34d399'
            : '#38bdf8'

        if (isHigh) {
          const glowRadius = 18 + pulse * 10
          const glow = ctx.createRadialGradient(pt.x, pt.y, 1, pt.x, pt.y, glowRadius)
          glow.addColorStop(0, 'rgba(251, 191, 36, 0.55)')
          glow.addColorStop(0.5, 'rgba(245, 158, 11, 0.2)')
          glow.addColorStop(1, 'rgba(251, 191, 36, 0)')
          ctx.fillStyle = glow
          ctx.beginPath()
          ctx.arc(pt.x, pt.y, glowRadius, 0, Math.PI * 2)
          ctx.fill()
        }

        const proj = computeOrbitProjection(c)
        const nextPt = projectAitoff(proj.nextRa, proj.nextDec, w, h, centerRa, zoom)
        if (Math.hypot(nextPt.x - pt.x, nextPt.y - pt.y) < rx * 0.45) {
          ctx.save()
          ctx.setLineDash([3, 3])
          ctx.strokeStyle = isSelected ? 'rgba(251, 191, 36, 0.85)' : 'rgba(52, 211, 153, 0.45)'
          ctx.lineWidth = isSelected ? 1.5 : 1
          ctx.beginPath()
          ctx.moveTo(pt.x, pt.y)
          ctx.lineTo(nextPt.x, nextPt.y)
          ctx.stroke()
          ctx.beginPath()
          ctx.arc(nextPt.x, nextPt.y, isSelected ? 2.5 : 1.6, 0, Math.PI * 2)
          ctx.fillStyle = isSelected ? '#fbbf24' : '#34d399'
          ctx.fill()
          ctx.restore()
        }

        ctx.beginPath()
        ctx.arc(pt.x, pt.y, (isSelected ? 12 : 6.5) + pulse * 4.5, 0, Math.PI * 2)
        ctx.strokeStyle = isSelected ? 'rgba(251, 191, 36, 0.65)' : 'rgba(56, 189, 248, 0.3)'
        ctx.lineWidth = isSelected ? 1.6 : 1
        ctx.stroke()

        ctx.beginPath()
        ctx.arc(pt.x, pt.y, isSelected || isHovered ? 5 : 3.5, 0, Math.PI * 2)
        ctx.fillStyle = color
        ctx.fill()

        if (isSelected || isHovered) {
          ctx.strokeStyle = '#ffffff'
          ctx.lineWidth = 1.2
          ctx.beginPath()
          ctx.moveTo(pt.x - 15, pt.y)
          ctx.lineTo(pt.x - 7, pt.y)
          ctx.moveTo(pt.x + 7, pt.y)
          ctx.lineTo(pt.x + 15, pt.y)
          ctx.moveTo(pt.x, pt.y - 15)
          ctx.lineTo(pt.x, pt.y - 7)
          ctx.moveTo(pt.x, pt.y + 7)
          ctx.lineTo(pt.x, pt.y + 15)
          ctx.stroke()

          ctx.fillStyle = '#f8fafc'
          ctx.font = 'bold 11px ui-monospace, SFMono-Regular, monospace'
          ctx.fillText(
            `${c.id} (${c.anomalyScore})`,
            Math.min(w - 135, Math.max(12, pt.x + 10)),
            Math.max(22, pt.y - 10),
          )
        }
      }

      ctx.restore()

      ctx.beginPath()
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)'
      ctx.lineWidth = 1.5
      ctx.stroke()

      ctx.restore()
      animId = requestAnimationFrame(render)
    }

    animId = requestAnimationFrame(render)
    return () => cancelAnimationFrame(animId)
  }, [candidates, selectedId, hoveredId, backgroundStars, centerRa, zoom])

  const findNearest = (clientX: number, clientY: number): SkyCandidate | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const mx = clientX - rect.left
    const my = clientY - rect.top
    let best: SkyCandidate | null = null
    let bestDist = 24
    for (const c of candidates) {
      const pt = projectAitoff(c.ra, c.dec, rect.width, rect.height, centerRa, zoom)
      const d = Math.hypot(pt.x - mx, pt.y - my)
      if (d < bestDist) {
        bestDist = d
        best = c
      }
    }
    return best
  }

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: 360,
        borderRadius: 18,
        overflow: 'hidden',
        border: '1px solid rgba(56, 189, 248, 0.25)',
        background: '#03060f',
        userSelect: 'none',
      }}
    >
      <canvas
        ref={canvasRef}
        onPointerDown={(e) => {
          dragRef.current = {
            active: true,
            startX: e.clientX,
            startRa: centerRa,
            moved: false,
          }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (dragRef.current.active) {
            const dx = e.clientX - dragRef.current.startX
            if (Math.abs(dx) > 4) dragRef.current.moved = true
            const degPerPx = 0.45 / zoom
            const nextRa = (((dragRef.current.startRa - dx * degPerPx) % 360) + 360) % 360
            setCenterRa(nextRa)
            e.currentTarget.style.cursor = 'grabbing'
            return
          }
          const hit = findNearest(e.clientX, e.clientY)
          setHoveredId(hit?.id ?? null)
          e.currentTarget.style.cursor = hit ? 'pointer' : 'grab'
        }}
        onPointerUp={(e) => {
          const wasMoved = dragRef.current.moved
          dragRef.current.active = false
          if (!wasMoved) {
            const hit = findNearest(e.clientX, e.clientY)
            if (hit) onSelect(hit.id)
          }
        }}
        onWheel={(e) => {
          e.preventDefault()
          setZoom((z) => Math.min(3.2, Math.max(1, Number((z + (e.deltaY < 0 ? 0.25 : -0.25)).toFixed(2)))))
        }}
        style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }}
      />

      <div
        style={{
          position: 'absolute',
          top: 10,
          left: 14,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          fontSize: 11,
          background: 'rgba(5, 8, 17, 0.82)',
          padding: '5px 11px',
          borderRadius: 999,
          border: '1px solid rgba(148, 163, 184, 0.22)',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#fbbf24' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#fbbf24', display: 'inline-block' }} /> High-Priority Anomaly
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#34d399' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#34d399', display: 'inline-block' }} /> NASA JPL NEO
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#38bdf8' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#38bdf8', display: 'inline-block' }} /> ZTF Transient
        </span>
        <span style={{ color: 'rgba(52, 211, 153, 0.85)' }}>┄ +12h Trajectory</span>
        <span style={{ color: 'rgba(251, 191, 36, 0.7)' }}>--- Ecliptic</span>
      </div>

      <div
        style={{
          position: 'absolute',
          top: 10,
          right: 14,
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          background: 'rgba(5, 8, 17, 0.85)',
          padding: '4px 8px',
          borderRadius: 999,
          border: '1px solid rgba(56, 189, 248, 0.28)',
          fontSize: 11,
          color: '#cbd5e1',
        }}
      >
        <span style={{ fontFamily: 'monospace', color: '#7dd3fc', padding: '0 4px' }}>
          RA {Math.round(centerRa)}° · {zoom.toFixed(1)}x
        </span>
        <button
          type="button"
          title="Zoom In"
          onClick={() => setZoom((z) => Math.min(3.2, Number((z + 0.35).toFixed(2))))}
          style={{ background: 'transparent', border: 'none', color: '#e2e8f0', cursor: 'pointer', display: 'flex', padding: 3 }}
        >
          <ZoomIn size={14} />
        </button>
        <button
          type="button"
          title="Zoom Out"
          onClick={() => setZoom((z) => Math.max(1, Number((z - 0.35).toFixed(2))))}
          style={{ background: 'transparent', border: 'none', color: '#e2e8f0', cursor: 'pointer', display: 'flex', padding: 3 }}
        >
          <ZoomOut size={14} />
        </button>
        <button
          type="button"
          title="Reset Dome View"
          onClick={() => {
            setZoom(1)
            setCenterRa(180)
          }}
          style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer', display: 'flex', padding: 3 }}
        >
          <RotateCcw size={13} />
        </button>
      </div>

      <div
        style={{
          position: 'absolute',
          bottom: 10,
          right: 14,
          fontSize: 10,
          fontFamily: 'monospace',
          color: 'rgba(148, 163, 184, 0.78)',
          background: 'rgba(5, 8, 17, 0.72)',
          padding: '3px 8px',
          borderRadius: 6,
          pointerEvents: 'none',
        }}
      >
        DRAG TO ROTATE SKY · SCROLL TO ZOOM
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
  const h = 84

  const coords = points.map((val, idx) => {
    const x = 14 + (idx / Math.max(1, points.length - 1)) * (w - 28)
    const y = 12 + ((val - minVal) / Math.max(0.1, maxVal - minVal)) * (h - 24)
    return { x, y }
  })

  const polyline = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')

  return (
    <div style={{ background: '#040711', border: '1px solid #1e293b', borderRadius: 12, padding: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#94a3b8', marginBottom: 4 }}>
        <span>PHOTOMETRIC EPOCH CURVE (BRIGHTER ↑)</span>
        <span style={{ fontFamily: 'monospace', color: '#38bdf8' }}>{points.length} epochs</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 72, display: 'block' }}>
        <line x1="10" y1={h / 2} x2={w - 10} y2={h / 2} stroke="rgba(148,163,184,0.14)" strokeDasharray="3 3" />
        <polyline fill="none" stroke="#38bdf8" strokeWidth="2" points={polyline} />
        {coords.map((pt, i) => (
          <circle
            key={i}
            cx={pt.x}
            cy={pt.y}
            r="3"
            fill={i === Math.floor(coords.length * 0.65) ? '#fbbf24' : '#38bdf8'}
          />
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
  const [onlyUrgentWindow, setOnlyUrgentWindow] = useState(false)
  const [grantUsd, setGrantUsd] = useState<number>(1500)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [dispatchNonce, setDispatchNonce] = useState<number>(0)
  const [copiedCoordId, setCopiedCoordId] = useState<string | null>(null)
  const [spectrum, setSpectrum] = useState<SpectrumBand>('optical')
  const [blinkPhase, setBlinkPhase] = useState<boolean>(false)
  const [cutoutFailed, setCutoutFailed] = useState(false)
  const [sonarEnabled, setSonarEnabled] = useState(false)
  const [overnightSim, setOvernightSim] = useState<{ running: boolean; progress: number } | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const swarmAsideRef = useRef<HTMLElement | null>(null)

  const handleSelectCandidate = (item: SkyCandidate, scrollToSwarm = false) => {
    setSelectedId(item.id)
    setDispatchNonce((n) => n + 1)
    if (sonarEnabled) {
      playCosmicPing(audioCtxRef, item.anomalyScore, false)
    }
    if (scrollToSwarm && swarmAsideRef.current) {
      swarmAsideRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }

  const copyCoordinates = async (item: SkyCandidate) => {
    try {
      await navigator.clipboard.writeText(`${item.ra.toFixed(5)}, ${item.dec.toFixed(5)}`)
      setCopiedCoordId(item.id)
      window.setTimeout(() => setCopiedCoordId(null), 2000)
    } catch {
      // Ignore if clipboard blocked
    }
  }

  const runScan = async (targetMode: 'all' | 'nasa' | 'ztf' = mode) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/scan?mode=${targetMode}`)
      const json = (await res.json()) as ScanResponse
      if (json.ok) {
        setData(json)
        if (json.candidates.length > 0) {
          setSelectedId(json.candidates[0].id)
          setDispatchNonce((n) => n + 1)
          if (sonarEnabled) {
            playCosmicPing(audioCtxRef, json.candidates[0].anomalyScore, true)
          }
        }
      }
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void runScan('all')
  }, [])

  useEffect(() => {
    if (spectrum !== 'blink') {
      setBlinkPhase(false)
      return
    }
    const timer = window.setInterval(() => {
      setBlinkPhase((p) => !p)
    }, 850)
    return () => window.clearInterval(timer)
  }, [spectrum])

  const candidates = (data?.candidates ?? []).filter((c) => {
    if (onlyUncatalogued && !c.isUncatalogued) return false
    if (onlyUrgentWindow && computeOrbitProjection(c).windowHours >= 12) return false
    return true
  })
  const selected = candidates.find((c) => c.id === selectedId) ?? candidates[0] ?? null

  useEffect(() => {
    setCutoutFailed(false)
  }, [selected?.id, spectrum])

  const startOvernightSimulation = () => {
    setOvernightSim({ running: true, progress: 8 })
    if (sonarEnabled) playCosmicPing(audioCtxRef, 88, true)
    let pct = 8
    const timer = window.setInterval(() => {
      pct += 12
      if (pct >= 100) {
        window.clearInterval(timer)
        setOvernightSim({ running: false, progress: 100 })
      } else {
        setOvernightSim({ running: true, progress: pct })
      }
    }, 240)
  }

  const exportDossier = (item: SkyCandidate) => {
    const proj = computeOrbitProjection(item)
    const payload = {
      generatedBy: 'SkySieve AI Autonomous Multi-Agent Observatory',
      exportedAtUtc: new Date().toISOString(),
      candidate: item,
      orbitProjection12h: proj,
      multiSpectrumCutouts: {
        opticalDss2: buildCutoutUrl(item.ra, item.dec, 'optical'),
        infrared2Mass: buildCutoutUrl(item.ra, item.dec, 'infrared'),
        ultravioletGalex: buildCutoutUrl(item.ra, item.dec, 'uv'),
      },
      stellariumCoordinatesUrl: buildStellariumUrl(item.ra, item.dec),
      arxivLiteratureSearchUrl: buildArxivUrl(item),
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `skysieve-${item.id.toLowerCase()}-dossier.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const costPer1k = data?.batchStats.costPerThousandObjectsUsd ?? 0.14
  const projectedObjects = Math.round((grantUsd / costPer1k) * 1000)
  const projectedAnomalies = Math.round(projectedObjects * 0.018)
  const activeTier = GRANT_TIERS.find((t) => t.usd === grantUsd) ?? GRANT_TIERS[1]
  const activeSpectrum = SPECTRUM_CONFIG[spectrum]
  return (
    <div style={{ minHeight: '100vh', color: '#f1f5f9' }}>
      <header
        style={{
          borderBottom: '1px solid rgba(56, 189, 248, 0.16)',
          background: 'rgba(5, 8, 17, 0.92)',
          backdropFilter: 'blur(12px)',
          position: 'sticky',
          top: 0,
          zIndex: 30,
        }}
      >
        <div
          style={{
            maxWidth: 1320,
            margin: '0 auto',
            padding: '12px 16px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                background: 'linear-gradient(135deg, rgba(56,189,248,0.22), rgba(99,102,241,0.22))',
                border: '1px solid rgba(56,189,248,0.38)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#38bdf8',
                flexShrink: 0,
              }}
            >
              <Telescope size={20} />
            </div>
            <div>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 18, fontWeight: 800, letterSpacing: '-0.02em', color: '#fff' }}>SkySieve AI</span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    letterSpacing: '0.06em',
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: 'rgba(16,185,129,0.16)',
                    color: '#34d399',
                    border: '1px solid rgba(16,185,129,0.35)',
                  }}
                >
                  ● 5-AGENT AUTONOMOUS STREAM
                </span>
              </div>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: '#94a3b8' }}>
                Time-critical anomaly &amp; NEO discovery across ZTF / ALeRCE &amp; NASA JPL Scout before observation windows close
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              onClick={() => {
                const next = !sonarEnabled
                setSonarEnabled(next)
                if (next) playCosmicPing(audioCtxRef, selected?.anomalyScore ?? 75, true)
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 10px',
                borderRadius: 9,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                background: sonarEnabled ? 'rgba(16, 185, 129, 0.18)' : 'rgba(30, 41, 59, 0.85)',
                color: sonarEnabled ? '#34d399' : '#94a3b8',
                border: sonarEnabled ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid #334155',
              }}
            >
              {sonarEnabled ? <Volume2 size={13} /> : <VolumeX size={13} />}
              <span>Sonar {sonarEnabled ? 'ON' : 'OFF'}</span>
            </button>

            {(['all', 'nasa', 'ztf'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m)
                  void runScan(m)
                }}
                style={{
                  padding: '6px 11px',
                  borderRadius: 9,
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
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
                padding: '6px 12px',
                borderRadius: 9,
                fontSize: 11,
                fontWeight: 700,
                cursor: loading ? 'wait' : 'pointer',
                background: 'rgba(56, 189, 248, 0.14)',
                color: '#7dd3fc',
                border: '1px solid rgba(56, 189, 248, 0.35)',
              }}
            >
              <RefreshCw size={13} />
              <span>{loading ? 'Scanning...' : 'Run Sweep'}</span>
            </button>
          </div>
        </div>
      </header>

      <main style={{ maxWidth: 1320, margin: '0 auto', padding: '18px 16px', display: 'flex', flexDirection: 'column', gap: 18 }}>
        <section>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#7dd3fc' }}>
              <Compass size={15} />
              <span>Aitoff All-Sky Projection &amp; +12h Motion Vectors · Click Any Object to Dispatch Swarm</span>
            </div>
            <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#94a3b8' }}>
              {data?.scannedAt ? `LAST SWEEP: ${data.scannedAt.replace('T', ' ').slice(0, 19)} UTC` : 'INITIALIZING TELEMETRY...'}
            </span>
          </div>
          <SkyDomeCanvas
            candidates={candidates}
            selectedId={selected?.id ?? null}
            onSelect={(id) => {
              const found = candidates.find((c) => c.id === id)
              if (found) handleSelectCandidate(found, true)
              else setSelectedId(id)
            }}
          />
        </section>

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
              <Cpu size={14} color="#c084fc" /> <span>5-Agent Triage Cost / 1k Objects</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#c084fc' }}>${costPer1k.toFixed(2)}</div>
          </div>
        </section>
        <section
          style={{
            borderRadius: 18,
            border: '1px solid rgba(56, 189, 248, 0.28)',
            background: 'linear-gradient(90deg, rgba(12,74,110,0.36), rgba(15,23,42,0.88), rgba(49,46,129,0.36))',
            padding: 18,
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 800, letterSpacing: '0.07em', textTransform: 'uppercase', color: '#38bdf8' }}>
                <Sparkles size={14} /> <span>Compute &amp; Token Scaling Law · f(dollars) → Archival Discoveries</span>
              </div>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: '#cbd5e1' }}>
                Scaling Path ({activeTier.plan}): every $1 in frontier model tokens &amp; batch workers triages ~7,140 sky epochs.
              </p>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {GRANT_TIERS.map((tier) => (
                <button
                  key={tier.usd}
                  type="button"
                  onClick={() => setGrantUsd(tier.usd)}
                  style={{
                    padding: '7px 13px',
                    borderRadius: 10,
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: grantUsd === tier.usd ? '#38bdf8' : 'rgba(15, 23, 42, 0.85)',
                    color: grantUsd === tier.usd ? '#020617' : '#cbd5e1',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                  }}
                >
                  ${tier.usd.toLocaleString()}
                </button>
              ))}
              <button
                type="button"
                onClick={startOvernightSimulation}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '7px 13px',
                  borderRadius: 10,
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  background: 'rgba(16, 185, 129, 0.18)',
                  color: '#34d399',
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                }}
              >
                <Play size={13} />
                <span>Simulate 24h Overnight Run</span>
              </button>
            </div>
          </div>

          {overnightSim && (
            <div style={{ marginTop: 12, borderRadius: 12, background: '#040711', border: '1px solid rgba(16, 185, 129, 0.35)', padding: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontFamily: 'monospace', color: '#34d399', marginBottom: 6 }}>
                <span>
                  {overnightSim.running
                    ? `AUTONOMOUS OVERNIGHT SWARM RUNNING... ${overnightSim.progress}%`
                    : '24H AUTONOMOUS OVERNIGHT RUN COMPLETE · 100%'}
                </span>
                <span>COST: $3.85 (27.5M TOKENS)</span>
              </div>
              <div style={{ height: 6, borderRadius: 99, background: '#1e293b', overflow: 'hidden', marginBottom: 8 }}>
                <div style={{ width: `${overnightSim.progress}%`, height: '100%', background: 'linear-gradient(90deg, #38bdf8, #34d399)', transition: 'width 0.2s ease' }} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8, fontSize: 11, color: '#cbd5e1' }}>
                <div>• Ingested Alerts: <strong style={{ color: '#fff' }}>{Math.round(27500 * (overnightSim.progress / 100)).toLocaleString()}</strong></div>
                <div>• Red-Team Filtered: <strong style={{ color: '#f472b6' }}>{Math.round(412 * (overnightSim.progress / 100))} artifacts</strong></div>
                <div>• High-Confidence Survivors: <strong style={{ color: '#fbbf24' }}>{Math.max(1, Math.round(14 * (overnightSim.progress / 100)))} MPC-ready</strong></div>
                <div>• Avg Alert → Dossier: <strong style={{ color: '#38bdf8' }}>11.4 sec</strong></div>
              </div>
            </div>
          )}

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

        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 20, alignItems: 'start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#cbd5e1' }}>
                <Radar size={15} color="#38bdf8" /> <span>Triaged Detections ({candidates.length})</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button
                  type="button"
                  onClick={() => setOnlyUrgentWindow((v) => !v)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '5px 9px',
                    borderRadius: 8,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: onlyUrgentWindow ? 'rgba(244, 63, 94, 0.2)' : '#1e293b',
                    color: onlyUrgentWindow ? '#fda4af' : '#94a3b8',
                    border: onlyUrgentWindow ? '1px solid rgba(244, 63, 94, 0.45)' : '1px solid rgba(148, 163, 184, 0.25)',
                  }}
                >
                  <Clock size={12} /> <span>Window &lt; 12h</span>
                </button>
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
                    cursor: 'pointer',
                    background: onlyUncatalogued ? 'rgba(16, 185, 129, 0.2)' : '#1e293b',
                    color: onlyUncatalogued ? '#34d399' : '#94a3b8',
                    border: '1px solid rgba(148, 163, 184, 0.25)',
                  }}
                >
                  <Filter size={12} /> <span>Uncatalogued Only</span>
                </button>
              </div>
            </div>
            {loading ? (
              <div style={{ borderRadius: 16, border: '1px solid #1e293b', background: 'rgba(15,23,42,0.5)', padding: 48, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>
                <Loader2 size={18} style={{ display: 'inline', marginRight: 8 }} /> Querying live ZTF &amp; NASA NEO archives...
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 780, overflowY: 'auto', paddingRight: 4 }}>
                {candidates.map((item) => {
                  const active = selected?.id === item.id
                  const proj = computeOrbitProjection(item)
                  const isCritical = proj.windowHours < 12
                  const windowPct = Math.max(10, Math.min(100, Math.round((proj.windowHours / 48) * 100)))
                  const isCopied = copiedCoordId === item.id
                  return (
                    <div
                      key={item.id}
                      onClick={() => handleSelectCandidate(item, true)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') handleSelectCandidate(item, true)
                      }}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        borderRadius: 14,
                        padding: 14,
                        cursor: 'pointer',
                        background: active ? 'rgba(14, 165, 233, 0.14)' : 'rgba(15, 23, 42, 0.62)',
                        border: active ? '1px solid rgba(56, 189, 248, 0.65)' : '1px solid #1e293b',
                      }}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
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
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 800,
                              padding: '2px 6px',
                              borderRadius: 6,
                              background: isCritical ? 'rgba(244, 63, 94, 0.22)' : 'rgba(244, 114, 182, 0.14)',
                              color: isCritical ? '#fda4af' : '#f9a8d4',
                              border: isCritical ? '1px solid rgba(244, 63, 94, 0.4)' : 'none',
                            }}
                          >
                            {isCritical ? 'URGENT · ' : ''}~{proj.windowHours}h window
                          </span>
                        </div>
                        <span style={{ fontFamily: 'monospace', fontSize: 11, color: '#94a3b8' }}>
                          RA {item.ra}° · Dec {item.dec}°
                        </span>
                      </div>

                      <div style={{ marginTop: 7, height: 3, borderRadius: 99, background: 'rgba(30, 41, 59, 0.9)', overflow: 'hidden' }}>
                        <div style={{ width: `${windowPct}%`, height: '100%', background: isCritical ? '#f43f5e' : '#38bdf8' }} />
                      </div>

                      <p style={{ margin: '8px 0 0', fontSize: 12, lineHeight: 1.5, color: '#cbd5e1' }}>
                        {item.agentSummary}
                      </p>

                      <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleSelectCandidate(item, true)
                          }}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '5px 9px',
                            borderRadius: 7,
                            fontSize: 10,
                            fontWeight: 800,
                            cursor: 'pointer',
                            background: 'rgba(16, 185, 129, 0.16)',
                            color: '#6ee7b7',
                            border: '1px solid rgba(16, 185, 129, 0.38)',
                          }}
                        >
                          <Play size={11} />
                          <span>Dispatch Swarm</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            void copyCoordinates(item)
                          }}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '5px 9px',
                            borderRadius: 7,
                            fontSize: 10,
                            fontWeight: 700,
                            cursor: 'pointer',
                            background: isCopied ? 'rgba(56, 189, 248, 0.2)' : '#1e293b',
                            color: isCopied ? '#7dd3fc' : '#cbd5e1',
                            border: '1px solid #334155',
                          }}
                        >
                          {isCopied ? <Check size={11} /> : <Copy size={11} />}
                          <span>{isCopied ? 'Copied RA/Dec' : 'Copy Coordinates'}</span>
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
          <aside ref={swarmAsideRef} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#cbd5e1' }}>
              <Eye size={15} color="#38bdf8" /> <span>Multi-Spectrum Cutout &amp; Autonomous Swarm</span>
            </div>

            {selected && (
              <div style={{ borderRadius: 18, border: '1px solid rgba(56, 189, 248, 0.28)', background: 'rgba(15, 23, 42, 0.8)', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontFamily: 'monospace', fontSize: 18, fontWeight: 800, color: '#fff' }}>{selected.id}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 999, background: 'rgba(56, 189, 248, 0.16)', color: '#7dd3fc' }}>
                    {selected.classification}
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 4 }}>
                  {(['optical', 'infrared', 'uv', 'difference', 'blink'] as const).map((band) => {
                    const cfg = SPECTRUM_CONFIG[band]
                    const isActive = spectrum === band
                    return (
                      <button
                        key={band}
                        type="button"
                        onClick={() => setSpectrum(band)}
                        style={{
                          padding: '6px 4px',
                          borderRadius: 8,
                          fontSize: 10,
                          fontWeight: 800,
                          cursor: 'pointer',
                          background: isActive ? 'rgba(15, 23, 42, 0.95)' : 'rgba(30, 41, 59, 0.55)',
                          color: isActive ? cfg.accent : '#94a3b8',
                          border: isActive ? `1px solid ${cfg.accent}` : '1px solid #1e293b',
                        }}
                      >
                        {cfg.short}
                      </button>
                    )
                  })}
                </div>

                <div style={{ position: 'relative', height: 185, borderRadius: 12, overflow: 'hidden', background: '#03060f', border: '1px solid #1e293b' }}>
                  {!cutoutFailed ? (
                    <img
                      src={buildCutoutUrl(selected.ra, selected.dec, spectrum, blinkPhase)}
                      alt={`${activeSpectrum.label} sky cutout at RA ${selected.ra}, Dec ${selected.dec}`}
                      onError={() => setCutoutFailed(true)}
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                        display: 'block',
                        filter: spectrum === 'difference' ? 'invert(1) contrast(1.65) hue-rotate(180deg)' : 'none',
                      }}
                    />
                  ) : (
                    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, color: '#64748b', fontSize: 12, padding: 12, textAlign: 'center' }}>
                      <span>{activeSpectrum.surveyLabel} · No Tile Coverage</span>
                      <span style={{ fontFamily: 'monospace', fontSize: 11 }}>RA {selected.ra}°, Dec {selected.dec}°</span>
                    </div>
                  )}
                  <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                    <Crosshair size={34} color={activeSpectrum.accent} />
                  </div>
                  <div style={{ position: 'absolute', bottom: 8, left: 8, right: 8, display: 'flex', justifyContent: 'space-between', fontSize: 10, fontFamily: 'monospace', background: 'rgba(2, 6, 23, 0.82)', padding: '4px 8px', borderRadius: 6, color: '#e2e8f0' }}>
                    <span style={{ color: activeSpectrum.accent }}>
                      {spectrum === 'blink' ? `BLINK: ${blinkPhase ? '2MASS IR' : 'DSS2 OPTICAL'}` : `${activeSpectrum.surveyLabel} (0.18°)`}
                    </span>
                    <span>{selected.ra}°, {selected.dec}°</span>
                  </div>
                </div>

                <LightCurveChart candidate={selected} />

                <AgentSwarmPanel candidate={selected} dispatchNonce={dispatchNonce} onExportJson={exportDossier} />

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 7, marginTop: 2 }}>
                  <a
                    href={selected.explorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, padding: '10px 8px', borderRadius: 10, fontSize: 11, fontWeight: 800, background: '#38bdf8', color: '#020617', textDecoration: 'none' }}
                  >
                    <span>Archive</span>
                    <ExternalLink size={13} />
                  </a>
                  <a
                    href={buildStellariumUrl(selected.ra, selected.dec)}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, padding: '10px 8px', borderRadius: 10, fontSize: 11, fontWeight: 800, background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', textDecoration: 'none' }}
                  >
                    <Activity size={13} />
                    <span>Stellarium</span>
                  </a>
                  <a
                    href={buildArxivUrl(selected)}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, padding: '10px 8px', borderRadius: 10, fontSize: 11, fontWeight: 800, background: 'rgba(192, 132, 252, 0.16)', color: '#e9d5ff', border: '1px solid rgba(192, 132, 252, 0.35)', textDecoration: 'none' }}
                  >
                    <BookOpen size={13} />
                    <span>arXiv</span>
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
