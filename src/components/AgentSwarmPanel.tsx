import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Loader2,
  MapPin,
  Moon,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
} from 'lucide-react'
import { evaluateSkepticRules } from '../../api/_lib/skeptic'
import type { CatalogQueryResult, ExplainResponse, SimbadMatch, SkyCandidate } from '../../api/_lib/types'
import {
  computeVisibilityReport,
  type ObserverLocation,
  type VisibilityReport,
} from '../lib/astronomy'

export function formatMpc80Line(c: SkyCandidate): string {
  const desig = c.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 7).padEnd(7, ' ')
  const dt = new Date(c.lastSeenUtc.replace(' UTC', 'Z'))
  const validDt = Number.isNaN(dt.getTime()) ? new Date() : dt
  const year = validDt.getUTCFullYear()
  const month = String(validDt.getUTCMonth() + 1).padStart(2, '0')
  const dayFrac = (
    validDt.getUTCDate() +
    (validDt.getUTCHours() + validDt.getUTCMinutes() / 60 + validDt.getUTCSeconds() / 3600) / 24
  )
    .toFixed(5)
    .padStart(8, '0')

  const raHoursTotal = (((c.ra % 360) + 360) % 360) / 15
  const raH = Math.floor(raHoursTotal)
  const raMFloat = (raHoursTotal - raH) * 60
  const raM = Math.floor(raMFloat)
  const raS = ((raMFloat - raM) * 60).toFixed(2).padStart(5, '0')
  const raStr = `${String(raH).padStart(2, '0')} ${String(raM).padStart(2, '0')} ${raS}`

  const decSign = c.dec >= 0 ? '+' : '-'
  const absDec = Math.abs(c.dec)
  const decD = Math.floor(absDec)
  const decMFloat = (absDec - decD) * 60
  const decM = Math.floor(decMFloat)
  const decS = ((decMFloat - decM) * 60).toFixed(1).padStart(4, '0')
  const decStr = `${decSign}${String(decD).padStart(2, '0')} ${String(decM).padStart(2, '0')} ${decS}`

  const magVal = c.apparentMagnitude ?? 20.0
  const magStr = magVal.toFixed(1).padStart(5, ' ')
  const band = c.apparentMagnitudeBand === 'g' || c.apparentMagnitudeBand === 'r' || c.apparentMagnitudeBand === 'i' ? c.apparentMagnitudeBand : 'V'
  const obsCode = c.archive === 'NASA JPL Scout' ? '500' : 'I41'

  return `     ${desig}  C${year} ${month} ${dayFrac} ${raStr} ${decStr}         ${magStr} ${band}      ${obsCode}`
}

function haversineArcsec(ra1Deg: number, dec1Deg: number, ra2Deg: number, dec2Deg: number): number {
  const toRad = Math.PI / 180
  const ra1 = ra1Deg * toRad
  const dec1 = dec1Deg * toRad
  const ra2 = ra2Deg * toRad
  const dec2 = dec2Deg * toRad
  const dRa = ra2 - ra1
  const dDec = dec2 - dec1
  const a =
    Math.sin(dDec / 2) ** 2 +
    Math.cos(dec1) * Math.cos(dec2) * Math.sin(dRa / 2) ** 2
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
  return Number(((c * 180) / Math.PI * 3600).toFixed(3))
}

