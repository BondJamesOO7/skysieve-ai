import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import { LanguageSelect, useI18n } from './i18n'
import { ArrowRight, ChevronDown, Database, ExternalLink, Filter, Info, Orbit, ShieldCheck, Telescope } from 'lucide-react'

const REPO_URL = 'https://github.com/BondJamesOO7/skysieve-ai'

/* ------------------------------------------------------------------ */
/* Sky projection helpers (also used by the Observatory view)           */
/* ------------------------------------------------------------------ */

export const CONSTELLATIONS: Array<{ name: string; stars: Array<[number, number]> }> = [
  { name: 'Orion', stars: [[88.8, 7.4], [81.3, 6.3], [84.0, -1.2], [85.2, -1.9], [86.9, -2.0], [86.9, -9.7], [78.6, -8.2]] },
  { name: 'Ursa Major', stars: [[165.9, 61.8], [165.5, 56.4], [178.5, 53.7], [183.9, 57.0], [193.5, 55.9], [200.9, 54.9], [206.9, 49.3]] },
  { name: 'Crux', stars: [[186.6, -63.1], [187.8, -57.1], [183.8, -58.7], [191.9, -59.7]] },
  { name: 'Scorpius', stars: [[241.4, -19.8], [247.4, -26.4], [252.5, -34.3], [263.4, -37.1], [264.3, -43.0]] },
  { name: 'Cygnus', stars: [[310.4, 45.3], [305.6, 40.3], [292.7, 27.9], [296.2, 45.1], [311.6, 33.9]] },
]

export function projectAitoff(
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

/* ------------------------------------------------------------------ */
/* Global CSS (hover states, keyframes, responsive helpers)             */
/* ------------------------------------------------------------------ */

const GLOBAL_CSS = `
@import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,600;9..144,700&display=swap');

html { scroll-behavior: smooth; }
.ss-serif { font-family: 'Fraunces', 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif; }
.ss-mono { font-family: ui-monospace, SFMono-Regular, 'JetBrains Mono', Menlo, Consolas, monospace; }

.ss-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; cursor: pointer; font-weight: 700;
  border-radius: 12px; transition: transform .18s ease, box-shadow .18s ease, background .18s ease, border-color .18s ease, color .18s ease; }
.ss-btn:focus-visible, .ss-tab:focus-visible, .ss-link:focus-visible { outline: 2px solid #7dd3fc; outline-offset: 3px; }
.ss-btn-primary { background: linear-gradient(180deg, #fcd34d 0%, #f59e0b 100%); color: #1c1203; border: 1px solid rgba(253, 230, 138, .9);
  box-shadow: 0 0 0 0 rgba(251, 191, 36, .45), 0 10px 30px -10px rgba(245, 158, 11, .65); }
.ss-btn-primary:hover { transform: translateY(-2px); box-shadow: 0 0 0 6px rgba(251, 191, 36, .14), 0 16px 40px -12px rgba(245, 158, 11, .8); }
.ss-btn-primary:active { transform: translateY(0); }
.ss-btn-ghost { background: rgba(15, 23, 42, .55); color: #e2e8f0; border: 1px solid rgba(148, 163, 184, .35); backdrop-filter: blur(6px); }
.ss-btn-ghost:hover { border-color: rgba(125, 211, 252, .7); color: #fff; background: rgba(14, 165, 233, .12); transform: translateY(-1px); }

.ss-tab { cursor: pointer; border: 1px solid transparent; background: transparent; color: #94a3b8; font-weight: 700; font-size: 12px;
  padding: 8px 14px; border-radius: 10px; transition: color .15s ease, background .15s ease, border-color .15s ease; white-space: nowrap; }
.ss-tab:hover { color: #e2e8f0; background: rgba(148, 163, 184, .1); }
.ss-tab[aria-current='page'] { color: #fff; background: rgba(56, 189, 248, .14); border-color: rgba(56, 189, 248, .4); }

.ss-link { color: #94a3b8; text-decoration: none; font-size: 13px; font-weight: 600; transition: color .15s ease; cursor: pointer; background: none; border: none; padding: 0; }
.ss-link:hover { color: #fff; }

.ss-card { transition: transform .22s ease, border-color .22s ease, background .22s ease; }
.ss-card:hover { transform: translateY(-3px); border-color: rgba(251, 191, 36, .45) !important; background: rgba(15, 23, 42, .8) !important; }

.ss-kbd { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; padding: 2px 7px; border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, .4); border-bottom-width: 2px; color: #cbd5e1; background: rgba(15, 23, 42, .6); }

@keyframes ssFadeUp { from { opacity: 0; transform: translateY(18px); } to { opacity: 1; transform: translateY(0); } }
@keyframes ssFadeIn { from { opacity: 0; } to { opacity: 1; } }
@keyframes ssBob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(6px); } }
@keyframes ssSpin { to { transform: rotate(360deg); } }
.ss-fade-up { opacity: 0; animation: ssFadeUp .9s cubic-bezier(.2, .7, .2, 1) forwards; }
.ss-fade-in { opacity: 0; animation: ssFadeIn 1.4s ease forwards; }
.ss-bob { animation: ssBob 2.4s ease-in-out infinite; }
.ss-spin { animation: ssSpin 1s linear infinite; }
[dir='rtl'] .ss-flip { transform: scaleX(-1); }

/* hero sphere frame: wide on desktop, squarer on small screens so the sphere keeps its size */
.ss-hero-globe { width: 100%; aspect-ratio: 1.9 / 1; max-height: 640px; }
@media (max-width: 900px) { .ss-hero-globe { aspect-ratio: 1.6 / 1; } }
@media (max-width: 560px) { .ss-hero-globe { aspect-ratio: 1 / 1; } }

/* second section: gentle arrival */
.ss-reveal { opacity: 0; transform: translateY(16px); }
.ss-reveal.is-in { opacity: 1; transform: none; transition: opacity 1s cubic-bezier(.2, .7, .2, 1), transform 1s cubic-bezier(.2, .7, .2, 1); }

.ss-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.ss-tabs { display: flex; gap: 4px; }
@media (max-width: 760px) {
  .ss-tabs { order: 3; width: 100%; overflow-x: auto; }
}
@media (max-width: 720px) {
  .ss-hide-sm { display: none !important; }
}
@media (max-width: 560px) {
  .ss-sky-zoom { top: auto !important; bottom: 30px !important; right: 10px !important; }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  .ss-fade-up, .ss-fade-in { animation: none; opacity: 1; }
  .ss-bob, .ss-spin { animation: none; }
  .ss-btn, .ss-card, .ss-tab { transition: none; }
  .ss-reveal, .ss-reveal.is-in { opacity: 1; transform: none; transition: none; }
}
`

export function GlobalStyles() {
  return <style>{GLOBAL_CSS}</style>
}

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(mq.matches)
    update()
    mq.addEventListener?.('change', update)
    return () => mq.removeEventListener?.('change', update)
  }, [])
  return reduced
}

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Runs `draw` every frame while the canvas is on screen; draws one static frame when motion is reduced. */
function useCanvasLoop(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, t: number, dt: number) => void,
  reduced: boolean,
  staticTime: number,
) {
  const drawRef = useRef(draw)
  drawRef.current = draw

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let raf = 0
    let running = false
    let visible = true
    let last = 0
    const startedAt = performance.now()

    const frame = (now: number, tOverride?: number) => {
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      // Layout size (clientWidth/Height), NOT getBoundingClientRect: the latter changes with CSS transforms
      // (the hero recedes with scale() while scrolling) and would resize the canvas on every frame.
      const w = Math.max(240, canvas.clientWidth)
      const h = Math.max(120, canvas.clientHeight)
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr)
        canvas.height = Math.floor(h * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const t = tOverride ?? (now - startedAt) / 1000
      const dt = last === 0 ? 0.016 : Math.min(0.05, (now - last) / 1000)
      last = now
      drawRef.current(ctx, w, h, t, dt)
    }

    const loop = (now: number) => {
      if (!visible) {
        running = false
        return
      }
      frame(now)
      raf = requestAnimationFrame(loop)
    }

    const start = () => {
      if (running || reduced) return
      running = true
      last = 0
      raf = requestAnimationFrame(loop)
    }

    if (reduced) {
      frame(performance.now(), staticTime)
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => frame(performance.now(), staticTime)) : null
      ro?.observe(canvas)
      return () => ro?.disconnect()
    }

    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              visible = entries.some((e) => e.isIntersecting)
              if (visible) start()
            },
            { threshold: 0.01 },
          )
        : null
    io?.observe(canvas)
    start()

    return () => {
      cancelAnimationFrame(raf)
      running = false
      io?.disconnect()
    }
  }, [canvasRef, reduced, staticTime])
}

