import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  Filter,
  FlaskConical,
  Info,
  Loader2,
  Orbit,
  Pause,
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
import type { ExplainResponse, MeasuredTokenStats, ScanResponse, SkyCandidate } from '../api/_lib/types'
import { ArchivalBacktestPanel } from './components/ArchivalBacktestPanel'
import { CandidateEvidenceAside } from './components/CandidateEvidenceAside'
import { CONSTELLATIONS, GlobalStyles, Landing, projectAitoff, SOURCES, STAGES } from './components/Landing'
import { I18nProvider, LanguageSelect, splitLead, useI18n } from './components/i18n'
import ObservatoryTransition from './components/ObservatoryTransition'
import {
  computePlus12hPosition,
  DEFAULT_OBSERVATORY,
  type ObserverLocation,
  type VisibilityReport,
} from './lib/astronomy'

const REPO_URL = 'https://github.com/BondJamesOO7/skysieve-ai'

type Route = 'landing' | 'observatory' | 'benchmark' | 'about' | 'object'
type View = Exclude<Route, 'landing'>

const ROUTE_HASH: Record<Route, string> = {
  landing: '#/',
  observatory: '#/observatory',
  benchmark: '#/benchmark',
  about: '#/about',
  object: '#/observatory',
}

function parseHash(hash: string): { route: Route; objectId: string | null } {
  const parts = hash.replace(/^#\/?/, '').split(/[?&]/)[0].split('/')
  const key = (parts[0] || '').toLowerCase()
  if (key === 'object' && parts[1]) {
    let id = parts[1]
    try {
      id = decodeURIComponent(id)
    } catch {
      // keep the raw value
    }
    return { route: 'object', objectId: id }
  }
  if (key === 'observatory' || key === 'benchmark' || key === 'about') return { route: key, objectId: null }
  return { route: 'landing', objectId: null }
}

const TABS: Array<{ id: View; label: string; icon: typeof Compass }> = [
  { id: 'observatory', label: 'Observatory', icon: Compass },
  { id: 'benchmark', label: 'Benchmark', icon: FlaskConical },
  { id: 'about', label: 'About & limits', icon: Info },
]

function playCosmicPing(
  audioCtxRef: React.MutableRefObject<AudioContext | null>,
  score: number,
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
    const baseFreq = isSweep ? 320 : 280 + Math.min(100, Math.max(0, score)) * 4.4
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
  height = 360,
}: {
  candidates: SkyCandidate[]
  selectedId: string | null
  onSelect: (id: string) => void
  height?: number | string
}) {
  const { t: tr } = useI18n()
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

  // Native, non-passive wheel listener: React's onWheel is passive, so preventDefault() there is ignored
  // and the page scrolled together with the zoom.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      setZoom((z) => Math.min(3.2, Math.max(1, Number((z + (e.deltaY < 0 ? 0.25 : -0.25)).toFixed(2)))))
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [])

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
      // Skip drawing while the view is hidden (landing page or another tab is showing).
      if (!canvas.isConnected || canvas.offsetParent === null) {
        animId = requestAnimationFrame(render)
        return
      }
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
      let prevSweepX: number | null = null
      for (let dec = -85; dec <= 85; dec += 5) {
        const p = projectAitoff(sweepRa, dec, w, h, centerRa, zoom)
        if (prevSweepX === null || Math.abs(p.x - prevSweepX) > rx * 0.6) ctx.moveTo(p.x, p.y)
        else ctx.lineTo(p.x, p.y)
        prevSweepX = p.x
      }
      ctx.stroke()

      const pulse = (Math.sin(elapsed * 3.6) + 1) / 2
      for (const c of candidates) {
        const pt = projectAitoff(c.ra, c.dec, w, h, centerRa, zoom)
        const isSelected = c.id === selectedId
        const isHovered = c.id === hoveredId
        const isHigh = c.skeptic.priority === 'HIGH'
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

        const proj = computePlus12hPosition(c.ra, c.dec, c.motion)
        if (proj.available && proj.nextRaDeg !== null && proj.nextDecDeg !== null && (proj.dRaDeg12h !== 0 || proj.dDecDeg12h !== 0)) {
          const nextPt = projectAitoff(proj.nextRaDeg, proj.nextDecDeg, w, h, centerRa, zoom)
          if (Math.hypot(nextPt.x - pt.x, nextPt.y - pt.y) < rx * 0.45) {
            ctx.save()
            ctx.setLineDash([3, 3])
            ctx.strokeStyle = isSelected ? 'rgba(251, 191, 36, 0.85)' : 'rgba(52, 211, 153, 0.55)'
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
            `${c.id} (${c.skeptic.heuristicScore})`,
            Math.min(w - 145, Math.max(12, pt.x + 10)),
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
        height,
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
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#fbbf24', display: 'inline-block' }} /> {tr('High Heuristic Priority')}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#34d399' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#34d399', display: 'inline-block' }} /> NASA JPL Scout
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#38bdf8' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#38bdf8', display: 'inline-block' }} /> ZTF / ALeRCE
        </span>
        <span style={{ color: 'rgba(52, 211, 153, 0.85)' }}>┄ {tr('+12h Linear Extrapolation')}</span>
        <span style={{ color: 'rgba(251, 191, 36, 0.7)' }}>--- {tr('Ecliptic')}</span>
      </div>

      <div
        className="ss-sky-zoom"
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
          title={tr('Zoom In')}
          aria-label={tr('Zoom In')}
          onClick={() => setZoom((z) => Math.min(3.2, Number((z + 0.35).toFixed(2))))}
          style={{ background: 'transparent', border: 'none', color: '#e2e8f0', cursor: 'pointer', display: 'flex', padding: 3 }}
        >
          <ZoomIn size={14} />
        </button>
        <button
          type="button"
          title={tr('Zoom Out')}
          aria-label={tr('Zoom Out')}
          onClick={() => setZoom((z) => Math.max(1, Number((z - 0.35).toFixed(2))))}
          style={{ background: 'transparent', border: 'none', color: '#e2e8f0', cursor: 'pointer', display: 'flex', padding: 3 }}
        >
          <ZoomOut size={14} />
        </button>
        <button
          type="button"
          title={tr('Reset Dome View')}
          aria-label={tr('Reset Dome View')}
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
        {tr('DRAG TO ROTATE SKY · SCROLL TO ZOOM')}
      </div>
    </div>
  )
}

function LightCurveChart({ candidate }: { candidate: SkyCandidate }) {
  const { t: tr } = useI18n()
  const points = candidate.lightCurve

  if (points.length === 0) {
    return (
      <div style={{ background: '#040711', border: '1px solid #1e293b', borderRadius: 12, padding: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#94a3b8', marginBottom: 4 }}>
          <span>{tr('REAL PHOTOMETRIC LIGHT CURVE')}</span>
          <span style={{ fontFamily: 'monospace', color: '#64748b' }}>{tr('{n} epochs', { n: 0 })}</span>
        </div>
        <div style={{ fontSize: 11, color: '#94a3b8', padding: '10px 0' }}>
          {candidate.archive === 'NASA JPL Scout'
            ? tr('No multi-band photometric light curve returned by Scout summary/ephemeris API (astrometric NEOCP tracklet).')
            : tr('No ALeRCE detection magnitudes returned for this object.')}
        </div>
      </div>
    )
  }

  const mags = points.map((p) => p.magpsf)
  const mjds = points.map((p) => p.mjd)
  const minMag = Math.min(...mags) - 0.15
  const maxMag = Math.max(...mags) + 0.15
  const minMjd = Math.min(...mjds)
  const maxMjd = Math.max(...mjds)
  const w = 340
  const h = 84

  const coords = points.map((pt) => {
    const x =
      maxMjd === minMjd
        ? w / 2
        : 14 + ((pt.mjd - minMjd) / (maxMjd - minMjd)) * (w - 28)
    const y = 12 + ((pt.magpsf - minMag) / Math.max(0.1, maxMag - minMag)) * (h - 24)
    const color = pt.band === 'g' ? '#34d399' : pt.band === 'r' ? '#f43f5e' : pt.band === 'i' ? '#fbbf24' : '#38bdf8'
    return { x, y, color, pt }
  })

  const polyline = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')

  return (
    <div style={{ background: '#040711', border: '1px solid #1e293b', borderRadius: 12, padding: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#94a3b8', marginBottom: 4 }}>
        <span>{tr('REAL ALeRCE ZTF LIGHT CURVE (BRIGHTER ↑)')}</span>
        <span style={{ fontFamily: 'monospace', color: '#38bdf8' }}>
          {tr('{n} real dets · MJD {a}–{b}', { n: points.length, a: minMjd.toFixed(1), b: maxMjd.toFixed(1) })}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 74, display: 'block' }}>
        <line x1="10" y1={h / 2} x2={w - 10} y2={h / 2} stroke="rgba(148,163,184,0.14)" strokeDasharray="3 3" />
        {coords.length > 1 && <polyline fill="none" stroke="rgba(148,163,184,0.4)" strokeWidth="1.2" points={polyline} />}
        {coords.map((c, i) => (
          <circle key={i} cx={c.x} cy={c.y} r="3.2" fill={c.color}>
            <title>{`MJD ${c.pt.mjd.toFixed(3)} · ${c.pt.band}=${c.pt.magpsf.toFixed(2)} mag`}</title>
          </circle>
        ))}
      </svg>
      <div style={{ display: 'flex', gap: 10, fontSize: 9, fontFamily: 'monospace', color: '#94a3b8', marginTop: 2 }}>
        <span style={{ color: '#34d399' }}>● g-band</span>
        <span style={{ color: '#f43f5e' }}>● r-band</span>
        <span style={{ color: '#fbbf24' }}>● i-band</span>
      </div>
    </div>
  )
}

/**
 * Slow automatic scrolling of a scrollable element (ping-pong). It pauses while the pointer or keyboard focus is on the
 * element, while the page is hidden or the element is off screen, and it calls `onUserControl` (so the caller can switch it
 * off) as soon as the user scrolls, touches or clicks it. `getNode` is polled twice a second, so the target may appear
 * later or be replaced. It never selects anything, so it does not trigger extra requests.
 */
function useAutoScroll(enabled: boolean, getNode: () => HTMLElement | null, onUserControl: () => void) {
  const getNodeRef = useRef(getNode)
  getNodeRef.current = getNode
  const userControlRef = useRef(onUserControl)
  userControlRef.current = onUserControl

  useEffect(() => {
    if (!enabled) return
    const SPEED_PX_PER_SEC = 24
    let raf = 0
    let last = 0
    let lookupAt = 0
    let pos = 0
    let dir = 1
    let holdUntil = 0
    let paused = false
    let inView = true
    let node: HTMLElement | null = null
    let io: IntersectionObserver | null = null
    let detachListeners: (() => void) | null = null

    const detach = () => {
      detachListeners?.()
      detachListeners = null
      io?.disconnect()
      io = null
      node = null
      paused = false
    }

    const attach = (el: HTMLElement) => {
      node = el
      pos = el.scrollTop
      paused = false
      inView = true
      const onEnter = () => {
        paused = true
      }
      const onLeave = () => {
        paused = false
      }
      const onUser = () => userControlRef.current()
      el.addEventListener('mouseenter', onEnter)
      el.addEventListener('mouseleave', onLeave)
      el.addEventListener('focusin', onEnter)
      el.addEventListener('focusout', onLeave)
      el.addEventListener('wheel', onUser, { passive: true })
      el.addEventListener('touchstart', onUser, { passive: true })
      el.addEventListener('pointerdown', onUser)
      detachListeners = () => {
        el.removeEventListener('mouseenter', onEnter)
        el.removeEventListener('mouseleave', onLeave)
        el.removeEventListener('focusin', onEnter)
        el.removeEventListener('focusout', onLeave)
        el.removeEventListener('wheel', onUser)
        el.removeEventListener('touchstart', onUser)
        el.removeEventListener('pointerdown', onUser)
      }
      if (typeof IntersectionObserver !== 'undefined') {
        io = new IntersectionObserver(
          (entries) => {
            inView = entries.some((e) => e.isIntersecting)
          },
          { threshold: 0.05 },
        )
        io.observe(el)
      }
    }

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      if (now - lookupAt > 500 || (node && !node.isConnected)) {
        lookupAt = now
        const found = getNodeRef.current()
        if (found !== node) {
          detach()
          if (found) attach(found)
        }
      }
      if (!node) return
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0
      last = now
      const max = node.scrollHeight - node.clientHeight
      if (max <= 4 || paused || document.hidden || !inView || node.offsetParent === null || now < holdUntil) return
      if (Math.abs(node.scrollTop - pos) > 3) pos = node.scrollTop
      pos += SPEED_PX_PER_SEC * dt * dir
      if (pos >= max) {
        pos = max
        dir = -1
        holdUntil = now + 2500
      } else if (pos <= 0) {
        pos = 0
        dir = 1
        holdUntil = now + 2500
      }
      node.scrollTop = pos
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      detach()
    }
  }, [enabled])
}

/** The benchmark panel keeps its results table in a scrollable box; find the one with the most hidden content. */
function findBenchmarkScroller(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null
  let best: HTMLElement | null = null
  let bestRoom = 0
  root.querySelectorAll<HTMLElement>('div').forEach((el) => {
    const room = el.scrollHeight - el.clientHeight
    if (room <= 4 || el.clientHeight < 120 || room <= bestRoom) return
    const overflowY = getComputedStyle(el).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll') {
      best = el
      bestRoom = room
    }
  })
  return best
}

function Observatory({ view, objectId, navigate }: { view: View; objectId: string | null; navigate: (r: Route, id?: string) => void }) {
  const { t: tr } = useI18n()
  const [data, setData] = useState<ScanResponse | null>(null)
  const [scanError, setScanError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [mode, setMode] = useState<'all' | 'nasa' | 'ztf'>('all')
  const [onlyNoCatalogMatch, setOnlyNoCatalogMatch] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [copiedCoordId, setCopiedCoordId] = useState<string | null>(null)
  const [sonarEnabled, setSonarEnabled] = useState(false)
  const [observer, setObserver] = useState<ObserverLocation>(DEFAULT_OBSERVATORY)
  const [geoStatus, setGeoStatus] = useState<string>('Using fallback observatory until browser GPS or manual entry')
  const [tokenStats, setTokenStats] = useState<MeasuredTokenStats>({
    llmCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    measuredCostUsd: 0,
    objectsExplained: 0,
    avgCostPer1kExplainedUsd: null,
    lastProvider: null,
    lastModel: null,
    pricingBasis: null,
  })
  const explainedObjectIdsRef = useRef<Set<string>>(new Set())
  const audioCtxRef = useRef<AudioContext | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const benchRef = useRef<HTMLDivElement | null>(null)
  const scanSeq = useRef(0)
  const motionAllowed = () =>
    typeof window === 'undefined' || !window.matchMedia || !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const [autoScroll, setAutoScroll] = useState(motionAllowed)
  const [benchAutoScroll, setBenchAutoScroll] = useState(motionAllowed)

  const requestBrowserLocation = () => {
    if (!('geolocation' in navigator)) {
      setGeoStatus('Browser geolocation unavailable; using manual/fallback coordinates')
      return
    }
    setGeoStatus('Requesting browser geolocation...')
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setObserver({
          label: 'Browser Location',
          latitude: Number(pos.coords.latitude.toFixed(4)),
          longitude: Number(pos.coords.longitude.toFixed(4)),
          elevationM: pos.coords.altitude ? Math.round(pos.coords.altitude) : 0,
          source: 'browser_geolocation',
        })
        setGeoStatus('Browser geolocation active')
      },
      () => {
        setGeoStatus('Geolocation denied/unavailable; using manual/fallback coordinates')
      },
      { timeout: 6000 },
    )
  }

  // Selecting a detection (from the list or from the sky map) opens its own dossier page.
  const handleSelectCandidate = (item: SkyCandidate, openPage = true) => {
    setSelectedId(item.id)
    if (sonarEnabled) playCosmicPing(audioCtxRef, item.skeptic.heuristicScore, false)
    if (openPage) navigate('object', item.id)
  }

  const handleCandidateUpdated = (updated: SkyCandidate) => {
    setData((prev) => {
      if (!prev) return prev
      const candidates = prev.candidates.map((c) => (c.id === updated.id ? updated : c))
      const ztfCandidates = candidates.filter((c) => c.archive === 'ZTF / ALeRCE')
      const crossMatchRanCount = ztfCandidates.filter(
        (c) =>
          c.crossMatch.simbad.status === 'match' ||
          c.crossMatch.simbad.status === 'no_match' ||
          c.crossMatch.gaia.status === 'match' ||
          c.crossMatch.gaia.status === 'no_match' ||
          c.crossMatch.skybot.status === 'match' ||
          c.crossMatch.skybot.status === 'no_match',
      ).length
      return {
        ...prev,
        batchStats: {
          ...prev.batchStats,
          highPriorityHeuristic: candidates.filter((c) => c.skeptic.priority === 'HIGH').length,
          noCatalogMatchZtfCount: ztfCandidates.filter(
            (c) =>
              c.crossMatch.simbad.status === 'no_match' &&
              c.crossMatch.gaia.status === 'no_match' &&
              c.crossMatch.skybot.status !== 'match',
          ).length,
          crossMatchRanCount,
          crossMatchUnavailableCount: ztfCandidates.length - crossMatchRanCount,
          longLivedVariableCount: ztfCandidates.filter((c) => c.skeptic.isLongLivedVariable).length,
        },
        candidates,
      }
    })
  }

  const handleUsageLogged = (resp: ExplainResponse) => {
    if (resp.llmStatus !== 'completed' || resp.cached) return
    explainedObjectIdsRef.current.add(resp.candidateId)
    setTokenStats((prev) => {
      const nextCost = prev.measuredCostUsd + resp.usage.measuredCostUsd
      const objCount = explainedObjectIdsRef.current.size
      return {
        llmCalls: prev.llmCalls + 1,
        promptTokens: prev.promptTokens + resp.usage.promptTokens,
        completionTokens: prev.completionTokens + resp.usage.completionTokens,
        totalTokens: prev.totalTokens + resp.usage.totalTokens,
        measuredCostUsd: nextCost,
        objectsExplained: objCount,
        avgCostPer1kExplainedUsd: objCount > 0 ? Number(((nextCost / objCount) * 1000).toFixed(4)) : null,
        lastProvider: resp.provider ?? prev.lastProvider,
        lastModel: resp.model ?? prev.lastModel,
        pricingBasis: resp.usage.pricingBasis ?? prev.pricingBasis,
      }
    })
  }

  const copyCoordinates = async (item: SkyCandidate) => {
    try {
      await navigator.clipboard.writeText(`${item.ra.toFixed(5)}, ${item.dec.toFixed(5)}`)
      setCopiedCoordId(item.id)
      window.setTimeout(() => setCopiedCoordId(null), 2000)
    } catch {
      // Ignore
    }
  }

  const runScan = async (targetMode: 'all' | 'nasa' | 'ztf' = mode) => {
    // Only the most recent sweep may write its result: switching streams quickly must not let a slower, older response win.
    const seq = ++scanSeq.current
    setLoading(true)
    setScanError(null)
    try {
      const res = await fetch(`/api/scan?mode=${targetMode}`)
      if (seq !== scanSeq.current) return
      if (!res.ok) {
        const errText = await res.text()
        if (seq !== scanSeq.current) return
        setScanError(tr('Sweep failed (HTTP {status}): {text}', { status: res.status, text: errText.slice(0, 180) }))
        return
      }
      const json = (await res.json()) as ScanResponse & { error?: string }
      if (seq !== scanSeq.current) return
      if (json.ok) {
        setData(json)
        if (json.candidates.length > 0) {
          setSelectedId(json.candidates[0].id)
          if (sonarEnabled) playCosmicPing(audioCtxRef, json.candidates[0].skeptic.heuristicScore, true)
        }
      } else {
        setScanError(json.error || tr('Sweep returned ok=false'))
      }
    } catch (err) {
      if (seq !== scanSeq.current) return
      setScanError(err instanceof Error ? err.message : tr('Network or JSON error calling /api/scan'))
    } finally {
      if (seq === scanSeq.current) setLoading(false)
    }
  }

  // The first sweep (and the location request) start only when the Observatory tab is first shown,
  // so visitors of the landing page do not trigger any external request.
  const startedRef = useRef(false)
  useEffect(() => {
    if ((view !== 'observatory' && view !== 'object') || startedRef.current) return
    startedRef.current = true
    requestBrowserLocation()
    void runScan('all')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  const [telemetryOpen, setTelemetryOpen] = useState(false)
  const [benchmarkVisited, setBenchmarkVisited] = useState(view === 'benchmark')
  useEffect(() => {
    if (view === 'benchmark') setBenchmarkVisited(true)
  }, [view])

  // Memoized so the canvas render loop is not torn down and restarted on every unrelated re-render.
  const candidates = useMemo(
    () =>
      (data?.candidates ?? []).filter((c) => {
        if (onlyNoCatalogMatch) {
          return (
            c.archive === 'ZTF / ALeRCE' &&
            c.crossMatch.simbad.status === 'no_match' &&
            c.crossMatch.gaia.status === 'no_match' &&
            c.crossMatch.skybot.status !== 'match'
          )
        }
        return true
      }),
    [data, onlyNoCatalogMatch],
  )
  const selected = candidates.find((c) => c.id === selectedId) ?? candidates[0] ?? null
  const objectCandidate = view === 'object' && objectId ? (data?.candidates ?? []).find((c) => c.id === objectId) ?? null : null
  const objectIndex = objectCandidate ? candidates.findIndex((c) => c.id === objectCandidate.id) : -1
  const prevCandidate = objectIndex > 0 ? candidates[objectIndex - 1] : null
  const nextCandidate = objectIndex >= 0 && objectIndex < candidates.length - 1 ? candidates[objectIndex + 1] : null

  const exportDossier = (item: SkyCandidate, vis: VisibilityReport, explain: ExplainResponse | null) => {
    const payload = {
      generatedBy: 'SkySieve AI Verification Observatory',
      exportedAtUtc: new Date().toISOString(),
      candidate: item,
      visibilityReport: vis,
      llmExplanation: explain,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `skysieve-${item.id.toLowerCase()}-evidence.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const crossMatchAllUnavailable =
    data !== null && data.batchStats.crossMatchRanCount === 0 && data.batchStats.crossMatchUnavailableCount > 0
  // Automatic scrolling of the detections list and of the benchmark table (see useAutoScroll above).
  useAutoScroll(autoScroll && view === 'observatory', () => listRef.current, () => setAutoScroll(false))
  useAutoScroll(
    benchAutoScroll && view === 'benchmark',
    () => findBenchmarkScroller(benchRef.current),
    () => setBenchAutoScroll(false),
  )

  const modeLabel = (m: 'all' | 'nasa' | 'ztf') => (m === 'all' ? tr('All streams') : m === 'nasa' ? 'NASA JPL Scout' : 'ZTF / ALeRCE')
  const panel = {
    borderRadius: 18,
    border: '1px solid rgba(148, 163, 184, 0.16)',
    background: 'rgba(15, 23, 42, 0.6)',
  } as const

  return (
    <div style={{ minHeight: '100vh', color: '#f1f5f9', display: 'flex', flexDirection: 'column' }}>
      <header
        style={{
          borderBottom: '1px solid rgba(56, 189, 248, 0.16)',
          background: 'rgba(5, 8, 17, 0.88)',
          backdropFilter: 'blur(14px)',
          position: 'sticky',
          top: 0,
          zIndex: 30,
        }}
      >
        <div className="ss-header" style={{ maxWidth: 1320, margin: '0 auto', padding: '10px 16px' }}>
          <button
            type="button"
            onClick={() => navigate('landing')}
            title={tr('Back to the start page')}
            aria-label={tr('SkySieve AI, back to the start page')}
            style={{ display: 'flex', alignItems: 'center', gap: 10, background: 'transparent', color: 'inherit', padding: 0, cursor: 'pointer' }}
          >
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 12,
                background: 'linear-gradient(135deg, rgba(56,189,248,0.22), rgba(251,191,36,0.2))',
                border: '1px solid rgba(125,211,252,0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#7dd3fc',
                flexShrink: 0,
              }}
            >
              <Telescope size={19} />
            </div>
            <span className="ss-serif" style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em', color: '#fff' }}>
              SkySieve <span style={{ color: '#fbbf24' }}>AI</span>
            </span>
          </button>

          <nav className="ss-tabs" aria-label={tr('Sections')}>
            {TABS.map((tab) => {
              const Icon = tab.icon
              return (
                <button
                  key={tab.id}
                  type="button"
                  className="ss-tab"
                  aria-current={view === tab.id || (tab.id === 'observatory' && view === 'object') ? 'page' : undefined}
                  onClick={() => navigate(tab.id)}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <Icon size={14} />
                  <span>{tr(tab.label)}</span>
                </button>
              )
            })}
          </nav>

          <LanguageSelect />
          <span
            className="ss-hide-sm"
            style={{
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '0.06em',
              padding: '4px 10px',
              borderRadius: 999,
              background: crossMatchAllUnavailable ? 'rgba(245, 158, 11, 0.16)' : 'rgba(16,185,129,0.14)',
              color: crossMatchAllUnavailable ? '#fcd34d' : '#34d399',
              border: crossMatchAllUnavailable ? '1px solid rgba(245, 158, 11, 0.38)' : '1px solid rgba(16,185,129,0.35)',
            }}
          >
            {crossMatchAllUnavailable ? '● ' + tr('PARTIAL VERIFICATION (CROSS-MATCH UNAVAILABLE)') : '● ' + tr('VERIFIABLE 5-STAGE PIPELINE')}
          </span>
        </div>
      </header>

      <main style={{ maxWidth: 1320, margin: '0 auto', padding: '18px 16px 28px', width: '100%', boxSizing: 'border-box', flex: 1 }}>
        {/* ---------------- Observatory tab (kept mounted so nothing is lost when switching tabs) ---------------- */}
        <div style={{ display: view === 'observatory' ? 'flex' : 'none', flexDirection: 'column', gap: 18 }}>
          {scanError && (
            <div style={{ borderRadius: 12, border: '1px solid rgba(244, 63, 94, 0.5)', background: 'rgba(244, 63, 94, 0.14)', padding: '12px 14px', fontSize: 12, color: '#fecdd3' }}>
              <strong>{tr('Sweep API Error:')}</strong> {scanError}
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div
              role="group"
              aria-label={tr('Sky stream')}
              style={{ display: 'inline-flex', gap: 2, padding: 3, borderRadius: 12, background: 'rgba(15, 23, 42, 0.8)', border: '1px solid #1e293b' }}
            >
              {(['all', 'nasa', 'ztf'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMode(m)
                    void runScan(m)
                  }}
                  style={{
                    padding: '7px 13px',
                    borderRadius: 9,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: mode === m ? '#38bdf8' : 'transparent',
                    color: mode === m ? '#020617' : '#cbd5e1',
                  }}
                >
                  {modeLabel(m)}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  const next = !sonarEnabled
                  setSonarEnabled(next)
                  if (next) playCosmicPing(audioCtxRef, selected?.skeptic.heuristicScore ?? 75, true)
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '7px 12px',
                  borderRadius: 10,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: sonarEnabled ? 'rgba(16, 185, 129, 0.18)' : 'rgba(30, 41, 59, 0.85)',
                  color: sonarEnabled ? '#34d399' : '#94a3b8',
                  border: sonarEnabled ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid #334155',
                }}
              >
                {sonarEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
                <span>Sonar {sonarEnabled ? tr('ON') : tr('OFF')}</span>
              </button>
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
                  cursor: loading ? 'wait' : 'pointer',
                  background: 'rgba(56, 189, 248, 0.16)',
                  color: '#7dd3fc',
                  border: '1px solid rgba(56, 189, 248, 0.38)',
                }}
              >
                <RefreshCw size={14} className={loading ? 'ss-spin' : undefined} />
                <span>{loading ? tr('Querying...') : tr('Run sweep')}</span>
              </button>
            </div>
          </div>

          <section>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#7dd3fc' }}>
                <Compass size={15} />
                <span>{tr('All-sky view · Aitoff projection · +12h linear motion vectors')}</span>
              </div>
              <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#94a3b8' }}>
                {data?.scannedAt ? `${tr('LAST SWEEP:')} ${data.scannedAt.replace('T', ' ').slice(0, 19)} UTC` : tr('INITIALIZING...')}
              </span>
            </div>
            <SkyDomeCanvas
              height="clamp(320px, 34vw, 450px)"
              candidates={candidates}
              selectedId={selected?.id ?? null}
              onSelect={(id) => {
                const found = candidates.find((c) => c.id === id)
                if (found) handleSelectCandidate(found, true)
              }}
            />
            <div style={{ marginTop: 6, fontSize: 11, color: '#64748b' }}>{tr(geoStatus)}</div>
          </section>

          <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
            <div style={{ borderRadius: 16, border: '1px solid #1e293b', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
                <Database size={14} color="#38bdf8" /> <span>{tr('Candidates & Sky Spread')}</span>
              </div>
              <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#fff' }}>{data?.batchStats.objectsScanned ?? '—'}</div>
              {data && (
                <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 2, fontFamily: 'monospace' }}>
                  {tr('{n} ZTF regions · ΔRA {ra}° · ΔDec {dec}°', { n: data.batchStats.skySpread.regionsQueried, ra: data.batchStats.skySpread.raSpanDeg, dec: data.batchStats.skySpread.decSpanDeg })}
                </div>
              )}
            </div>

            <div style={{ borderRadius: 16, border: '1px solid rgba(251, 191, 36, 0.25)', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
                <AlertTriangle size={14} color="#fbbf24" /> <span>{tr('High Heuristic Priority (≥75)')}</span>
              </div>
              <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#fbbf24' }}>{data?.batchStats.highPriorityHeuristic ?? '—'}</div>
              {data && (
                <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 2, fontFamily: 'monospace' }}>
                  {tr('Long-lived variables (≥15 dets): {n}', { n: data.batchStats.longLivedVariableCount })}
                </div>
              )}
            </div>

            <div style={{ borderRadius: 16, border: '1px solid rgba(52, 211, 153, 0.25)', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
                <Orbit size={14} color="#34d399" /> <span>{tr('ZTF With 0 Catalog/SSO Matches')}</span>
              </div>
              <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#34d399' }}>
                {data?.batchStats.noCatalogMatchZtfCount ?? '—'}
                {data && data.batchStats.crossMatchUnavailableCount > 0 && (
                  <span style={{ fontSize: 11, fontWeight: 600, color: '#fbbf24', marginLeft: 8 }}>
                    {tr('({n} unavailable)', { n: data.batchStats.crossMatchUnavailableCount })}
                  </span>
                )}
              </div>
            </div>

            <div style={{ borderRadius: 16, border: '1px solid rgba(147, 197, 253, 0.25)', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
                <Cpu size={14} color="#93c5fd" /> <span>{tr('Est. Cost / 1k Explained (Paid Rates)')}</span>
              </div>
              <div style={{ marginTop: 8, fontSize: 24, fontWeight: 800, color: '#93c5fd' }}>
                {tokenStats.avgCostPer1kExplainedUsd !== null ? `$${tokenStats.avgCostPer1kExplainedUsd.toFixed(3)}` : tr('No LLM calls')}
              </div>
              <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 2 }}>
                {tokenStats.objectsExplained < 100
                  ? tr('Preliminary (n = {n} < 100); $0.00 actual on free tier', { n: tokenStats.objectsExplained })
                  : tr('Sample n = {n} ($0.00 actual on free tier)', { n: tokenStats.objectsExplained })}
              </div>
            </div>
          </section>

          <section style={{ ...panel, border: '1px solid rgba(56, 189, 248, 0.22)', background: 'linear-gradient(90deg, rgba(12,74,110,0.28), rgba(15,23,42,0.85), rgba(30,41,90,0.28))' }}>
            <button
              type="button"
              onClick={() => setTelemetryOpen((v) => !v)}
              aria-expanded={telemetryOpen}
              style={{
                width: '100%',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '14px 18px',
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <span style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 11, fontWeight: 800, letterSpacing: '0.07em', textTransform: 'uppercase', color: '#38bdf8' }}>
                <Sparkles size={14} />
                <span>{tr('Measured LLM telemetry & cost accounting')}</span>
                <span style={{ padding: '2px 7px', borderRadius: 999, background: 'rgba(245, 158, 11, 0.2)', color: '#fcd34d', border: '1px solid rgba(245, 158, 11, 0.45)' }}>
                  {tokenStats.objectsExplained < 100 ? tr('PROJECTION DISABLED (n = {n} < 100)', { n: tokenStats.objectsExplained }) : tr('MEASURED (n = {n})', { n: tokenStats.objectsExplained })}
                </span>
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#94a3b8' }}>
                <span style={{ fontFamily: 'monospace' }}>
                  {tokenStats.totalTokens.toLocaleString()} tokens · ${tokenStats.measuredCostUsd.toFixed(6)} est.
                </span>
                {telemetryOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </span>
            </button>

            {telemetryOpen && (
              <div style={{ padding: '0 18px 18px' }}>
                <p style={{ margin: '0 0 6px', fontSize: 13, color: '#cbd5e1' }}>
                  {tr('Deterministic sweep (Scout, ALeRCE, Cross-Match, SkyBoT, Orbit Linker, Skeptic rules) costs $0.00 in LLM tokens per scanned object. LLM tokens are used only per explained object ({model}), with costs estimated at paid rates ($0.00 actual spend on the Google AI Studio free tier).', { model: tokenStats.lastModel ? `model: ${tokenStats.lastModel}` : tr('awaiting first call') })}
                </p>
                <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid rgba(148,163,184,0.16)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>{tr('Session measured LLM usage (n = {n})', { n: tokenStats.objectsExplained })}</div>
                    <div style={{ marginTop: 2, fontSize: 18, fontWeight: 800, color: '#34d399' }}>
                      {tokenStats.totalTokens.toLocaleString()} tokens · ${tokenStats.measuredCostUsd.toFixed(6)} est.
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                      {tokenStats.promptTokens} in / {tokenStats.completionTokens} out · {tokenStats.pricingBasis ?? tr('not yet measured')}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>{tr('Large-scale dollar projection')}</div>
                    <div style={{ marginTop: 2, fontSize: 15, fontWeight: 800, color: '#fcd34d' }}>
                      {tokenStats.objectsExplained >= 100 && tokenStats.avgCostPer1kExplainedUsd !== null
                        ? tr('~{cost} per 1k explained (est. paid rates)', { cost: '$' + tokenStats.avgCostPer1kExplainedUsd.toFixed(3) })
                        : tr('Disabled until n >= 100 explanations (current n = {n})', { n: tokenStats.objectsExplained })}
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                      {tr('Avoids extrapolating multi-million object budgets from tiny samples.')}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>{tr('Per-scanned vs per-explained cost')}</div>
                    <div style={{ marginTop: 3, fontSize: 12, fontWeight: 600, color: '#e2e8f0' }}>
                      {tr('Scanned: $0.000/1k · Explained: {x}', { x: tokenStats.avgCostPer1kExplainedUsd !== null ? `$${tokenStats.avgCostPer1kExplainedUsd.toFixed(3)}/1k (est. paid)` : 'n/a' })}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>

          <section style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 20, alignItems: 'start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#cbd5e1' }}>
                  <Radar size={15} color="#38bdf8" /> <span>{tr('Triaged Detections')} ({candidates.length})</span>
                  <span style={{ fontSize: 11, fontWeight: 500, letterSpacing: 0, textTransform: 'none', color: '#64748b' }}>{tr('· click one to open its dossier')}</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <button
                    type="button"
                    aria-pressed={autoScroll}
                    title={autoScroll ? tr('Pause the automatic scrolling of the list') : tr('Scroll the list automatically (pauses while you hover it)')}
                    onClick={() => setAutoScroll((v) => !v)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '5px 10px',
                      borderRadius: 8,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: autoScroll ? 'rgba(56, 189, 248, 0.18)' : '#1e293b',
                      color: autoScroll ? '#7dd3fc' : '#94a3b8',
                      border: '1px solid rgba(148, 163, 184, 0.25)',
                    }}
                  >
                    {autoScroll ? <Pause size={12} /> : <Play size={12} />} <span>{tr('Auto-scroll')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOnlyNoCatalogMatch((v) => !v)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '5px 10px',
                      borderRadius: 8,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: onlyNoCatalogMatch ? 'rgba(16, 185, 129, 0.2)' : '#1e293b',
                      color: onlyNoCatalogMatch ? '#34d399' : '#94a3b8',
                      border: '1px solid rgba(148, 163, 184, 0.25)',
                    }}
                  >
                    <Filter size={12} /> <span>{tr('ZTF 0 Catalog/SSO Matches Only')}</span>
                  </button>
                </div>
              </div>

              {loading || (!data && !scanError) ? (
                <div style={{ borderRadius: 16, border: '1px solid #1e293b', background: 'rgba(15,23,42,0.5)', padding: 48, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>
                  <Loader2 size={18} className="ss-spin" style={{ display: 'inline', marginRight: 8 }} /> {tr('Querying Scout, Multi-Region ALeRCE, SIMBAD, Gaia DR3 & SkyBoT...')}
                </div>
              ) : candidates.length === 0 ? (
                <div style={{ borderRadius: 16, border: '1px solid #1e293b', background: 'rgba(15,23,42,0.5)', padding: 32, textAlign: 'center', color: '#94a3b8', fontSize: 12 }}>
                  {scanError ? tr('No candidates loaded due to API error above.') : tr('No candidates match the current filter.')}
                </div>
              ) : (
                <div
                  ref={listRef}
                  data-ss="candidate-list"
                  style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 380px), 1fr))', gap: 10, alignContent: 'start', maxHeight: 700, overflowY: 'auto', paddingRight: 4 }}
                >
                  {candidates.map((item) => {
                    const active = selected?.id === item.id
                    const isCopied = copiedCoordId === item.id
                    const simStatus = item.crossMatch.simbad.status
                    const gaiaStatus = item.crossMatch.gaia.status
                    const skyStatus = item.crossMatch.skybot.status
                    const faintWarning = item.apparentMagnitude !== null && item.apparentMagnitude > 22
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
                                background: item.skeptic.priority === 'HIGH' ? 'rgba(245, 158, 11, 0.2)' : 'rgba(56, 189, 248, 0.16)',
                                color: item.skeptic.priority === 'HIGH' ? '#fbbf24' : '#38bdf8',
                              }}
                            >
                              {tr('Heuristic {n}/100', { n: item.skeptic.heuristicScore })}
                            </span>
                            {item.skeptic.isLongLivedVariable && (
                              <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 6, background: 'rgba(168, 85, 247, 0.2)', color: '#d8b4fe' }}>
                                {tr('Long-lived variable, not a new transient')}
                              </span>
                            )}
                            {faintWarning && (
                              <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 6, background: 'rgba(244, 63, 94, 0.18)', color: '#fda4af' }}>
                                {tr('V > 22 (faint/faded)')}
                              </span>
                            )}
                          </div>
                          <span style={{ fontFamily: 'monospace', fontSize: 11, color: '#94a3b8' }}>
                            RA {item.ra}° · Dec {item.dec}°
                          </span>
                        </div>

                        <div style={{ marginTop: 8, fontSize: 12, color: '#cbd5e1', lineHeight: 1.45 }}>
                          {item.archive === 'NASA JPL Scout' ? (
                            <span>
                              NEOCP unconfirmed tracklet · {item.detections} obs · H={item.absoluteMagnitudeH ?? 'n/a'} · Vmag={item.apparentMagnitude ?? 'n/a'} · NEO score{' '}
                              {item.scoutMetrics?.neoScore ?? 'n/a'}% · {item.motion.posRateArcsecMin ?? 'n/a'}″/min
                            </span>
                          ) : (
                            <span>
                              ZTF {item.ztfMetrics?.rfClass ?? 'alert'} (RF {item.ztfMetrics?.rfProb !== null && item.ztfMetrics?.rfProb !== undefined ? `${Math.round(item.ztfMetrics.rfProb * 100)}%` : 'n/a'}) ·{' '}
                              {item.detections} dets · {item.apparentMagnitudeBand ?? 'mag'}={item.apparentMagnitude ?? 'n/a'} · {item.skeptic.rbFieldUsed}{' '}
                              {(item.skeptic.rbFieldUsed === 'DRB' ? item.ztfMetrics?.medianDrb : item.ztfMetrics?.medianRb)?.toFixed(2) ?? 'n/a'}
                            </span>
                          )}
                        </div>

                        <div style={{ marginTop: 6, fontSize: 10, fontFamily: 'monospace', color: '#7dd3fc' }}>
                          {item.archive === 'NASA JPL Scout'
                            ? `Star catalogs: N/A (fast mover) · Rules: ${item.skeptic.passedCount}P/${item.skeptic.flaggedCount}F/${item.skeptic.notRunCount}NR/${item.skeptic.notApplicableCount}N/A`
                            : `SIMBAD: ${simStatus} · Gaia: ${gaiaStatus} · SkyBoT: ${skyStatus} · MPC ssdistnr: ${item.ztfMetrics?.ssDistArcsec !== null && item.ztfMetrics?.ssDistArcsec !== undefined ? `${item.ztfMetrics.ssDistArcsec}"` : 'none'} · Rules: ${item.skeptic.passedCount}P/${item.skeptic.flaggedCount}F/${item.skeptic.notRunCount}NR`}
                        </div>

                        <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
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
                            <span>{isCopied ? tr('Copied RA/Dec') : tr('Copy Coordinates')}</span>
                          </button>
                          <span style={{ marginInlineStart: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, color: '#7dd3fc' }}>
                            {tr('Open dossier')} <ArrowRight size={12} className="ss-flip" />
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* ---------------- Object (dossier) page: only the data of the chosen detection ---------------- */}
        {view === 'object' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 1040, margin: '0 auto', width: '100%' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <button type="button" className="ss-btn ss-btn-ghost" onClick={() => navigate('observatory')} style={{ padding: '8px 14px', fontSize: 13 }}>
                <ArrowLeft size={15} className="ss-flip" /> {tr('Back to the observatory')}
              </button>
              {objectCandidate && objectIndex >= 0 && candidates.length > 1 && (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="ss-btn ss-btn-ghost"
                    disabled={!prevCandidate}
                    aria-label={tr('Previous detection')}
                    onClick={() => prevCandidate && handleSelectCandidate(prevCandidate)}
                    style={{ padding: '8px 12px', fontSize: 12, opacity: prevCandidate ? 1 : 0.4, cursor: prevCandidate ? 'pointer' : 'default' }}
                  >
                    <ChevronLeft size={15} className="ss-flip" /> {tr('Prev')}
                  </button>
                  <span style={{ fontSize: 12, fontFamily: 'monospace', color: '#94a3b8' }}>
                    {objectIndex + 1} / {candidates.length}
                  </span>
                  <button
                    type="button"
                    className="ss-btn ss-btn-ghost"
                    disabled={!nextCandidate}
                    aria-label={tr('Next detection')}
                    onClick={() => nextCandidate && handleSelectCandidate(nextCandidate)}
                    style={{ padding: '8px 12px', fontSize: 12, opacity: nextCandidate ? 1 : 0.4, cursor: nextCandidate ? 'pointer' : 'default' }}
                  >
                    {tr('Next')} <ChevronRight size={15} className="ss-flip" />
                  </button>
                </div>
              )}
            </div>

            {objectCandidate ? (
              <aside>
                <CandidateEvidenceAside
                  key={objectCandidate.id}
                  selected={objectCandidate}
                  observer={observer}
                  onObserverChange={setObserver}
                  onRequestBrowserLocation={requestBrowserLocation}
                  onCandidateUpdated={handleCandidateUpdated}
                  onUsageLogged={handleUsageLogged}
                  onExportJson={exportDossier}
                  lightCurveSlot={<LightCurveChart candidate={objectCandidate} />}
                />
              </aside>
            ) : loading || (!data && !scanError) ? (
              <div style={{ ...panel, padding: 48, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>
                <Loader2 size={18} className="ss-spin" style={{ display: 'inline', marginRight: 8 }} /> {tr('Running a sweep to find this detection...')}
              </div>
            ) : (
              <div style={{ ...panel, padding: 28, textAlign: 'center' }} data-ss="object-not-found">
                <div className="ss-serif" style={{ fontSize: 24, fontWeight: 600 }}>{tr('This detection is not in the current sweep')}</div>
                <p style={{ margin: '10px auto 0', maxWidth: 560, fontSize: 14, lineHeight: 1.65, color: '#94a3b8' }}>
                  {scanError ? tr('The sweep failed: {error}', { error: scanError }) : tr('“{id}” may have dropped out of the live feeds since the link was created. Every sweep reads the archives again, so results change over time.', { id: objectId ?? '' })}
                </p>
                <div style={{ marginTop: 16 }}>
                  <button type="button" className="ss-btn ss-btn-primary" onClick={() => navigate('observatory')} style={{ padding: '10px 18px', fontSize: 14 }}>
                    {tr('Back to the observatory')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ---------------- Benchmark tab ---------------- */}
        <div style={{ display: view === 'benchmark' ? 'flex' : 'none', flexDirection: 'column', gap: 18 }}>
          <section style={{ ...panel, padding: '20px 22px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ flex: '1 1 480px' }}>
                <div className="ss-serif" style={{ fontSize: 28, fontWeight: 600, letterSpacing: '-0.01em' }}>{tr('Benchmark')}</div>
                <p style={{ margin: '8px 0 0', maxWidth: 820, fontSize: 14, lineHeight: 1.65, color: '#94a3b8' }}>
                  {tr('The triage rules are frozen and tested on a development set and a separate holdout. Labels from the ALeRCE classifiers are shown as classifier labels, not ground truth. Small samples come with confidence intervals; read them before reading the percentages.')}
                </p>
              </div>
              <button
                type="button"
                aria-pressed={benchAutoScroll}
                title={benchAutoScroll ? tr('Pause the automatic scrolling of the results table') : tr('Scroll the results table automatically (pauses while you hover it)')}
                onClick={() => setBenchAutoScroll((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '6px 12px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: benchAutoScroll ? 'rgba(56, 189, 248, 0.18)' : '#1e293b',
                  color: benchAutoScroll ? '#7dd3fc' : '#94a3b8',
                  border: '1px solid rgba(148, 163, 184, 0.25)',
                }}
              >
                {benchAutoScroll ? <Pause size={13} /> : <Play size={13} />} <span>{tr('Auto-scroll table')}</span>
              </button>
            </div>
          </section>
          <div ref={benchRef} data-ss="benchmark-wrap">
            {benchmarkVisited && <ArchivalBacktestPanel observer={observer} onUsageLogged={handleUsageLogged} />}
          </div>
        </div>

        {/* ---------------- About tab ---------------- */}
        {view === 'about' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <section style={{ ...panel, padding: '22px 24px' }}>
              <div className="ss-serif" style={{ fontSize: 28, fontWeight: 600, letterSpacing: '-0.01em' }}>{tr('About SkySieve AI')}</div>
              <p style={{ margin: '10px 0 0', maxWidth: 860, fontSize: 14.5, lineHeight: 1.7, color: '#cbd5e1' }}>
                {tr('SkySieve AI is an independent research prototype. It triages candidates that NASA JPL Scout and the ZTF survey (through the ALeRCE broker) have already published, and attaches to each one the evidence behind every check: the query, the response and a link to verify it.')}
              </p>
              <div style={{ marginTop: 18, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 12 }}>
                {STAGES.map((s, i) => {
                  const Icon = s.icon
                  return (
                    <div key={s.title} style={{ borderRadius: 14, border: '1px solid #1e293b', background: 'rgba(5, 8, 17, 0.55)', padding: 14 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#7dd3fc', fontSize: 13, fontWeight: 800 }}>
                        <Icon size={15} />
                        <span>
                          {i + 1} · {tr(s.title)}
                        </span>
                      </div>
                      <p style={{ margin: '8px 0 0', fontSize: 12.5, lineHeight: 1.6, color: '#94a3b8' }}>{tr(s.text)}</p>
                      <div style={{ marginTop: 8, fontSize: 11, fontWeight: 700, color: s.llm === 'No LLM' ? '#6ee7b7' : '#fcd34d' }}>{tr(s.llm)}</div>
                    </div>
                  )
                })}
              </div>
            </section>

            <section style={{ ...panel, padding: '18px 20px' }}>
              <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#cbd5e1' }}>{tr('Status and limitations')}</div>
              <ul style={{ margin: '12px 0 0', paddingLeft: 20, fontSize: 13.5, lineHeight: 1.75, color: '#cbd5e1' }}>
                {[
                  'Upstream dependency: SkySieve AI prioritizes candidates already published by NASA JPL CNEOS Scout and ZTF / ALeRCE (sampled across 4 sky regions + a 14-day discovery window). Objects with ≥15 detections are flagged as long-lived variables rather than new transients.',
                  'No discovery confirmation or MPC submission: it cannot confirm discoveries, prove physical reality, or submit astrometry to the Minor Planet Center (MPC).',
                  'Catalog and known-object rule: SIMBAD and Gaia DR3 (3″) plus SkyBoT (30″) run only on stationary ZTF alerts and are marked N/A for moving Scout tracklets. SIMBAD rejects only persistent astrophysical types (stars, galaxies, AGN/QSO, CV, variables) and ignores SN*/transient types and the target’s own ZTF/TNS ID. Separate real/bogus thresholds apply: DRB ≥ 0.50 versus legacy RB ≥ 0.30.',
                  'Benchmark and cost telemetry policy: dollar figures are estimated at paid Flash rates ($0.00 actual spend on the free tier); projections stay disabled until at least n = 100 measured LLM explanations are logged.',
                ].map((en) => {
                  const { lead, rest } = splitLead(tr(en))
                  return (
                    <li key={en}>
                      {lead ? <strong style={{ color: '#fff' }}>{lead} </strong> : null}
                      {rest}
                    </li>
                  )
                })}
              </ul>
            </section>

            <section style={{ ...panel, padding: '18px 20px' }}>
              <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#cbd5e1' }}>{tr('Data sources')}</div>
              <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {SOURCES.map((s) => (
                  <span key={s} style={{ fontSize: 12, fontWeight: 600, padding: '6px 12px', borderRadius: 999, color: '#94a3b8', border: '1px solid rgba(148, 163, 184, 0.22)', background: 'rgba(15, 23, 42, 0.5)' }}>
                    {s}
                  </span>
                ))}
              </div>
              <p style={{ margin: '12px 0 0', fontSize: 12, lineHeight: 1.6, color: '#64748b' }}>
                {tr('Not affiliated with or endorsed by NASA, Caltech, ESA, CDS, IMCCE or the ZTF collaboration. Data come from their public services; all names belong to their owners.')}
              </p>
              <a className="ss-link" href={REPO_URL} target="_blank" rel="noreferrer" style={{ marginTop: 10, display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 13 }}>
                {tr('Source code on GitHub')} <ExternalLink size={12} />
              </a>
            </section>
          </div>
        )}
      </main>

      <footer style={{ borderTop: '1px solid rgba(148, 163, 184, 0.12)', padding: '16px 16px 28px' }}>
        <div style={{ maxWidth: 1320, margin: '0 auto', display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, fontSize: 12, color: '#64748b' }}>
          <span>{tr('SkySieve AI · independent research prototype · results are triage hints, not confirmed discoveries')}</span>
          <a className="ss-link" href={REPO_URL} target="_blank" rel="noreferrer" style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            {tr('Source')} <ExternalLink size={11} />
          </a>
        </div>
      </footer>
    </div>
  )
}

/* ---------------------------------------------------------------------------------------------- */
/* Router: landing page + Observatory (hash based, so the browser back button works)               */
/* ---------------------------------------------------------------------------------------------- */

export default function App() {
  const [state, setState] = useState<{ route: Route; objectId: string | null }>(() =>
    parseHash(typeof window !== 'undefined' ? window.location.hash : ''),
  )
  const [entered, setEntered] = useState(state.route !== 'landing')
  const [transitioning, setTransitioning] = useState(false)
  const routeRef = useRef<Route>(state.route)
  routeRef.current = state.route
  const scrollMemory = useRef(0)

  useEffect(() => {
    const onHash = () => {
      const next = parseHash(window.location.hash)
      const prev = routeRef.current
      if (prev === 'observatory' && next.route === 'object') scrollMemory.current = window.scrollY
      setState(next)
      if (next.route !== 'landing') setEntered(true)
      if (prev === 'object' && next.route === 'observatory') {
        // coming back from a dossier: return to where the list was
        const y = scrollMemory.current
        window.setTimeout(() => window.scrollTo(0, y), 40)
      } else {
        window.scrollTo(0, 0)
      }
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    document.title =
      state.route === 'landing'
        ? 'SkySieve AI — Sift the sky'
        : state.route === 'object'
          ? `SkySieve AI — ${state.objectId ?? 'Dossier'}`
          : `SkySieve AI — ${state.route === 'observatory' ? 'Observatory' : state.route === 'benchmark' ? 'Benchmark' : 'About & limits'}`
  }, [state])

  const navigate = useCallback((next: Route, id?: string) => {
    const target = next === 'object' && id ? `#/object/${encodeURIComponent(id)}` : ROUTE_HASH[next]
    if (window.location.hash === target) {
      window.scrollTo(0, 0)
      return
    }
    window.location.hash = target
  }, [])

  // "Enter" on the landing page plays the transition; the route changes underneath once the overlay is opaque.
  const enter = useCallback(() => setTransitioning(true), [])
  const onCovered = useCallback(() => navigate('observatory'), [navigate])
  const onTransitionDone = useCallback(() => setTransitioning(false), [])

  return (
    <I18nProvider>
      <GlobalStyles />
      {state.route === 'landing' && <Landing onEnter={enter} />}
      {entered && (
        <div style={{ display: state.route === 'landing' ? 'none' : 'block' }}>
          <Observatory view={state.route === 'landing' ? 'observatory' : state.route} objectId={state.objectId} navigate={navigate} />
        </div>
      )}
      {transitioning && <ObservatoryTransition onCovered={onCovered} onDone={onTransitionDone} />}
    </I18nProvider>
  )
}