async function tryBrowserSimbadTap(c: SkyCandidate): Promise<SkyCandidate['crossMatch']['simbad'] | null> {
  if (c.crossMatch.simbad.status !== 'not_run') return null
  try {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 5500)
    const res = await fetch(c.crossMatch.simbad.queryUrl, { signal: controller.signal })
    window.clearTimeout(timer)
    if (!res.ok) return null
    const payload = (await res.json()) as {
      metadata?: Array<{ name?: string }>
      data?: Array<Array<unknown>>
    }
    const cols = Array.isArray(payload.metadata) ? payload.metadata.map((m) => String(m?.name ?? '')) : []
    const rows = Array.isArray(payload.data) ? payload.data : []
    const matches: SimbadMatch[] = rows
      .map((row) => {
        const rec: Record<string, unknown> = {}
        cols.forEach((col, i) => {
          rec[col] = row[i]
        })
        const mRa = Number(rec.ra)
        const mDec = Number(rec.dec)
        return {
          mainId: String(rec.main_id ?? 'Unknown'),
          otype: String(rec.otype ?? 'Unknown'),
          ra: Number.isFinite(mRa) ? mRa : c.ra,
          dec: Number.isFinite(mDec) ? mDec : c.dec,
          sepArcsec: Number.isFinite(mRa) && Number.isFinite(mDec) ? haversineArcsec(c.ra, c.dec, mRa, mDec) : 0,
        }
      })
      .sort((a, b) => a.sepArcsec - b.sepArcsec)

    return {
      ...c.crossMatch.simbad,
      status: matches.length > 0 ? 'match' : 'no_match',
      reason: undefined,
      queriedAtUtc: new Date().toISOString(),
      matchCount: matches.length,
      matches,
      rawSummary:
        matches.length > 0
          ? matches.map((m) => `${m.mainId} [${m.otype}] (${m.sepArcsec}")`).join('; ')
          : '0 rows within 3.0" (IDIA TAP via browser)',
      attempts: [
        ...c.crossMatch.simbad.attempts,
        { url: c.crossMatch.simbad.queryUrl, httpStatus: res.status, detail: `Browser CORS 200 OK (${matches.length} rows)` },
      ],
    }
  } catch {
    return null
  }
}

function renderCatalogStatusBadge(status: CatalogQueryResult<unknown>['status'], count: number) {
  if (status === 'not_applicable') return { text: 'N/A (FAST MOVER)', color: '#94a3b8' }
  if (status === 'not_run') return { text: 'NOT RUN', color: '#fbbf24' }
  if (status === 'match') return { text: `MATCH (${count})`, color: '#fda4af' }
  return { text: 'NO MATCH (0)', color: '#6ee7b7' }
}

const OBSERVATORY_PRESETS: Array<{ label: string; lat: number; lon: number; elev: number }> = [
  { label: 'Cerro Paranal (CL)', lat: -24.6275, lon: -70.4044, elev: 2635 },
  { label: 'São Paulo (BR)', lat: -23.5505, lon: -46.6333, elev: 760 },
  { label: 'Palomar (US)', lat: 33.3563, lon: -116.865, elev: 1712 },
  { label: 'Roque de los Muchachos (ES)', lat: 28.7636, lon: -17.8947, elev: 2396 },
]