/* ------------------------------------------------------------------ */
/* Hero: the celestial sphere (orthographic view, slow sidereal spin)   */
/* ------------------------------------------------------------------ */

const D2R = Math.PI / 180
const TAU = Math.PI * 2
const SPIN_DEG_PER_S = 1.4 // one full turn in ~4 min 17 s
const SPIN_RAMP_S = 3 // speed eases in, so the sphere never "starts" abruptly
const SPIN0_DEG = -180 // initial orientation: Orion / Taurus near the centre
const SWEEP_DEG_PER_S = 7 // one scan meridian, one turn in ~51 s
const TILT = 24 * D2R // the north celestial pole leans toward the viewer
const ROLL = -11 * D2R // slight lean of the axis, like a mounted globe
const CA = Math.cos(TILT)
const SA = Math.sin(TILT)
const CB = Math.cos(ROLL)
const SB = Math.sin(ROLL)
const MERIDIAN_PTS = 31
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
const TINTS = ['#ffffff', '#bae6fd', '#fde68a', '#e2e8f0', '#93c5fd']
const TINT_WEIGHTS = [0.3, 0.25, 0.14, 0.21, 0.1]

type HeroSource = { ra: number; dec: number; kind: 'high' | 'scout' | 'ztf' }

const HERO_SOURCES: HeroSource[] = [
  { ra: 216, dec: 16, kind: 'high' },
  { ra: 88, dec: -2, kind: 'high' },
  { ra: 152, dec: 7, kind: 'ztf' },
  { ra: 52, dec: -33, kind: 'scout' },
  { ra: 262, dec: -24, kind: 'ztf' },
  { ra: 304, dec: 41, kind: 'scout' },
  { ra: 12, dec: 28, kind: 'ztf' },
  { ra: 126, dec: -48, kind: 'high' },
  { ra: 340, dec: -14, kind: 'ztf' },
  { ra: 190, dec: 52, kind: 'scout' },
]

/** Equatorial (ICRS) unit vector from RA/Dec in degrees. */
function eqVec(raDeg: number, decDeg: number): [number, number, number] {
  const ra = raDeg * D2R
  const dec = decDeg * D2R
  const cd = Math.cos(dec)
  return [cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec)]
}

/** Galactic (l, b) in degrees to an equatorial unit vector (standard J2000 rotation). */
function galVec(lDeg: number, bDeg: number): [number, number, number] {
  const l = lDeg * D2R
  const b = bDeg * D2R
  const gx = Math.cos(b) * Math.cos(l)
  const gy = Math.cos(b) * Math.sin(l)
  const gz = Math.sin(b)
  return [
    -0.0548755604 * gx + 0.4941094279 * gy - 0.867666149 * gz,
    -0.8734370902 * gx - 0.44482963 * gy - 0.1980763734 * gz,
    -0.4838350155 * gx + 0.7469822445 * gy + 0.4559837762 * gz,
  ]
}

function makeCurve(n: number, f: (i: number) => [number, number, number]) {
  const a = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    const v = f(i)
    a[i * 3] = v[0]
    a[i * 3 + 1] = v[1]
    a[i * 3 + 2] = v[2]
  }
  return a
}

/** Background stars: realistic magnitude counts (many faint, few bright), concentrated toward the galactic plane. */
function buildStars(count: number) {
  const rand = mulberry32(7919)
  const lo = Math.pow(10, 0.5 * 1.2)
  const hi = Math.pow(10, 0.5 * 6.4)
  const list: Array<{ v: [number, number, number]; r: number; a: number; tint: number }> = []
  for (let i = 0; i < count; i++) {
    let v: [number, number, number]
    if (i % 100 < 42) {
      const g = rand() + rand() + rand() + rand() - 2
      v = galVec(rand() * 360, g * 17)
    } else {
      const z = rand() * 2 - 1
      const ph = rand() * TAU
      const sr = Math.sqrt(1 - z * z)
      v = [sr * Math.cos(ph), sr * Math.sin(ph), z]
    }
    const m = Math.log10(lo + rand() * (hi - lo)) / 0.5
    const r = Math.max(0.5, Math.min(1.6, 0.5 + (6.6 - m) * 0.2))
    const a = Math.min(0.95, 0.3 + 0.65 * Math.pow((6.6 - m) / 5.4, 1.5))
    const pick = rand()
    let acc = 0
    let tint = 0
    for (let k = 0; k < TINT_WEIGHTS.length; k++) {
      acc += TINT_WEIGHTS[k]
      if (pick <= acc) {
        tint = k
        break
      }
    }
    list.push({ v, r, a, tint })
  }
  list.sort((p, q) => p.tint - q.tint)
  const xyz = new Float32Array(count * 3)
  const r = new Float32Array(count)
  const a = new Float32Array(count)
  const counts = new Array<number>(TINTS.length).fill(0)
  list.forEach((s, i) => {
    xyz[i * 3] = s.v[0]
    xyz[i * 3 + 1] = s.v[1]
    xyz[i * 3 + 2] = s.v[2]
    r[i] = s.r
    a[i] = s.a
    counts[s.tint] += 1
  })
  const tintStart = [0]
  for (let k = 0; k < TINTS.length; k++) tintStart.push(tintStart[k] + counts[k])
  return { xyz, r, a, tintStart }
}

