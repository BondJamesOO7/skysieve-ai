import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  Compass,
  Copy,
  Cpu,
  Database,
  Filter,
  Info,
  Loader2,
  Orbit,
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
import {
  computePlus12hPosition,
  DEFAULT_OBSERVATORY,
  type ObserverLocation,
  type VisibilityReport,
} from './lib/astronomy'

const CONSTELLATIONS: Array<{ name: string; stars: Array<[number, number]> }> = [
  { name: 'Orion', stars: [[88.8, 7.4], [81.3, 6.3], [84.0, -1.2], [85.2, -1.9], [86.9, -2.0], [86.9, -9.7], [78.6, -8.2]] },
  { name: 'Ursa Major', stars: [[165.9, 61.8], [165.5, 56.4], [178.5, 53.7], [183.9, 57.0], [193.5, 55.9], [200.9, 54.9], [206.9, 49.3]] },
  { name: 'Crux', stars: [[186.6, -63.1], [187.8, -57.1], [183.8, -58.7], [191.9, -59.7]] },
  { name: 'Scorpius', stars: [[241.4, -19.8], [247.4, -26.4], [252.5, -34.3], [263.4, -37.1], [264.3, -43.0]] },
  { name: 'Cygnus', stars: [[310.4, 45.3], [305.6, 40.3], [292.7, 27.9], [296.2, 45.1], [311.6, 33.9]] },
]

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
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#fbbf24', display: 'inline-block' }} /> High Heuristic Priority
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#34d399' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#34d399', display: 'inline-block' }} /> NASA JPL Scout
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#38bdf8' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: '#38bdf8', display: 'inline-block' }} /> ZTF / ALeRCE
        </span>
        <span style={{ color: 'rgba(52, 211, 153, 0.85)' }}>┄ +12h Linear Extrapolation</span>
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
  const points = candidate.lightCurve

  if (points.length === 0) {
    return (
      <div style={{ background: '#040711', border: '1px solid #1e293b', borderRadius: 12, padding: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#94a3b8', marginBottom: 4 }}>
          <span>REAL PHOTOMETRIC LIGHT CURVE</span>
          <span style={{ fontFamily: 'monospace', color: '#64748b' }}>0 epochs</span>
        </div>
        <div style={{ fontSize: 11, color: '#94a3b8', padding: '10px 0' }}>
          {candidate.archive === 'NASA JPL Scout'
            ? 'No multi-band photometric light curve returned by Scout summary/ephemeris API (astrometric NEOCP tracklet).'
            : 'No ALeRCE detection magnitudes returned for this object.'}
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
        <span>REAL ALeRCE ZTF LIGHT CURVE (BRIGHTER ↑)</span>
        <span style={{ fontFamily: 'monospace', color: '#38bdf8' }}>
          {points.length} real dets · MJD {minMjd.toFixed(1)}–{maxMjd.toFixed(1)}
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

export default function App() {
  const [data, setData] = useState<ScanResponse | null>(null)
  const [scanError, setScanError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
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
  const swarmAsideRef = useRef<HTMLElement | null>(null)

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

  useEffect(() => {
    requestBrowserLocation()
  }, [])

  const handleSelectCandidate = (item: SkyCandidate, scrollToSwarm = false) => {
    setSelectedId(item.id)
    if (sonarEnabled) playCosmicPing(audioCtxRef, item.skeptic.heuristicScore, false)
    if (scrollToSwarm && swarmAsideRef.current) {
      swarmAsideRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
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
    setLoading(true)
    setScanError(null)
    try {
      const res = await fetch(`/api/scan?mode=${targetMode}`)
      if (!res.ok) {
        const errText = await res.text()
        setScanError(`Sweep failed (HTTP ${res.status}): ${errText.slice(0, 180)}`)
        return
      }
      const json = (await res.json()) as ScanResponse & { error?: string }
      if (json.ok) {
        setData(json)
        if (json.candidates.length > 0) {
          setSelectedId(json.candidates[0].id)
          if (sonarEnabled) playCosmicPing(audioCtxRef, json.candidates[0].skeptic.heuristicScore, true)
        }
      } else {
        setScanError(json.error || 'Sweep returned ok=false')
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Network or JSON error calling /api/scan')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void runScan('all')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const candidates = (data?.candidates ?? []).filter((c) => {
    if (onlyNoCatalogMatch) {
      return (
        c.archive === 'ZTF / ALeRCE' &&
        c.crossMatch.simbad.status === 'no_match' &&
        c.crossMatch.gaia.status === 'no_match' &&
        c.crossMatch.skybot.status !== 'match'
      )
    }
    return true
  })
  const selected = candidates.find((c) => c.id === selectedId) ?? candidates[0] ?? null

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
                    background: crossMatchAllUnavailable ? 'rgba(245, 158, 11, 0.16)' : 'rgba(16,185,129,0.16)',
                    color: crossMatchAllUnavailable ? '#fcd34d' : '#34d399',
                    border: crossMatchAllUnavailable ? '1px solid rgba(245, 158, 11, 0.38)' : '1px solid rgba(16,185,129,0.35)',
                  }}
                >
                  {crossMatchAllUnavailable
                    ? '● PARTIAL VERIFICATION (CROSS-MATCH UNAVAILABLE)'
                    : '● VERIFIABLE 5-STAGE PIPELINE'}
                </span>
              </div>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: '#94a3b8' }}>
                Live ZTF / ALeRCE &amp; NASA JPL Scout triage with SIMBAD/Gaia/SkyBoT cross-match, local visibility, and verifiable links
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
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
                {m === 'all' ? 'All Sky Streams' : m === 'nasa' ? 'NASA JPL Scout' : 'ZTF / ALeRCE'}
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
              <span>{loading ? 'Querying...' : 'Run Sweep'}</span>
            </button>
          </div>
        </div>
      </header>

      <main style={{ maxWidth: 1320, margin: '0 auto', padding: '18px 16px', display: 'flex', flexDirection: 'column', gap: 18 }}>
        {scanError && (
          <div style={{ borderRadius: 12, border: '1px solid rgba(244, 63, 94, 0.5)', background: 'rgba(244, 63, 94, 0.14)', padding: '12px 14px', fontSize: 12, color: '#fecdd3' }}>
            <strong>Sweep API Error:</strong> {scanError}
          </div>
        )}

        <section>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#7dd3fc' }}>
              <Compass size={15} />
              <span>Aitoff All-Sky Projection &amp; +12h Linear Motion Vectors · {geoStatus}</span>
            </div>
            <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#94a3b8' }}>
              {data?.scannedAt ? `LAST SWEEP: ${data.scannedAt.replace('T', ' ').slice(0, 19)} UTC` : 'INITIALIZING...'}
            </span>
          </div>
          <SkyDomeCanvas
            candidates={candidates}
            selectedId={selected?.id ?? null}
            onSelect={(id) => {
              const found = candidates.find((c) => c.id === id)
              if (found) handleSelectCandidate(found, true)
            }}
          />
        </section>

        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
          <div style={{ borderRadius: 16, border: '1px solid #1e293b', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
              <Database size={14} color="#38bdf8" /> <span>Candidates &amp; Sky Spread</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#fff' }}>{data?.batchStats.objectsScanned ?? '—'}</div>
            {data && (
              <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 2, fontFamily: 'monospace' }}>
                {data.batchStats.skySpread.regionsQueried} ZTF regions · ΔRA {data.batchStats.skySpread.raSpanDeg}° · ΔDec {data.batchStats.skySpread.decSpanDeg}°
              </div>
            )}
          </div>

          <div style={{ borderRadius: 16, border: '1px solid rgba(251, 191, 36, 0.25)', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
              <AlertTriangle size={14} color="#fbbf24" /> <span>High Heuristic Priority (&ge;75)</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#fbbf24' }}>{data?.batchStats.highPriorityHeuristic ?? '—'}</div>
            {data && (
              <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 2, fontFamily: 'monospace' }}>
                Long-lived variables (&ge;15 dets): {data.batchStats.longLivedVariableCount}
              </div>
            )}
          </div>

          <div style={{ borderRadius: 16, border: '1px solid rgba(52, 211, 153, 0.25)', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
              <Orbit size={14} color="#34d399" /> <span>ZTF With 0 Catalog/SSO Matches</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 26, fontWeight: 800, color: '#34d399' }}>
              {data?.batchStats.noCatalogMatchZtfCount ?? '—'}
              {data && data.batchStats.crossMatchUnavailableCount > 0 && (
                <span style={{ fontSize: 11, fontWeight: 600, color: '#fbbf24', marginLeft: 8 }}>
                  ({data.batchStats.crossMatchUnavailableCount} unavailable)
                </span>
              )}
            </div>
          </div>

          <div style={{ borderRadius: 16, border: '1px solid rgba(192, 132, 252, 0.25)', background: 'rgba(15, 23, 42, 0.68)', padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
              <Cpu size={14} color="#c084fc" /> <span>Est. Cost / 1k Explained (Paid Rates)</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 24, fontWeight: 800, color: '#c084fc' }}>
              {tokenStats.avgCostPer1kExplainedUsd !== null ? `$${tokenStats.avgCostPer1kExplainedUsd.toFixed(3)}` : 'No LLM calls'}
            </div>
            <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 2 }}>
             {tokenStats.objectsExplained < 100 ? `Preliminary (n = ${tokenStats.objectsExplained} < 100); $0.00 actual on free tier`
               : `Sample n = ${tokenStats.objectsExplained} ($0.00 actual on free tier)`}
             </div> 
                            </div>
                          </div>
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, fontWeight: 800, letterSpacing: '0.07em', textTransform: 'uppercase', color: '#38bdf8' }}>
            <Sparkles size={14} />
            <span>Measured LLM Telemetry &amp; Cost Accounting</span>
            <span style={{ padding: '2px 7px', borderRadius: 999, background: 'rgba(245, 158, 11, 0.2)', color: '#fcd34d', border: '1px solid rgba(245, 158, 11, 0.45)' }}>
              {tokenStats.objectsExplained < 100 ? `PROJECTION DISABLED (n = ${tokenStats.objectsExplained} < 100)` : `MEASURED (n = ${tokenStats.objectsExplained})`}
            </span>
          </div>
          <p style={{ margin: '6px 0 0', fontSize: 13, color: '#cbd5e1' }}>
            Deterministic sweep (Scout, ALeRCE, Cross-Match, SkyBoT, Orbit Linker, Skeptic rules) costs <strong>$0.00 in LLM tokens per scanned object</strong>.
            LLM tokens are used only per explained object ({tokenStats.lastModel ? `model: ${tokenStats.lastModel}` : 'awaiting first call'}), with costs estimated at paid rates ($0.00 actual spend on Google AI Studio free tier).
          </p>

          <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid rgba(148,163,184,0.16)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            <div>
              <div style={{ fontSize: 11, color: '#94a3b8' }}>Session Measured LLM Usage (n = {tokenStats.objectsExplained})</div>
              <div style={{ marginTop: 2, fontSize: 18, fontWeight: 800, color: '#34d399' }}>
                {tokenStats.totalTokens.toLocaleString()} tokens · ${tokenStats.measuredCostUsd.toFixed(6)} est.
              </div>
              <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                {tokenStats.promptTokens} in / {tokenStats.completionTokens} out · {tokenStats.pricingBasis ?? 'not yet measured'}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: '#94a3b8' }}>Large-Scale Dollar Projection</div>
              <div style={{ marginTop: 2, fontSize: 15, fontWeight: 800, color: '#fcd34d' }}>
                {tokenStats.objectsExplained >= 100 && tokenStats.avgCostPer1kExplainedUsd !== null
                  ? `~$${tokenStats.avgCostPer1kExplainedUsd.toFixed(3)} per 1k explained (est. paid rates)`
                  : `Disabled until n >= 100 explanations (current n = ${tokenStats.objectsExplained})`}
              </div>
              <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                Avoids extrapolating multi-million object budgets from tiny samples.
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: '#94a3b8' }}>Per-Scanned vs Per-Explained Cost</div>
              <div style={{ marginTop: 3, fontSize: 12, fontWeight: 600, color: '#e2e8f0' }}>
                Scanned: $0.000/1k · Explained: {tokenStats.avgCostPer1kExplainedUsd !== null ? `$${tokenStats.avgCostPer1kExplainedUsd.toFixed(3)}/1k (est. paid)` : 'n/a'}
              </div>
            </div>
          </div>
        </section>

        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 20, alignItems: 'start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#cbd5e1' }}>
                <Radar size={15} color="#38bdf8" /> <span>Triaged Detections ({candidates.length})</span>
              </div>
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
                <Filter size={12} /> <span>ZTF 0 Catalog/SSO Matches Only</span>
              </button>
            </div>

            {loading ? (
              <div style={{ borderRadius: 16, border: '1px solid #1e293b', background: 'rgba(15,23,42,0.5)', padding: 48, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>
                <Loader2 size={18} style={{ display: 'inline', marginRight: 8 }} /> Querying Scout, Multi-Region ALeRCE, SIMBAD, Gaia DR3 &amp; SkyBoT...
              </div>
            ) : candidates.length === 0 ? (
              <div style={{ borderRadius: 16, border: '1px solid #1e293b', background: 'rgba(15,23,42,0.5)', padding: 32, textAlign: 'center', color: '#94a3b8', fontSize: 12 }}>
                {scanError ? 'No candidates loaded due to API error above.' : 'No candidates match the current filter.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 820, overflowY: 'auto', paddingRight: 4 }}>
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
                            Heuristic {item.skeptic.heuristicScore}/100
                          </span>
                          {item.skeptic.isLongLivedVariable && (
                            <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 6, background: 'rgba(168, 85, 247, 0.2)', color: '#d8b4fe' }}>
                              Long-lived variable, not a new transient
                            </span>
                          )}
                          {faintWarning && (
                            <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 6, background: 'rgba(244, 63, 94, 0.18)', color: '#fda4af' }}>
                              V &gt; 22 (faint/faded)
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
                          <span>{isCopied ? 'Copied RA/Dec' : 'Copy Coordinates'}</span>
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          <aside ref={swarmAsideRef}>
            <CandidateEvidenceAside
              selected={selected}
              observer={observer}
              onObserverChange={setObserver}
              onRequestBrowserLocation={requestBrowserLocation}
              onCandidateUpdated={handleCandidateUpdated}
              onUsageLogged={handleUsageLogged}
              onExportJson={exportDossier}
              lightCurveSlot={selected ? <LightCurveChart candidate={selected} /> : null}
            />
          </aside>
        </section>

        <ArchivalBacktestPanel observer={observer} onUsageLogged={handleUsageLogged} />

        <section
          style={{
            borderRadius: 16,
            border: '1px solid #1e293b',
            background: 'rgba(15, 23, 42, 0.65)',
            padding: 18,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#cbd5e1', marginBottom: 8 }}>
            <Info size={15} color="#38bdf8" />
            <span>Status and Limitations</span>
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.65, color: '#94a3b8' }}>
            <li>
              <strong style={{ color: '#e2e8f0' }}>Upstream Dependency:</strong> SkySieve AI prioritizes candidates already published by{' '}
              <strong>NASA JPL CNEOS Scout</strong> and <strong>ZTF / ALeRCE</strong> (sampled across 4 sky regions + 14-day discovery window). Objects with &ge;15 detections are flagged as long-lived variables rather than new transients.
            </li>
            <li>
              <strong style={{ color: '#e2e8f0' }}>No Discovery Confirmation or MPC Submission:</strong> Cannot confirm discoveries, prove physical reality, or submit astrometry to the Minor Planet Center (MPC).
            </li>
            <li>
              <strong style={{ color: '#e2e8f0' }}>Catalog &amp; Known-Object Rule:</strong> SIMBAD &amp; Gaia DR3 (3″) + SkyBoT (30″) run only on stationary ZTF alerts and are marked <code style={{ color: '#7dd3fc' }}>N/A</code> for moving Scout tracklets. SIMBAD rejects only persistent astrophysical types (stars, galaxies, AGN/QSO, CV, variables) and ignores <code style={{ color: '#7dd3fc' }}>SN*</code>/transient types or the target&apos;s own ZTF/TNS ID. Separate Real/Bogus thresholds apply: <code style={{ color: '#7dd3fc' }}>DRB &ge; 0.50</code> vs legacy <code style={{ color: '#7dd3fc' }}>RB &ge; 0.30</code>.
            </li>
            <li>
              <strong style={{ color: '#e2e8f0' }}>Benchmark &amp; Cost Telemetry Policy:</strong> Dollar figures are estimated at paid Flash rates ($0.00 actual spend on free tier); projections are disabled until at least <strong>n = 100</strong> measured LLM explanations are logged.
            </li>
          </ul>
        </section>
      </main>
    </div>
  )
}