export function AgentSwarmPanel({
  candidate,
  observer,
  onObserverChange,
  onRequestBrowserLocation,
  onCandidateUpdated,
  onUsageLogged,
  onExportJson,
}: {
  candidate: SkyCandidate
  observer: ObserverLocation
  onObserverChange: (loc: ObserverLocation) => void
  onRequestBrowserLocation: () => void
  onCandidateUpdated: (updated: SkyCandidate) => void
  onUsageLogged: (resp: ExplainResponse) => void
  onExportJson: (c: SkyCandidate, vis: VisibilityReport, explain: ExplainResponse | null) => void
}) {
  const [showCalcDetails, setShowCalcDetails] = useState(false)
  const [showAttemptLogs, setShowAttemptLogs] = useState(false)
  const [showManualLoc, setShowManualLoc] = useState(false)
  const [manualLat, setManualLat] = useState(String(observer.latitude))
  const [manualLon, setManualLon] = useState(String(observer.longitude))
  const [manualElev, setManualElev] = useState(String(observer.elevationM))
  const [runningCrossMatch, setRunningCrossMatch] = useState(false)
  const [explainLoading, setExplainLoading] = useState(false)
  const [explainData, setExplainData] = useState<ExplainResponse | null>(null)
  const [copiedMpc, setCopiedMpc] = useState(false)
  const browserSimbadTriedRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    setManualLat(String(observer.latitude))
    setManualLon(String(observer.longitude))
    setManualElev(String(observer.elevationM))
  }, [observer])

  useEffect(() => {
    if (candidate.crossMatch.simbad.status !== 'not_run') return
    if (browserSimbadTriedRef.current.has(candidate.id)) return
    browserSimbadTriedRef.current.add(candidate.id)

    void (async () => {
      const simbadRes = await tryBrowserSimbadTap(candidate)
      if (!simbadRes) return
      const nextCrossMatch = { ...candidate.crossMatch, simbad: simbadRes }
      const nextSkeptic = evaluateSkepticRules({
        id: candidate.id,
        archive: candidate.archive,
        detections: candidate.detections,
        apparentMagnitude: candidate.apparentMagnitude,
        apparentMagnitudeBand: candidate.apparentMagnitudeBand,
        scoutMetrics: candidate.scoutMetrics,
        ztfMetrics: candidate.ztfMetrics,
        crossMatch: nextCrossMatch,
        evidence: candidate.evidence,
      })
      onCandidateUpdated({
        ...candidate,
        crossMatch: nextCrossMatch,
        skeptic: nextSkeptic,
      })
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate.id])

  const visibility = useMemo(
    () => computeVisibilityReport(candidate.ra, candidate.dec, candidate.motion, observer),
    [candidate.ra, candidate.dec, candidate.motion, observer],
  )

  const runExplain = async (target: SkyCandidate, vis: VisibilityReport) => {
    setExplainLoading(true)
    try {
      const res = await fetch('/api/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidate: target,
          visibility: {
            observerLabel: vis.observer.label,
            latitude: vis.observer.latitude,
            longitude: vis.observer.longitude,
            targetAltNowDeg: vis.targetAltNowDeg,
            sunAltNowDeg: vis.sunAltNowDeg,
            moonAltNowDeg: vis.moonAltNowDeg,
            moonIlluminationPct: vis.moonIlluminationPct,
            moonSeparationDeg: vis.moonSeparationNowDeg,
            darkObservableHoursNext24h: vis.darkObservableHoursNext24h,
            projectedPlus12hRa: vis.plus12h.nextRaDeg,
            projectedPlus12hDec: vis.plus12h.nextDecDeg,
          },
        }),
      })
      const json = (await res.json()) as ExplainResponse
      if (json.ok) {
        setExplainData(json)
        onUsageLogged(json)
      }
    } catch {
      setExplainData(null)
    } finally {
      setExplainLoading(false)
    }
  }

  useEffect(() => {
    setExplainData(null)
    void runExplain(candidate, visibility)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate.id, candidate.crossMatch.simbad.queriedAtUtc, candidate.crossMatch.gaia.queriedAtUtc, candidate.crossMatch.skybot.queriedAtUtc])

  const handleRunCrossMatchNow = async () => {
    setRunningCrossMatch(true)
    try {
      const res = await fetch('/api/crossmatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidate }),
      })
      const json = (await res.json()) as {
        ok: boolean
        crossMatch?: SkyCandidate['crossMatch']
        skeptic?: SkyCandidate['skeptic']
      }
      if (json.ok && json.crossMatch && json.skeptic) {
        let nextCrossMatch = json.crossMatch
        if (nextCrossMatch.simbad.status === 'not_run') {
          const browserSimbad = await tryBrowserSimbadTap(candidate)
          if (browserSimbad) {
            nextCrossMatch = { ...nextCrossMatch, simbad: browserSimbad }
          }
        }
        const nextSkeptic = evaluateSkepticRules({
          id: candidate.id,
          archive: candidate.archive,
          detections: candidate.detections,
          apparentMagnitude: candidate.apparentMagnitude,
          apparentMagnitudeBand: candidate.apparentMagnitudeBand,
          scoutMetrics: candidate.scoutMetrics,
          ztfMetrics: candidate.ztfMetrics,
          crossMatch: nextCrossMatch,
          evidence: candidate.evidence,
        })
        onCandidateUpdated({
          ...candidate,
          crossMatch: nextCrossMatch,
          skeptic: nextSkeptic,
        })
      }
    } finally {
      setRunningCrossMatch(false)
    }
  }

  const copyMpcLine = async () => {
    try {
      await navigator.clipboard.writeText(formatMpc80Line(candidate))
      setCopiedMpc(true)
      window.setTimeout(() => setCopiedMpc(false), 2000)
    } catch {
      // Ignore
    }
  }

  const downloadMpc80 = () => {
    const header = [
      'COD 500',
      'COM DRAFT ASTROMETRY EXPORT ONLY — NOT SUBMITTED TO MPC',
      `COM Candidate ${candidate.id} (${candidate.archive})`,
      formatMpc80Line(candidate),
      '',
    ].join('\n')
    const blob = new Blob([header], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `skysieve-${candidate.id.toLowerCase()}-mpc80-draft.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  const { simbad, gaia, skybot } = candidate.crossMatch
  const catalogs = [simbad, gaia, skybot]
  const applicableCatalogs = catalogs.filter((q) => q.status !== 'not_applicable')
  const succeededCount = applicableCatalogs.filter((q) => q.status === 'match' || q.status === 'no_match').length
  const notRunCount = applicableCatalogs.filter((q) => q.status === 'not_run').length
  const anyCrossMatchNotRun = notRunCount > 0
  const allApplicableFailed = applicableCatalogs.length > 0 && succeededCount === 0

  let bannerTitle = 'All deterministic/LLM stages executed with verifiable queries'
  let bannerBg = 'rgba(16, 185, 129, 0.12)'
  let bannerBorder = '1px solid rgba(16, 185, 129, 0.35)'
  let bannerTextColor = '#6ee7b7'

  if (applicableCatalogs.length === 0) {
    bannerTitle = 'Stationary Cross-Match N/A (fast-moving NEOCP tracklet)'
  } else if (allApplicableFailed) {
    bannerTitle = 'Cross-Match unavailable (0 catalog queries succeeded)'
    bannerBg = 'rgba(244, 63, 94, 0.14)'
    bannerBorder = '1px solid rgba(244, 63, 94, 0.45)'
    bannerTextColor = '#fda4af'
  } else if (anyCrossMatchNotRun) {
    bannerTitle = `Partial Cross-Match (${succeededCount}/${applicableCatalogs.length} catalogs succeeded)`
    bannerBg = 'rgba(245, 158, 11, 0.12)'
    bannerBorder = '1px solid rgba(245, 158, 11, 0.4)'
    bannerTextColor = '#fcd34d'
  }

  const simBadge = renderCatalogStatusBadge(simbad.status, simbad.matchCount)
  const gaiaBadge = renderCatalogStatusBadge(gaia.status, gaia.matchCount)
  const skybotBadge = renderCatalogStatusBadge(skybot.status, skybot.matchCount)
  const allAttempts = [...simbad.attempts, ...gaia.attempts, ...skybot.attempts]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div
        style={{
          borderRadius: 10,
          padding: '8px 10px',
          background: bannerBg,
          border: bannerBorder,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div>
          <div style={{ fontSize: 11, fontWeight: 800, color: '#fff', fontFamily: 'monospace' }}>
            {candidate.id} · Heuristic {candidate.skeptic.heuristicScore}/100 ({candidate.skeptic.priority})
          </div>
          <div style={{ fontSize: 10, color: bannerTextColor }}>{bannerTitle}</div>
        </div>
        <span style={{ fontSize: 10, fontWeight: 800, fontFamily: 'monospace', color: '#cbd5e1', whiteSpace: 'nowrap' }}>
          {candidate.skeptic.passedCount}P / {candidate.skeptic.flaggedCount}F / {candidate.skeptic.notRunCount}NR / {candidate.skeptic.notApplicableCount}N/A
        </span>
      </div>

      <div style={{ borderRadius: 10, background: '#040814', border: '1px solid #1e293b', padding: '8px 10px', fontSize: 11 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#7dd3fc', fontWeight: 700 }}>
            <MapPin size={12} />
            <span>
              Observer: {observer.label} ({observer.latitude.toFixed(2)}°, {observer.longitude.toFixed(2)}°)
            </span>
          </span>
          <div style={{ display: 'flex', gap: 5 }}>
            <button
              type="button"
              onClick={onRequestBrowserLocation}
              style={{
                padding: '3px 7px',
                borderRadius: 6,
                fontSize: 10,
                fontWeight: 700,
                background: 'rgba(56, 189, 248, 0.16)',
                color: '#7dd3fc',
                border: '1px solid rgba(56, 189, 248, 0.35)',
              }}
            >
              Use Browser GPS
            </button>
            <button
              type="button"
              onClick={() => setShowManualLoc((v) => !v)}
              style={{
                padding: '3px 7px',
                borderRadius: 6,
                fontSize: 10,
                fontWeight: 700,
                background: '#1e293b',
                color: '#cbd5e1',
                border: '1px solid #334155',
              }}
            >
              {showManualLoc ? 'Hide Manual' : 'Edit Lat/Lon'}
            </button>
          </div>
        </div>

        {showManualLoc && (
          <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid #1e293b', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {OBSERVATORY_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() =>
                    onObserverChange({
                      label: p.label,
                      latitude: p.lat,
                      longitude: p.lon,
                      elevationM: p.elev,
                      source: 'manual',
                    })
                  }
                  style={{
                    padding: '3px 6px',
                    borderRadius: 5,
                    fontSize: 10,
                    background: '#0f172a',
                    color: '#94a3b8',
                    border: '1px solid #334155',
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: 5 }}>
              <input
                type="number"
                step="0.01"
                value={manualLat}
                onChange={(e) => setManualLat(e.target.value)}
                placeholder="Lat"
                style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#fff', padding: '4px 6px', fontSize: 11, width: '100%' }}
              />
              <input
                type="number"
                step="0.01"
                value={manualLon}
                onChange={(e) => setManualLon(e.target.value)}
                placeholder="Lon"
                style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#fff', padding: '4px 6px', fontSize: 11, width: '100%' }}
              />
              <input
                type="number"
                step="10"
                value={manualElev}
                onChange={(e) => setManualElev(e.target.value)}
                placeholder="Elev (m)"
                style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#fff', padding: '4px 6px', fontSize: 11, width: '100%' }}
              />
              <button
                type="button"
                onClick={() => {
                  const lat = Number(manualLat)
                  const lon = Number(manualLon)
                  const elev = Number(manualElev) || 0
                  if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
                    onObserverChange({
                      label: 'Manual Coordinates',
                      latitude: lat,
                      longitude: lon,
                      elevationM: elev,
                      source: 'manual',
                    })
                    setShowManualLoc(false)
                  }
                }}
                style={{ padding: '4px 8px', borderRadius: 6, background: '#38bdf8', color: '#020617', fontWeight: 800, fontSize: 10 }}
              >
                Apply
              </button>
            </div>
          </div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <div style={{ borderRadius: 10, background: 'rgba(56, 189, 248, 0.08)', border: '1px solid rgba(56, 189, 248, 0.28)', padding: '8px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, fontWeight: 800, color: '#7dd3fc' }}>
            <Compass size={12} /> <span>TARGET VISIBILITY (24H)</span>
          </div>
          <div style={{ marginTop: 3, fontSize: 14, fontWeight: 800, color: '#fff' }}>
            {visibility.darkObservableHoursNext24h}h dark &ge; 20°
          </div>
          <div style={{ marginTop: 3, fontSize: 10, color: '#cbd5e1', lineHeight: 1.4 }}>
            Now Alt: <strong>{visibility.targetAltNowDeg}°</strong> (Az {visibility.targetAzNowDeg}°) · Peak: <strong>{visibility.maxTargetAltNext24hDeg}°</strong>
            {visibility.bestTimeUtc ? ` @ ${visibility.bestTimeUtc}` : ''}
          </div>
          <div style={{ marginTop: 3, fontSize: 10, color: '#94a3b8' }}>
            {visibility.plus12h.available && visibility.plus12h.nextRaDeg !== null
              ? `+12h (${visibility.plus12h.methodLabel}): RA ${visibility.plus12h.nextRaDeg.toFixed(3)}°, Dec ${visibility.plus12h.nextDecDeg!.toFixed(3)}° (Alt ${visibility.targetAlt12hDeg}°)`
              : '+12h position: unavailable (no directional rate)'}
          </div>
        </div>

        <div style={{ borderRadius: 10, background: 'rgba(192, 132, 252, 0.08)', border: '1px solid rgba(192, 132, 252, 0.28)', padding: '8px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, fontWeight: 800, color: '#d8b4fe' }}>
            <Sun size={12} /> <Moon size={12} /> <span>SUN &amp; MOON CONDITIONS</span>
          </div>
          <div style={{ marginTop: 3, fontSize: 12, fontWeight: 800, color: '#fff' }}>
            {visibility.twilightState}
          </div>
          <div style={{ marginTop: 3, fontSize: 10, color: '#cbd5e1', lineHeight: 1.4 }}>
            Sun Alt: <strong>{visibility.sunAltNowDeg}°</strong> · Moon Alt: <strong>{visibility.moonAltNowDeg}°</strong>
          </div>
          <div style={{ marginTop: 3, fontSize: 10, color: '#94a3b8' }}>
            Moon Illum: <strong>{visibility.moonIlluminationPct}%</strong> · Sep: <strong>{visibility.moonSeparationNowDeg}°</strong>
          </div>
        </div>
      </div>

      <div style={{ borderRadius: 12, background: '#03060f', border: '1px solid #1e293b', padding: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10, fontFamily: 'monospace', color: '#94a3b8' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#7dd3fc', fontWeight: 700 }}>
            <Bot size={12} /> 5-AGENT EVIDENCE PIPELINE
          </span>
          <span>
            {explainData?.llmStatus === 'completed'
              ? `${explainData.model}: ${explainData.usage.totalTokens} TOKENS ($${explainData.usage.measuredCostUsd.toFixed(5)})`
              : '0 LLM TOKENS USED'}
          </span>
        </div>

        <div style={{ borderLeft: '2px solid #38bdf8', paddingLeft: 8, fontSize: 11, lineHeight: 1.45 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontWeight: 800, color: '#38bdf8', fontFamily: 'monospace' }}>[1. Scout · Code Only]</span>
            <span style={{ fontSize: 9, fontFamily: 'monospace', padding: '1px 5px', borderRadius: 4, background: '#0f172a', color: '#7dd3fc' }}>NO LLM</span>
          </div>
          <div style={{ color: '#cbd5e1', marginTop: 2 }}>
            {candidate.archive === 'NASA JPL Scout' ? (
              <>
                Ingested Scout NEOCP tracklet · <strong>H = {candidate.absoluteMagnitudeH ?? 'n/a'}</strong> (abs) ·{' '}
                <strong>Vmag = {candidate.apparentMagnitude ?? 'n/a'}</strong> (Scout predicted apparent) · {candidate.detections} obs · arc{' '}
                {candidate.scoutMetrics?.arcHours ?? 'n/a'}h · unc {candidate.scoutMetrics?.uncArcmin ?? 'n/a'}′
              </>
            ) : (
              <>
                Ingested ALeRCE alert ·{' '}
                <strong>
                  {candidate.apparentMagnitudeBand ?? 'mag'} = {candidate.apparentMagnitude ?? 'n/a'}
                </strong>{' '}
                (latest PSF) · {candidate.detections} dets · RF {candidate.ztfMetrics?.rfClass ?? 'n/a'} ·{' '}
                {candidate.ztfMetrics?.ssDistArcsec !== null && candidate.ztfMetrics?.ssDistArcsec !== undefined
                  ? `MPC ssdistnr=${candidate.ztfMetrics.ssDistArcsec}" (${candidate.ztfMetrics.ssName ?? 'SSO'})`
                  : 'MPC ssdistnr=none'}
              </>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4, fontSize: 10 }}>
            <a href={candidate.evidence.apiSummaryUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#38bdf8', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
              <span>Verify Summary API</span> <ExternalLink size={10} />
            </a>
            {candidate.evidence.apiEphemerisUrl && (
              <a href={candidate.evidence.apiEphemerisUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#38bdf8', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <span>Verify Scout Ephemeris API</span> <ExternalLink size={10} />
              </a>
            )}
            {candidate.evidence.detectionsApiUrl && (
              <a href={candidate.evidence.detectionsApiUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#38bdf8', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <span>Verify ALeRCE Detections</span> <ExternalLink size={10} />
              </a>
            )}
            {candidate.evidence.probabilitiesApiUrl && (
              <a href={candidate.evidence.probabilitiesApiUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#38bdf8', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <span>Verify Probabilities</span> <ExternalLink size={10} />
              </a>
            )}
          </div>
        </div>

        <div style={{ borderLeft: '2px solid #34d399', paddingLeft: 8, fontSize: 11, lineHeight: 1.45 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span style={{ fontWeight: 800, color: '#34d399', fontFamily: 'monospace' }}>[2. Cross-Match · Stars 3″ &amp; SkyBoT 30″]</span>
            {anyCrossMatchNotRun ? (
              <button
                type="button"
                disabled={runningCrossMatch}
                onClick={() => void handleRunCrossMatchNow()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 7px',
                  borderRadius: 5,
                  fontSize: 9,
                  fontWeight: 800,
                  background: 'rgba(52, 211, 153, 0.2)',
                  color: '#6ee7b7',
                  border: '1px solid rgba(52, 211, 153, 0.45)',
                }}
              >
                {runningCrossMatch ? <Loader2 size={10} /> : <RefreshCw size={10} />}
                <span>{runningCrossMatch ? 'Querying...' : 'Run Now'}</span>
              </button>
            ) : (
              <span style={{ fontSize: 9, fontFamily: 'monospace', padding: '1px 5px', borderRadius: 4, background: '#0f172a', color: '#6ee7b7' }}>NO LLM</span>
            )}
          </div>

          <div style={{ color: '#cbd5e1', marginTop: 3 }}>
            <div>
              <strong>SIMBAD (3″):</strong>{' '}
              <span style={{ color: simBadge.color, fontFamily: 'monospace' }}>{simBadge.text}</span> — {simbad.rawSummary}
            </div>
            <div>
              <strong>Gaia DR3 (3″):</strong>{' '}
              <span style={{ color: gaiaBadge.color, fontFamily: 'monospace' }}>{gaiaBadge.text}</span> — {gaia.rawSummary}
            </div>
            <div>
              <strong>SkyBoT SSO (30″):</strong>{' '}
              <span style={{ color: skybotBadge.color, fontFamily: 'monospace' }}>{skybotBadge.text}</span> — {skybot.rawSummary}
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 4, fontSize: 10 }}>
            <a href={simbad.browserUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#34d399', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
              <span>Open SIMBAD Cone Search</span> <ExternalLink size={10} />
            </a>
            <a href={gaia.queryUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#34d399', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
              <span>Gaia DR3 TAP Query</span> <ExternalLink size={10} />
            </a>
            <a href={skybot.queryUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#34d399', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
              <span>SkyBoT Query</span> <ExternalLink size={10} />
            </a>
          </div>

          {allAttempts.length > 0 && (
            <div style={{ marginTop: 4 }}>
              <button
                type="button"
                onClick={() => setShowAttemptLogs((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  background: 'transparent',
                  color: '#94a3b8',
                  fontSize: 10,
                  padding: 0,
                  fontWeight: 700,
                }}
              >
                {showAttemptLogs ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                <span>{showAttemptLogs ? 'Hide server query attempt logs' : `Show query attempt logs (${allAttempts.length})`}</span>
              </button>
              {showAttemptLogs && (
                <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9, fontFamily: 'monospace', color: '#94a3b8', background: '#020617', padding: 6, borderRadius: 6 }}>
                  {allAttempts.map((a, idx) => (
                    <div key={idx} style={{ wordBreak: 'break-all' }}>
                      [{a.httpStatus ?? 'ERR'}] {a.detail} — {a.url}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div style={{ borderLeft: '2px solid #fbbf24', paddingLeft: 8, fontSize: 11, lineHeight: 1.45 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontWeight: 800, color: '#fbbf24', fontFamily: 'monospace' }}>
              [3. Orbit Linker · {visibility.plus12h.methodLabel}]
            </span>
            <span style={{ fontSize: 9, fontFamily: 'monospace', padding: '1px 5px', borderRadius: 4, background: '#0f172a', color: '#fde68a' }}>NO LLM</span>
          </div>
          <div style={{ color: '#cbd5e1', marginTop: 2 }}>{visibility.plus12h.formulaExplanation}</div>
          <button
            type="button"
            onClick={() => setShowCalcDetails((v) => !v)}
            style={{
              marginTop: 4,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              background: 'transparent',
              color: '#fbbf24',
              fontSize: 10,
              padding: 0,
              fontWeight: 700,
            }}
          >
            {showCalcDetails ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            <span>{showCalcDetails ? 'Hide calculation steps' : 'Show how each number was computed'}</span>
          </button>
          {showCalcDetails && (
            <ul style={{ margin: '5px 0 0', paddingLeft: 16, fontSize: 10, color: '#94a3b8', display: 'flex', flexDirection: 'column', gap: 3 }}>
              {visibility.calculationNotes.map((note, idx) => (
                <li key={idx}>{note}</li>
              ))}
            </ul>
          )}
        </div>

        <div style={{ borderLeft: '2px solid #f472b6', paddingLeft: 8, fontSize: 11, lineHeight: 1.45 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontWeight: 800, color: '#f472b6', fontFamily: 'monospace' }}>[4. Skeptic · Deterministic Rules + LLM Explainer]</span>
            <span style={{ fontSize: 9, fontFamily: 'monospace', padding: '1px 5px', borderRadius: 4, background: '#0f172a', color: '#f9a8d4' }}>
              {explainData?.llmStatus === 'completed' ? 'LLM EXPLAINER' : 'RULES ONLY'}
            </span>
          </div>

          <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {candidate.skeptic.rules.map((r) => {
              const badgeColor =
                r.status === 'PASS' ? '#34d399' : r.status === 'FLAG' ? '#f43f5e' : r.status === 'NOT_RUN' ? '#fbbf24' : '#94a3b8'
              return (
                <div key={r.id} style={{ background: 'rgba(15, 23, 42, 0.75)', borderRadius: 6, padding: '4px 7px', fontSize: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontWeight: 700, color: '#e2e8f0', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {r.status === 'PASS' ? <ShieldCheck size={11} color="#34d399" /> : <ShieldAlert size={11} color={badgeColor} />}
                      {r.label}
                    </span>
                    <span style={{ fontFamily: 'monospace', fontWeight: 800, color: badgeColor }}>{r.status}</span>
                  </div>
                  <div style={{ color: '#94a3b8', marginTop: 1 }}>
                    Observed: <strong style={{ color: '#e2e8f0' }}>{r.value}</strong> (rule: {r.threshold}) ·{' '}
                    <a href={r.evidenceUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#f472b6' }}>
                      verify
                    </a>
                  </div>
                </div>
              )
            })}
          </div>

          <div style={{ marginTop: 5, fontSize: 10, color: '#94a3b8', fontFamily: 'monospace' }}>
            Heuristic Priority Formula: {candidate.skeptic.heuristicFormula}
          </div>

          <div style={{ marginTop: 5, color: '#e2e8f0', background: 'rgba(244, 114, 182, 0.08)', borderRadius: 6, padding: '6px 8px', fontSize: 11 }}>
            {explainLoading ? (
              <span style={{ color: '#f9a8d4', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Loader2 size={11} /> Generating Skeptic explanation from collected evidence...
              </span>
            ) : (
              explainData?.skepticExplanation
            )}
          </div>
        </div>

        <div style={{ borderLeft: '2px solid #c084fc', paddingLeft: 8, fontSize: 11, lineHeight: 1.45 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span style={{ fontWeight: 800, color: '#c084fc', fontFamily: 'monospace' }}>[5. Reporter · Dossier]</span>
            <button
              type="button"
              disabled={explainLoading}
              onClick={() => void runExplain(candidate, visibility)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 7px',
                borderRadius: 5,
                fontSize: 9,
                fontWeight: 800,
                background: 'rgba(192, 132, 252, 0.16)',
                color: '#e9d5ff',
                border: '1px solid rgba(192, 132, 252, 0.35)',
              }}
            >
              <Sparkles size={10} />
              <span>{explainLoading ? 'Writing...' : 'Regenerate'}</span>
            </button>
          </div>
          <div style={{ marginTop: 4, color: '#e2e8f0', background: 'rgba(192, 132, 252, 0.08)', borderRadius: 6, padding: '6px 8px' }}>
            {explainLoading ? 'Drafting evidence-only dossier...' : explainData?.reporterDossier}
          </div>
          {explainData && (
            <div style={{ marginTop: 4, fontSize: 10, fontFamily: 'monospace', color: '#94a3b8' }}>
              {explainData.llmStatus === 'completed'
                ? `LLM: ${explainData.provider} (${explainData.model}) · ${explainData.usage.promptTokens} in + ${explainData.usage.completionTokens} out = ${explainData.usage.totalTokens} tokens · $${explainData.usage.measuredCostUsd.toFixed(6)} (${explainData.usage.pricingBasis})`
                : `Status: ${explainData.llmStatus} — ${explainData.usage.pricingBasis}`}
            </div>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <button
          type="button"
          onClick={() => void copyMpcLine()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '7px 10px',
            borderRadius: 8,
            fontSize: 11,
            fontWeight: 700,
            background: copiedMpc ? 'rgba(16, 185, 129, 0.2)' : 'rgba(251, 191, 36, 0.14)',
            color: copiedMpc ? '#34d399' : '#fde68a',
            border: copiedMpc ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(251, 191, 36, 0.35)',
          }}
        >
          {copiedMpc ? <Check size={12} /> : <Copy size={12} />}
          <span>{copiedMpc ? 'Copied Draft MPC-80' : 'Copy Draft MPC-80'}</span>
        </button>

        <button
          type="button"
          onClick={downloadMpc80}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '7px 10px',
            borderRadius: 8,
            fontSize: 11,
            fontWeight: 700,
            background: '#1e293b',
            color: '#e2e8f0',
            border: '1px solid #334155',
          }}
        >
          <FileCode2 size={12} />
          <span>Draft .TXT</span>
        </button>

        <button
          type="button"
          onClick={() => onExportJson(candidate, visibility, explainData)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '7px 10px',
            borderRadius: 8,
            fontSize: 11,
            fontWeight: 700,
            background: '#1e293b',
            color: '#e2e8f0',
            border: '1px solid #334155',
          }}
        >
          <Download size={12} />
          <span>Evidence JSON</span>
        </button>
      </div>
    </div>
  )
}