function buildSphereGeometry() {
  const meridian = (raDeg: number) => makeCurve(MERIDIAN_PTS, (i) => eqVec(raDeg, -90 + i * 6))
  const parallel = (decDeg: number) => makeCurve(73, (i) => eqVec(i * 5, decDeg))
  const grat: Float32Array[] = []
  for (let ra = 0; ra < 360; ra += 30) grat.push(meridian(ra))
  for (const d of [-60, -30, 30, 60]) grat.push(parallel(d))
  const eps = 23.4393 * D2R
  return {
    grat,
    equator: parallel(0),
    ecliptic: makeCurve(73, (i) => {
      const l = i * 5 * D2R
      return [Math.cos(l), Math.sin(l) * Math.cos(eps), Math.sin(l) * Math.sin(eps)]
    }),
    galactic: makeCurve(73, (i) => galVec(i * 5, 0)),
    meridian0: meridian(0),
    cons: CONSTELLATIONS.map((c) => ({
      name: c.name,
      v: makeCurve(c.stars.length, (i) => eqVec(c.stars[i][0], c.stars[i][1])),
    })),
    sources: makeCurve(HERO_SOURCES.length, (i) => eqVec(HERO_SOURCES[i].ra, HERO_SOURCES[i].dec)),
    hourMarks: makeCurve(6, (i) => eqVec(i * 60, 0)),
    stars: buildStars(760),
  }
}

/** Adds the visible (front) or hidden (back) parts of a curve to the current path, splitting exactly at the limb. */
function traceCurve(
  ctx: CanvasRenderingContext2D,
  curve: Float32Array,
  m: Float64Array,
  cx: number,
  cy: number,
  R: number,
  front: boolean,
) {
  const n = curve.length / 3
  let pen = false
  let ax = 0
  let ay = 0
  let az = 0
  for (let i = 0; i < n; i++) {
    const x = curve[i * 3]
    const y = curve[i * 3 + 1]
    const z = curve[i * 3 + 2]
    const bx = cx + R * (m[0] * x + m[1] * y + m[2] * z)
    const by = cy - R * (m[3] * x + m[4] * y + m[5] * z)
    const bz = m[6] * x + m[7] * y + m[8] * z
    const inB = front ? bz >= 0 : bz < 0
    if (i > 0) {
      const inA = front ? az >= 0 : az < 0
      if (inA && inB) {
        if (!pen) {
          ctx.moveTo(ax, ay)
          pen = true
        }
        ctx.lineTo(bx, by)
      } else if (inA && !inB) {
        const k = az / (az - bz)
        if (!pen) ctx.moveTo(ax, ay)
        ctx.lineTo(ax + k * (bx - ax), ay + k * (by - ay))
        pen = false
      } else if (!inA && inB) {
        const k = az / (az - bz)
        ctx.moveTo(ax + k * (bx - ax), ay + k * (by - ay))
        ctx.lineTo(bx, by)
        pen = true
      } else {
        pen = false
      }
    }
    ax = bx
    ay = by
    az = bz
  }
}

function strokeCurves(
  ctx: CanvasRenderingContext2D,
  curves: Float32Array[],
  m: Float64Array,
  cx: number,
  cy: number,
  R: number,
  front: boolean,
) {
  ctx.beginPath()
  for (let i = 0; i < curves.length; i++) traceCurve(ctx, curves[i], m, cx, cy, R, front)
  ctx.stroke()
}

/** Seconds of "sphere time": the spin speed eases in over SPIN_RAMP_S, then stays constant. */
function spinPhase(t: number) {
  if (t >= SPIN_RAMP_S) return t - SPIN_RAMP_S / 2
  const u = t / SPIN_RAMP_S
  return SPIN_RAMP_S * (u * u * u - (u * u * u * u) / 2)
}

const pad2 = (n: number) => String(n).padStart(2, '0')

function HeroSky({ reduced, recede }: { reduced: boolean; recede: { current: number } }) {
  const { t } = useI18n()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const geo = useMemo(buildSphereGeometry, [])
  const mat = useRef(new Float64Array(9))
  const sweepBuf = useRef(new Float32Array(MERIDIAN_PTS * 3))
  const gradCache = useRef<{ key: string; sphere: CanvasGradient; halo: CanvasGradient } | null>(null)
  const legend = { eq: t('Celestial equator'), ecl: t('Ecliptic'), gal: t('Galactic plane') }

  useCanvasLoop(
    canvasRef,
    (ctx, w, h, time) => {
      const fade = 1 - recede.current // annotations fade as the camera pulls back
      ctx.clearRect(0, 0, w, h)
      const R = Math.min(w, h) * 0.47
      const cx = w / 2
      const cy = h / 2
      const wide = w >= 620
      const showNotes = (w - 2 * R) / 2 >= 150

      // orientation: sidereal spin about the celestial pole, then tilt + roll of the axis
      const spinDeg = SPIN0_DEG + spinPhase(time) * SPIN_DEG_PER_S
      const th = spinDeg * D2R
      const c = Math.cos(th)
      const s = Math.sin(th)
      const m = mat.current
      m[0] = CB * c - SB * SA * s
      m[1] = -CB * s - SB * SA * c
      m[2] = -SB * CA
      m[3] = SB * c + CB * SA * s
      m[4] = -SB * s + CB * SA * c
      m[5] = CB * CA
      m[6] = -CA * s
      m[7] = -CA * c
      m[8] = SA

      // cached gradients
      const key = `${cx}|${cy}|${R}`
      let g = gradCache.current
      if (!g || g.key !== key) {
        const sphere = ctx.createRadialGradient(cx - R * 0.22, cy - R * 0.3, R * 0.04, cx, cy, R)
        sphere.addColorStop(0, '#12285a')
        sphere.addColorStop(0.55, '#07102a')
        sphere.addColorStop(1, '#030612')
        const halo = ctx.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.22)
        halo.addColorStop(0, 'rgba(56, 189, 248, 0.13)')
        halo.addColorStop(1, 'rgba(56, 189, 248, 0)')
        g = { key, sphere, halo }
        gradCache.current = g
      }

      // faint rim light, then the sphere body
      ctx.fillStyle = g.halo
      ctx.beginPath()
      ctx.arc(cx, cy, R * 1.22, 0, TAU)
      ctx.fill()
      ctx.fillStyle = g.sphere
      ctx.beginPath()
      ctx.arc(cx, cy, R, 0, TAU)
      ctx.fill()

      ctx.save()
      ctx.clip()

      // galactic plane (Milky Way band)
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      const bands: Array<[number, string]> = [
        [0.2, 'rgba(160, 190, 255, 0.03)'],
        [0.1, 'rgba(160, 190, 255, 0.04)'],
        [0.035, 'rgba(190, 210, 255, 0.055)'],
      ]
      for (const [wf, col] of bands) {
        ctx.lineWidth = R * wf
        ctx.strokeStyle = col
        strokeCurves(ctx, [geo.galactic], m, cx, cy, R, true)
      }

      // RA/Dec graticule, celestial equator, ecliptic (far side very faint)
      ctx.lineWidth = 1
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.045)'
      strokeCurves(ctx, geo.grat, m, cx, cy, R, false)
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.15)'
      strokeCurves(ctx, geo.grat, m, cx, cy, R, true)
      ctx.lineWidth = 1.1
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.09)'
      strokeCurves(ctx, [geo.equator], m, cx, cy, R, false)
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.34)'
      strokeCurves(ctx, [geo.equator], m, cx, cy, R, true)
      ctx.setLineDash([4, 5])
      ctx.lineWidth = 1.1
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.1)'
      strokeCurves(ctx, [geo.ecliptic], m, cx, cy, R, false)
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.38)'
      strokeCurves(ctx, [geo.ecliptic], m, cx, cy, R, true)
      ctx.setLineDash([])

      // stars: size and brightness follow magnitude; limb darkening for depth; far side almost invisible
      const st = geo.stars
      for (let k = 0; k < TINTS.length; k++) {
        ctx.fillStyle = TINTS[k]
        for (let i = st.tintStart[k]; i < st.tintStart[k + 1]; i++) {
          const x = st.xyz[i * 3]
          const y = st.xyz[i * 3 + 1]
          const z = st.xyz[i * 3 + 2]
          const dz = m[6] * x + m[7] * y + m[8] * z
          const px = cx + R * (m[0] * x + m[1] * y + m[2] * z)
          const py = cy - R * (m[3] * x + m[4] * y + m[5] * z)
          const rad = st.r[i]
          const alpha = dz >= 0 ? st.a[i] * (0.4 + 0.6 * Math.sqrt(dz)) : st.a[i] * 0.12
          ctx.globalAlpha = alpha
          ctx.beginPath()
          ctx.arc(px, py, dz >= 0 ? rad : rad * 0.8, 0, TAU)
          ctx.fill()
          if (rad > 1.3 && dz > 0.1) {
            ctx.globalAlpha = alpha * 0.12
            ctx.beginPath()
            ctx.arc(px, py, rad * 2.6, 0, TAU)
            ctx.fill()
          }
        }
      }
      ctx.globalAlpha = 1

      // constellations (visible side only)
      ctx.lineWidth = 1
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.24)'
      ctx.beginPath()
      for (const con of geo.cons) {
        let prevOk = false
        for (let i = 0; i < con.v.length / 3; i++) {
          const x = con.v[i * 3]
          const y = con.v[i * 3 + 1]
          const z = con.v[i * 3 + 2]
          if (m[6] * x + m[7] * y + m[8] * z > 0.04) {
            const px = cx + R * (m[0] * x + m[1] * y + m[2] * z)
            const py = cy - R * (m[3] * x + m[4] * y + m[5] * z)
            if (prevOk) ctx.lineTo(px, py)
            else ctx.moveTo(px, py)
            prevOk = true
          } else {
            prevOk = false
          }
        }
      }
      ctx.stroke()
      ctx.fillStyle = 'rgb(226, 240, 255)'
      for (const con of geo.cons) {
        for (let i = 0; i < con.v.length / 3; i++) {
          const x = con.v[i * 3]
          const y = con.v[i * 3 + 1]
          const z = con.v[i * 3 + 2]
          const dz = m[6] * x + m[7] * y + m[8] * z
          if (dz > 0.15) {
            ctx.globalAlpha = 0.85 * Math.min(1, dz * 1.3)
            ctx.beginPath()
            ctx.arc(cx + R * (m[0] * x + m[1] * y + m[2] * z), cy - R * (m[3] * x + m[4] * y + m[5] * z), 1.5, 0, TAU)
            ctx.fill()
          }
        }
      }
      ctx.globalAlpha = 1
      if (wide) {
        ctx.font = '10px ui-sans-serif, system-ui, sans-serif'
        ctx.fillStyle = 'rgb(125, 211, 252)'
        ctx.textAlign = 'left'
        for (const con of geo.cons) {
          const x = con.v[0]
          const y = con.v[1]
          const z = con.v[2]
          const dz = m[6] * x + m[7] * y + m[8] * z
          if (dz > 0.3) {
            ctx.globalAlpha = 0.55 * Math.min(1, (dz - 0.3) / 0.4) * fade
            ctx.fillText(con.name, cx + R * (m[0] * x + m[1] * y + m[2] * z) + 5, cy - R * (m[3] * x + m[4] * y + m[5] * z) - 4)
          }
        }
        ctx.globalAlpha = 1
      }

      // one slow scan meridian
      const sweepRa = (time * SWEEP_DEG_PER_S) % 360
      const sc = Math.cos(sweepRa * D2R)
      const ss = Math.sin(sweepRa * D2R)
      const sb = sweepBuf.current
      const base = geo.meridian0
      for (let i = 0; i < MERIDIAN_PTS; i++) {
        const x0 = base[i * 3]
        const y0 = base[i * 3 + 1]
        sb[i * 3] = x0 * sc - y0 * ss
        sb[i * 3 + 1] = x0 * ss + y0 * sc
        sb[i * 3 + 2] = base[i * 3 + 2]
      }
      ctx.lineWidth = 1.1
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.36)'
      strokeCurves(ctx, [sb], m, cx, cy, R, true)

      // illustrative candidate markers: thin rings, a little brighter right after the scan passes
      for (let i = 0; i < HERO_SOURCES.length; i++) {
        const x = geo.sources[i * 3]
        const y = geo.sources[i * 3 + 1]
        const z = geo.sources[i * 3 + 2]
        const dz = m[6] * x + m[7] * y + m[8] * z
        if (dz <= 0.02) continue
        const src = HERO_SOURCES[i]
        const px = cx + R * (m[0] * x + m[1] * y + m[2] * z)
        const py = cy - R * (m[3] * x + m[4] * y + m[5] * z)
        const rgb = src.kind === 'high' ? '251, 191, 36' : src.kind === 'scout' ? '52, 211, 153' : '56, 189, 248'
        const delta = (((sweepRa - src.ra) % 360) + 360) % 360
        const boost = delta < 24 ? 1 - delta / 24 : 0
        ctx.globalAlpha = Math.min(1, dz * 2.2)
        ctx.lineWidth = 1
        ctx.strokeStyle = `rgba(${rgb}, ${(0.5 + 0.4 * boost).toFixed(3)})`
        ctx.beginPath()
        ctx.arc(px, py, 5.2, 0, TAU)
        ctx.stroke()
        ctx.fillStyle = `rgb(${rgb})`
        ctx.beginPath()
        ctx.arc(px, py, 2.1, 0, TAU)
        ctx.fill()
        if (src.kind === 'high') {
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)'
          ctx.beginPath()
          ctx.moveTo(px - 12, py)
          ctx.lineTo(px - 8, py)
          ctx.moveTo(px + 8, py)
          ctx.lineTo(px + 12, py)
          ctx.moveTo(px, py - 12)
          ctx.lineTo(px, py - 8)
          ctx.moveTo(px, py + 8)
          ctx.lineTo(px, py + 12)
          ctx.stroke()
        }
      }
      ctx.globalAlpha = 1

      ctx.restore()

      // limb
      ctx.beginPath()
      ctx.arc(cx, cy, R, 0, TAU)
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.4)'
      ctx.lineWidth = 1.2
      ctx.stroke()

      // reference marks: RA hours on the equator, north celestial pole
      if (fade > 0.02) {
        ctx.font = `9px ${MONO}`
        ctx.textAlign = 'left'
        ctx.fillStyle = 'rgb(148, 163, 184)'
        for (let k = 0; k < 6; k++) {
          const x = geo.hourMarks[k * 3]
          const y = geo.hourMarks[k * 3 + 1]
          const dz = m[6] * x + m[7] * y
          if (dz > 0.3) {
            const px = cx + R * (m[0] * x + m[1] * y)
            const py = cy - R * (m[3] * x + m[4] * y)
            ctx.globalAlpha = 0.65 * Math.min(1, (dz - 0.3) * 2) * fade
            ctx.beginPath()
            ctx.arc(px, py, 1.4, 0, TAU)
            ctx.fill()
            ctx.fillText(`${k * 4}h`, px + 4, py + 11)
          }
        }
        const npx = cx + R * m[2]
        const npy = cy - R * m[5]
        ctx.globalAlpha = 0.75 * fade
        ctx.strokeStyle = 'rgb(148, 163, 184)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.arc(npx, npy, 2.4, 0, TAU)
        ctx.stroke()
        ctx.fillText('NCP', npx + 6, npy - 5)
        ctx.globalAlpha = 1
      }

      // side annotations (wide frames only)
      if (showNotes && fade > 0.02) {
        const padPx = 14
        ctx.font = `10px ${MONO}`
        ctx.textAlign = 'left'
        ctx.fillStyle = 'rgb(148, 163, 184)'
        ctx.globalAlpha = 0.85 * fade
        ctx.fillText('ICRS · J2000.0', padPx, padPx + 8)
        const raC = (((-90 - spinDeg) % 360) + 360) % 360
        const hh = Math.floor(raC / 15)
        const mm = Math.floor((raC / 15 - hh) * 60)
        ctx.fillText(`CENTER  RA ${pad2(hh)}h ${pad2(mm)}m · Dec +${(TILT / D2R).toFixed(1)}°`, padPx, h - padPx)

        const lx = w - padPx - 132
        let ly = padPx + 8
        ctx.lineWidth = 1.2
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.75)'
        ctx.beginPath()
        ctx.moveTo(lx, ly - 3)
        ctx.lineTo(lx + 18, ly - 3)
        ctx.stroke()
        ctx.fillText(legend.eq, lx + 26, ly)
        ly += 16
        ctx.setLineDash([3, 3])
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.8)'
        ctx.beginPath()
        ctx.moveTo(lx, ly - 3)
        ctx.lineTo(lx + 18, ly - 3)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.fillText(legend.ecl, lx + 26, ly)
        ly += 16
        ctx.lineWidth = 6
        ctx.lineCap = 'round'
        ctx.strokeStyle = 'rgba(160, 190, 255, 0.28)'
        ctx.beginPath()
        ctx.moveTo(lx + 3, ly - 3)
        ctx.lineTo(lx + 15, ly - 3)
        ctx.stroke()
        ctx.fillText(legend.gal, lx + 26, ly)
        ctx.globalAlpha = 1
      }
    },
    reduced,
    4,
  )

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={t('Slowly rotating celestial sphere with an illustrative scan line')}
      style={{ width: '100%', height: '100%', display: 'block' }}
    />
  )
}

/* ------------------------------------------------------------------ */
/* The sieve: five meshes (illustrative animation)                      */
/* ------------------------------------------------------------------ */

const MESHES = [
  { label: 'Scout', note: 'live public archives', pass: 0.86 },
  { label: 'Cross-Match', note: 'SIMBAD · Gaia · SkyBoT', pass: 0.8 },
  { label: 'Orbit Linker', note: 'motion + visibility', pass: 0.82 },
  { label: 'Skeptic', note: 'deterministic rules', pass: 0.58 },
  { label: 'Reporter', note: 'dossier from evidence', pass: 0.9 },
]
const MESH_Y = [0.17, 0.33, 0.49, 0.65, 0.81]

type Particle = {
  x: number
  y: number
  vy: number
  vx: number
  stage: number
  state: 'fall' | 'rejected' | 'settled'
  alpha: number
  age: number
}

function SieveCanvas({ reduced }: { reduced: boolean }) {
  const { t } = useI18n()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const sim = useRef({
    parts: [] as Particle[],
    acc: 0,
    flash: [0, 0, 0, 0, 0] as number[],
    rand: mulberry32(20261212),
    warmed: false,
  })

  useCanvasLoop(
    canvasRef,
    (ctx, w, h, _t, dt) => {
      const s = sim.current
      const rand = s.rand
      const padL = Math.min(150, w * 0.3)
      const trayY = h * 0.935

      const step = (d: number) => {
        s.acc += d * 22
        while (s.acc >= 1) {
          s.acc -= 1
          if (s.parts.length < 280) {
            s.parts.push({
              x: padL + rand() * (w - padL - 24),
              y: -6,
              vy: 62 + rand() * 38,
              vx: 0,
              stage: 0,
              state: 'fall',
              alpha: 0,
              age: 0,
            })
          }
        }
        for (const p of s.parts) {
          p.age += d
          if (p.state === 'fall') {
            p.alpha = Math.min(1, p.alpha + d * 3)
            p.y += p.vy * d
            while (p.stage < MESHES.length && p.y >= MESH_Y[p.stage] * h) {
              if (rand() < MESHES[p.stage].pass) {
                s.flash[p.stage] = Math.min(1, s.flash[p.stage] + 0.35)
                p.stage += 1
              } else {
                p.state = 'rejected'
                p.vx = (rand() - 0.5) * 70
                p.vy *= 0.3
                break
              }
            }
            if (p.state === 'fall' && p.stage >= MESHES.length && p.y >= trayY) {
              p.state = 'settled'
              p.y = trayY
              p.age = 0
            }
          } else if (p.state === 'rejected') {
            p.x += p.vx * d
            p.y += p.vy * d
            p.alpha -= d * 0.8
          } else {
            p.alpha -= d * 0.45
          }
        }
        s.parts = s.parts.filter((p) => p.alpha > 0.02)
        for (let i = 0; i < s.flash.length; i++) s.flash[i] = Math.max(0, s.flash[i] - d * 1.6)
      }

      if (!s.warmed) {
        s.warmed = true
        for (let i = 0; i < 240; i++) step(1 / 30)
      }
      if (!reduced) step(dt)

      ctx.clearRect(0, 0, w, h)

      // tray
      const trayGrad = ctx.createLinearGradient(padL - 20, 0, w, 0)
      trayGrad.addColorStop(0, 'rgba(251, 191, 36, 0)')
      trayGrad.addColorStop(0.5, 'rgba(251, 191, 36, 0.5)')
      trayGrad.addColorStop(1, 'rgba(251, 191, 36, 0)')
      ctx.strokeStyle = trayGrad
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(padL - 20, trayY + 6)
      ctx.lineTo(w - 10, trayY + 6)
      ctx.stroke()
      ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif'
      ctx.fillStyle = 'rgba(253, 230, 138, 0.95)'
      ctx.textAlign = 'left'
      ctx.fillText(t('SURVIVORS · candidates for human follow-up'), Math.max(12, padL - 20), trayY + 24)

      // meshes
      MESHES.forEach((m, i) => {
        const y = MESH_Y[i] * h
        const f = s.flash[i]
        const g = ctx.createLinearGradient(0, 0, w, 0)
        g.addColorStop(0, 'rgba(125, 211, 252, 0)')
        g.addColorStop(0.15, `rgba(125, 211, 252, ${0.35 + f * 0.4})`)
        g.addColorStop(0.85, `rgba(125, 211, 252, ${0.35 + f * 0.4})`)
        g.addColorStop(1, 'rgba(125, 211, 252, 0)')
        ctx.strokeStyle = g
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(w, y)
        ctx.stroke()
        ctx.save()
        ctx.setLineDash([2, 9])
        ctx.lineWidth = 4
        ctx.strokeStyle = `rgba(186, 230, 253, ${0.12 + f * 0.35})`
        ctx.beginPath()
        ctx.moveTo(padL - 30, y)
        ctx.lineTo(w - 10, y)
        ctx.stroke()
        ctx.restore()

        ctx.textAlign = 'left'
        ctx.font = '700 11px ui-sans-serif, system-ui, sans-serif'
        ctx.fillStyle = 'rgba(226, 232, 240, 0.95)'
        ctx.fillText(`${i + 1} · ${m.label.toUpperCase()}`, 12, y - 8)
        if (w >= 560) {
          ctx.textAlign = 'right'
          ctx.font = '11px ui-sans-serif, system-ui, sans-serif'
          ctx.fillStyle = 'rgba(148, 163, 184, 0.9)'
          ctx.fillText(t(m.note), w - 14, y - 8)
          ctx.textAlign = 'left'
        }
      })

      // particles: cool white -> amber as they survive more meshes
      for (const p of s.parts) {
        let rgb = '203, 232, 255'
        let r = 2.5
        if (p.state === 'rejected') {
          rgb = '251, 113, 133'
          r = 2.3
        } else {
          const k = Math.min(1, p.stage / MESHES.length)
          const rr = Math.round(203 + (251 - 203) * k)
          const gg = Math.round(232 + (191 - 232) * k)
          const bb = Math.round(255 + (36 - 255) * k)
          rgb = `${rr}, ${gg}, ${bb}`
          if (p.state === 'settled') r = 3.3
        }
        if (p.state === 'settled') {
          const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 12)
          glow.addColorStop(0, `rgba(251, 191, 36, ${(0.45 * p.alpha).toFixed(3)})`)
          glow.addColorStop(1, 'rgba(251, 191, 36, 0)')
          ctx.fillStyle = glow
          ctx.beginPath()
          ctx.arc(p.x, p.y, 12, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.fillStyle = `rgba(${rgb}, ${Math.max(0, Math.min(1, p.alpha)).toFixed(3)})`
        ctx.beginPath()
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
        ctx.fill()
      }
    },
    reduced,
    0,
  )

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={t('Illustration: points of light fall through five meshes; most are filtered out and a few survive')}
      style={{ width: '100%', height: '100%', display: 'block' }}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Page                                                                 */
/* ------------------------------------------------------------------ */

export const STAGES = [
  {
    icon: Telescope,
    title: 'Scout',
    text: 'Polls NASA JPL Scout and the ALeRCE broker for the ZTF survey, and keeps only candidates the archives have already published.',
    llm: 'No LLM',
  },
  {
    icon: Database,
    title: 'Cross-Match',
    text: 'Real 3″ cone searches on SIMBAD and Gaia DR3, plus SkyBoT for known asteroids. If a service fails, the result says “not run”.',
    llm: 'No LLM',
  },
  {
    icon: Orbit,
    title: 'Orbit Linker',
    text: 'Extrapolates the position 12 hours ahead and computes visibility from your location: altitude, Sun and Moon.',
    llm: 'No LLM',
  },
  {
    icon: Filter,
    title: 'Skeptic',
    text: 'Deterministic rules on detections, real/bogus scores, astrometric scatter, known objects and magnitude limits.',
    llm: 'LLM only explains',
  },
  {
    icon: Info,
    title: 'Reporter',
    text: 'Drafts a short dossier from the collected evidence only. Every figure links to the query that produced it.',
    llm: 'LLM only writes',
  },
]

const PILLARS = [
  {
    title: 'Every claim has a query',
    text: 'Each stage shows the exact request it made, with a link that anyone can open and check.',
  },
  {
    title: '“Not run” is never hidden',
    text: 'If a catalog times out, the interface says so instead of inventing a result.',
  },
  {
    title: 'Rules frozen before testing',
    text: 'The benchmark uses frozen rules, a development set and a separate holdout, with confidence intervals.',
  },
]

export const SOURCES = [
  'NASA JPL CNEOS Scout',
  'ZTF · ALeRCE broker',
  'SIMBAD (CDS)',
  'Gaia DR3 (ESA)',
  'SkyBoT (IMCCE)',
  'DSS2 · 2MASS · GALEX via CDS HiPS',
]

const wrap: CSSProperties = { maxWidth: 1180, margin: '0 auto', padding: '0 20px', width: '100%', boxSizing: 'border-box' }

export function Landing({ onEnter }: { onEnter: () => void }) {
  const reduced = usePrefersReducedMotion()
  const { t } = useI18n()
  const [showFloating, setShowFloating] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const headerRef = useRef<HTMLElement | null>(null)
  const recedeRef = useRef<HTMLDivElement | null>(null)
  const recedeProgress = useRef(0)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.repeat) return
      const el = document.activeElement
      if (el && el !== document.body && el.tagName !== 'HTML') return
      onEnter()
    }
    const onScroll = () => setShowFloating(window.scrollY > 760)
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll)
    }
  }, [onEnter])

  // The camera "pulls back" from the sphere as the visitor scrolls toward the second section.
  // One passive listener, throttled with rAF; only transform/opacity are written, and no React re-render happens.
  useEffect(() => {
    if (reduced) {
      recedeProgress.current = 0
      return
    }
    let raf = 0
    const apply = () => {
      raf = 0
      const vh = window.innerHeight || 800
      const range = vh * 0.95
      const y = Math.min(window.scrollY, range)
      const p = y / range
      const e = p * p * (3 - 2 * p)
      recedeProgress.current = e
      const g = recedeRef.current
      if (g) {
        g.style.transform = `translate3d(0, ${(y * 0.2).toFixed(1)}px, 0) scale(${(1 - 0.34 * e).toFixed(4)})`
        g.style.opacity = (1 - 0.82 * e).toFixed(3)
      }
      const hd = headerRef.current
      if (hd) hd.style.opacity = Math.max(0, 1 - p * 1.4).toFixed(3)
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(apply)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    apply()
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [reduced])

  // Second section arrives with a soft fade-up instead of appearing abruptly.
  useEffect(() => {
    const els = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('.ss-reveal') ?? [])
    if (reduced || typeof IntersectionObserver === 'undefined') {
      els.forEach((el) => el.classList.add('is-in'))
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (en.isIntersecting) {
            en.target.classList.add('is-in')
            io.unobserve(en.target)
          }
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -8% 0px' },
    )
    els.forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [reduced])

  const goTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
  }

  const delay = (s: number): CSSProperties => ({ animationDelay: `${s}s` })

  return (
    <div
      ref={rootRef}
      style={{
        position: 'relative',
        overflow: 'hidden',
        color: '#f1f5f9',
        background:
          'radial-gradient(1200px 520px at 50% -8%, rgba(56, 189, 248, 0.13), transparent 70%), radial-gradient(900px 480px at 85% 38%, rgba(251, 191, 36, 0.06), transparent 70%)',
      }}
    >
      {/* top bar */}
      <div style={{ ...wrap, display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 20, position: 'relative', zIndex: 5 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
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
            }}
          >
            <Telescope size={19} />
          </div>
          <span className="ss-serif" style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' }}>
            SkySieve <span style={{ color: '#fbbf24' }}>AI</span>
          </span>
        </div>
        <nav style={{ display: 'flex', alignItems: 'center', gap: 22 }}>
          <button type="button" className="ss-link ss-hide-sm" onClick={() => goTo('how')}>{t('How it works')}</button>
          <button type="button" className="ss-link ss-hide-sm" onClick={() => goTo('limits')}>{t('Limits')}</button>
          <a className="ss-link ss-hide-sm" href={REPO_URL} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            {t('Source')} <ExternalLink size={12} />
          </a>
          <LanguageSelect />
          <button type="button" className="ss-btn ss-btn-ghost" onClick={onEnter} style={{ padding: '8px 16px', fontSize: 13 }}>
            {t('Enter')}
          </button>
        </nav>
      </div>

      {/* hero */}
      <header ref={headerRef} style={{ ...wrap, textAlign: 'center', paddingTop: 'clamp(22px, 4vw, 48px)', position: 'relative', zIndex: 2 }}>
        <div
          className="ss-fade-up"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 14px',
            borderRadius: 999,
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: '0.04em',
            color: '#bae6fd',
            background: 'rgba(14, 165, 233, 0.1)',
            border: '1px solid rgba(56, 189, 248, 0.32)',
          }}
        >
          <span style={{ width: 7, height: 7, borderRadius: 99, background: '#34d399', boxShadow: '0 0 10px #34d399' }} />
          {t('Research prototype · live public data')}
        </div>

        <h1
          className="ss-serif ss-fade-up"
          style={{
            ...delay(0.08),
            margin: '22px 0 0',
            fontSize: 'clamp(46px, 9vw, 104px)',
            lineHeight: 1.02,
            fontWeight: 700,
            letterSpacing: '-0.02em',
            wordSpacing: '0.12em',
          }}
        >
          {t('Sift the')}{' '}
          <span
            style={{
              background: 'linear-gradient(100deg, #fde68a 0%, #fbbf24 38%, #7dd3fc 100%)',
              WebkitBackgroundClip: 'text',
              backgroundClip: 'text',
              color: 'transparent',
            }}
          >
            {t('sky.')}
          </span>
        </h1>

        <p
          className="ss-fade-up"
          style={{
            ...delay(0.18),
            margin: '20px auto 0',
            maxWidth: 680,
            fontSize: 'clamp(16px, 2.2vw, 20px)',
            lineHeight: 1.55,
            color: '#cbd5e1',
          }}
        >
          {t('SkySieve AI triages live public alerts from NASA JPL Scout and the ZTF survey through five transparent stages, and shows the query behind every claim.')}
        </p>

        <div className="ss-fade-up" style={{ ...delay(0.28), marginTop: 30, display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: 14 }}>
          <button type="button" className="ss-btn ss-btn-primary" onClick={onEnter} style={{ padding: '15px 30px', fontSize: 17 }}>
            {t('Enter the observatory')} <ArrowRight size={19} className="ss-flip" />
          </button>
          <button type="button" className="ss-btn ss-btn-ghost" onClick={() => goTo('how')} style={{ padding: '15px 24px', fontSize: 15 }}>
            {t('How it works')} <ChevronDown size={17} />
          </button>
        </div>
        <div className="ss-fade-in ss-hide-sm" style={{ ...delay(0.9), marginTop: 14, fontSize: 12, color: '#94a3b8' }}>
          {t('or press')} <span className="ss-kbd">Enter ↵</span>
        </div>
      </header>

      <section style={{ ...wrap, marginTop: 'clamp(18px, 3vw, 30px)', position: 'relative', zIndex: 1 }}>
        <div ref={recedeRef} style={{ transformOrigin: '50% 40%', willChange: reduced ? undefined : 'transform, opacity' }}>
          <div className="ss-fade-in ss-hero-globe" style={delay(0.35)}>
            <HeroSky reduced={reduced} recede={recedeProgress} />
          </div>
          <div style={{ marginTop: 10, textAlign: 'center', fontSize: 12, color: '#64748b' }}>
            {t('Illustrative celestial sphere · the live all-sky view in the observatory uses real alerts')}
          </div>
          <div className="ss-bob" style={{ display: 'flex', justifyContent: 'center', marginTop: 14, color: '#475569' }}>
            <ChevronDown size={22} />
          </div>
        </div>
      </section>

      {/* the sieve */}
      <section id="how" style={{ ...wrap, paddingTop: 'clamp(56px, 9vw, 110px)' }}>
        <div className="ss-reveal" style={{ textAlign: 'center', maxWidth: 760, margin: '0 auto' }}>
          <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.14em', color: '#fbbf24' }}>{t('HOW IT WORKS')}</div>
          <h2 className="ss-serif" style={{ margin: '10px 0 0', fontSize: 'clamp(32px, 5vw, 52px)', lineHeight: 1.08, letterSpacing: '-0.02em' }}>
            {t('A sieve with five meshes')}
          </h2>
          <p style={{ margin: '16px 0 0', fontSize: 17, lineHeight: 1.6, color: '#94a3b8' }}>
            {t("Public alerts fall in from the top. Deterministic code and explicit rules decide what survives each mesh, and what reaches the bottom is a short list worth a human's attention.")}
          </p>
        </div>
        <div
          className="ss-reveal"
          style={{
            marginTop: 34,
            height: 'clamp(380px, 50vw, 470px)',
            borderRadius: 22,
            border: '1px solid rgba(56, 189, 248, 0.2)',
            background: 'linear-gradient(180deg, rgba(8, 14, 32, 0.9), rgba(3, 6, 15, 0.95))',
            overflow: 'hidden',
            transitionDelay: '.12s',
          }}
        >
          <SieveCanvas reduced={reduced} />
        </div>
        <div style={{ marginTop: 10, textAlign: 'center', fontSize: 12, color: '#64748b' }}>
          {t('Illustrative animation, not live data. Rejected points turn coral; survivors turn amber.')}
        </div>
      </section>

      {/* stages */}
      <section style={{ ...wrap, paddingTop: 'clamp(40px, 6vw, 72px)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14 }}>
          {STAGES.map((s, i) => {
            const Icon = s.icon
            return (
              <div
                key={s.title}
                className="ss-card"
                style={{
                  borderRadius: 18,
                  border: '1px solid rgba(148, 163, 184, 0.18)',
                  background: 'rgba(15, 23, 42, 0.55)',
                  padding: 20,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 11,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: 'rgba(56, 189, 248, 0.12)',
                      border: '1px solid rgba(56, 189, 248, 0.3)',
                      color: '#7dd3fc',
                    }}
                  >
                    <Icon size={18} />
                  </div>
                  <span className="ss-mono" style={{ fontSize: 12, color: '#64748b' }}>0{i + 1}</span>
                </div>
                <div className="ss-serif" style={{ fontSize: 22, fontWeight: 600 }}>{s.title}</div>
                <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6, color: '#94a3b8', flex: 1 }}>{t(s.text)}</p>
                <div
                  style={{
                    alignSelf: 'flex-start',
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '3px 9px',
                    borderRadius: 999,
                    color: s.llm === 'No LLM' ? '#6ee7b7' : '#fcd34d',
                    background: s.llm === 'No LLM' ? 'rgba(16, 185, 129, 0.12)' : 'rgba(245, 158, 11, 0.12)',
                    border: s.llm === 'No LLM' ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(245, 158, 11, 0.32)',
                  }}
                >
                  {t(s.llm)}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* honest by design */}
      <section style={{ ...wrap, paddingTop: 'clamp(56px, 9vw, 110px)' }}>
        <div style={{ textAlign: 'center', maxWidth: 760, margin: '0 auto' }}>
          <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.14em', color: '#fbbf24' }}>{t('PRINCIPLES')}</div>
          <h2 className="ss-serif" style={{ margin: '10px 0 0', fontSize: 'clamp(32px, 5vw, 52px)', lineHeight: 1.08, letterSpacing: '-0.02em' }}>
            {t('Honest by design')}
          </h2>
        </div>
        <div style={{ marginTop: 34, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
          {PILLARS.map((p) => (
            <div key={p.title} style={{ borderRadius: 18, border: '1px solid rgba(148, 163, 184, 0.16)', background: 'rgba(15, 23, 42, 0.45)', padding: 22 }}>
              <ShieldCheck size={22} color="#34d399" />
              <div className="ss-serif" style={{ marginTop: 12, fontSize: 20, fontWeight: 600 }}>{t(p.title)}</div>
              <p style={{ margin: '8px 0 0', fontSize: 14, lineHeight: 1.6, color: '#94a3b8' }}>{t(p.text)}</p>
            </div>
          ))}
        </div>
      </section>

      {/* limits */}
      <section id="limits" style={{ ...wrap, paddingTop: 'clamp(56px, 9vw, 110px)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
          <div style={{ borderRadius: 20, border: '1px solid rgba(52, 211, 153, 0.25)', background: 'rgba(16, 185, 129, 0.05)', padding: 26 }}>
            <div className="ss-serif" style={{ fontSize: 24, fontWeight: 600, color: '#6ee7b7' }}>{t('What it is')}</div>
            <ul style={{ margin: '14px 0 0', paddingLeft: 20, fontSize: 15, lineHeight: 1.75, color: '#cbd5e1' }}>
              <li>{t('A triage and verification aid for candidates already published by JPL Scout and ZTF / ALeRCE.')}</li>
              <li>{t('A transparent test bed for AI-assisted sky surveys, with a public benchmark.')}</li>
              <li>{t('Open source, so every rule and query can be inspected.')}</li>
            </ul>
          </div>
          <div style={{ borderRadius: 20, border: '1px solid rgba(251, 113, 133, 0.25)', background: 'rgba(244, 63, 94, 0.05)', padding: 26 }}>
            <div className="ss-serif" style={{ fontSize: 24, fontWeight: 600, color: '#fda4af' }}>{t('What it is not')}</div>
            <ul style={{ margin: '14px 0 0', paddingLeft: 20, fontSize: 15, lineHeight: 1.75, color: '#cbd5e1' }}>
              <li>{t('A tool that confirms discoveries or proves that an object is real.')}</li>
              <li>{t('A way to submit astrometry to the Minor Planet Center.')}</li>
              <li>{t('Affiliated with or endorsed by NASA, Caltech, ESA or the ZTF collaboration.')}</li>
            </ul>
          </div>
        </div>

        <div style={{ marginTop: 34, display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 10 }}>
          {SOURCES.map((s) => (
            <span
              key={s}
              style={{
                fontSize: 12.5,
                fontWeight: 600,
                padding: '7px 14px',
                borderRadius: 999,
                color: '#94a3b8',
                border: '1px solid rgba(148, 163, 184, 0.22)',
                background: 'rgba(15, 23, 42, 0.5)',
              }}
            >
              {s}
            </span>
          ))}
        </div>
      </section>

      {/* final call to action */}
      <section style={{ ...wrap, padding: 'clamp(70px, 10vw, 130px) 20px clamp(50px, 8vw, 90px)', textAlign: 'center' }}>
        <h2 className="ss-serif" style={{ margin: 0, fontSize: 'clamp(34px, 6vw, 64px)', lineHeight: 1.05, letterSpacing: '-0.02em' }}>
          {t('See the live sky.')}
        </h2>
        <p style={{ margin: '14px auto 0', maxWidth: 520, fontSize: 16, lineHeight: 1.6, color: '#94a3b8' }}>
          {t('The observatory runs a fresh sweep on entry. Every candidate opens with its evidence, one query at a time.')}
        </p>
        <div style={{ marginTop: 28 }}>
          <button type="button" className="ss-btn ss-btn-primary" onClick={onEnter} style={{ padding: '16px 34px', fontSize: 18 }}>
            {t('Enter')} <ArrowRight size={20} className="ss-flip" />
          </button>
        </div>
      </section>

      <footer style={{ borderTop: '1px solid rgba(148, 163, 184, 0.14)', padding: '24px 0 34px' }}>
        <div style={{ ...wrap, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12, fontSize: 12.5, color: '#64748b' }}>
          <span>{t('SkySieve AI · independent research prototype')}</span>
          <a className="ss-link" href={REPO_URL} target="_blank" rel="noreferrer" style={{ fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            github.com/BondJamesOO7/skysieve-ai <ExternalLink size={12} />
          </a>
        </div>
        <div style={{ ...wrap, marginTop: 10, fontSize: 11.5, lineHeight: 1.6, color: '#475569' }}>
          {t('Not affiliated with or endorsed by NASA, Caltech, ESA, CDS, IMCCE or the ZTF collaboration. Data come from their public services; all names belong to their owners.')}
        </div>
      </footer>

      {/* floating Enter, shown after scrolling past the hero */}
      <div
        style={{
          position: 'fixed',
          right: 18,
          bottom: 18,
          zIndex: 40,
          opacity: showFloating ? 1 : 0,
          pointerEvents: showFloating ? 'auto' : 'none',
          transform: showFloating ? 'translateY(0)' : 'translateY(12px)',
          transition: 'opacity .25s ease, transform .25s ease',
        }}
      >
        <button type="button" className="ss-btn ss-btn-primary" onClick={onEnter} tabIndex={showFloating ? 0 : -1} style={{ padding: '11px 20px', fontSize: 14 }}>
          {t('Enter')} <ArrowRight size={16} className="ss-flip" />
        </button>
      </div>
    </div>
  )
}
