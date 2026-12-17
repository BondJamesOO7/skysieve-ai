import { Fragment, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Download, Eye, ExternalLink, FlaskConical, Loader2, Play, RefreshCw, Square } from 'lucide-react'
import { evaluateSkepticRules } from '../../api/_lib/skeptic'
import type { BacktestClass, BacktestEvaluatedObject, BacktestVariantEval, BenchmarkSeedItem, CatalogQueryResult, ExplainResponse, GaiaMatch, SimbadMatch, SkybotMatch, VisionTriageResponse } from '../../api/_lib/types'
import type { ObserverLocation } from '../lib/astronomy'
import { useI18n } from './i18n'

interface StaticSnapshotJson { version: string; rulesVersion: string; generatedAtUtc: string | null; seedList: BenchmarkSeedItem[]; evaluatedObjects: BacktestEvaluatedObject[]; visionResults: Record<string, VisionTriageResponse> }
interface BtsLog { url: string; httpStatus: number | null; bytesRead: number; linesRead: number; snPicked: number; samplePreview?: string; error: string | null }
interface ClassStats { n: number; triagedPositive: number; rejected: number; fpCount: number; fpRatePct: number | null; fpCI95: [number, number] | null; simbadTypeMatch: number; gaiaOk: number; skybotOk: number; mpcSsoHits: number }
interface VariantMetrics {
  n: number; tp: number; fp: number; fn: number; tn: number; snMissing: boolean
  prevalencePct: number | null; acceptAllPrecisionPct: number | null
  precisionPct: number | null; precisionCI95: [number, number] | null
  recallPct: number | null; recallCI95: [number, number] | null
  byClass: Record<Exclude<BacktestClass, 'BOGUS_ARTIFACT'>, ClassStats>
}

function wilsonCI95(k: number, n: number): [number, number] | null {
  if (n <= 0) return null
  const z = 1.959964; const p = k / n; const z2 = z * z; const d = 1 + z2 / n
  const c = (p + z2 / (2 * n)) / d; const m = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d
  return [Number((Math.max(0, c - m) * 100).toFixed(1)), Number((Math.min(1, c + m) * 100).toFixed(1))]
}

function computeAstrophysicalMetrics(items: BacktestEvaluatedObject[], pick: (o: BacktestEvaluatedObject) => BacktestVariantEval): VariantMetrics {
  const astroItems = items.filter((r) => r.seed.expectedClass !== 'BOGUS_ARTIFACT')
  const classes: Array<Exclude<BacktestClass, 'BOGUS_ARTIFACT'>> = ['SN', 'AGN', 'CV_STAR', 'ASTEROID']
  const byClass = Object.fromEntries(classes.map((c) => [c, { n: 0, triagedPositive: 0, rejected: 0, fpCount: 0, fpRatePct: null, fpCI95: null, simbadTypeMatch: 0, gaiaOk: 0, skybotOk: 0, mpcSsoHits: 0 }])) as VariantMetrics['byClass']
  let tp = 0; let fp = 0; let fn = 0; let tn = 0

  for (const row of astroItems) {
    const v = pick(row); const cls = row.seed.expectedClass as Exclude<BacktestClass, 'BOGUS_ARTIFACT'>; const b = byClass[cls]
    b.n += 1; if (v.triagedAsTransientCandidate) { b.triagedPositive += 1; if (cls !== 'SN') b.fpCount += 1 } else b.rejected += 1
    if (v.simbadTypeMatch === 'type_match') b.simbadTypeMatch += 1
    if (v.candidate.crossMatch.gaia.status === 'match' || v.candidate.crossMatch.gaia.status === 'no_match') b.gaiaOk += 1
    if (v.candidate.crossMatch.skybot.status === 'match' || v.candidate.crossMatch.skybot.status === 'no_match') b.skybotOk += 1
    const ssDist = v.candidate.ztfMetrics?.ssDistArcsec; if (ssDist != null && ssDist >= 0 && ssDist <= 30) b.mpcSsoHits += 1
    if (cls === 'SN' && v.triagedAsTransientCandidate) tp += 1; else if (cls !== 'SN' && v.triagedAsTransientCandidate) fp += 1; else if (cls === 'SN' && !v.triagedAsTransientCandidate) fn += 1; else tn += 1
  }
  for (const c of classes) { const b = byClass[c]; if (b.n > 0 && c !== 'SN') { b.fpRatePct = Number(((b.fpCount / b.n) * 100).toFixed(1)); b.fpCI95 = wilsonCI95(b.fpCount, b.n) } }
  const n = astroItems.length; const pos = tp + fn; const snMissing = byClass.SN.n === 0
  const prev = n > 0 && !snMissing ? Number(((pos / n) * 100).toFixed(1)) : null
  return { n, tp, fp, fn, tn, snMissing, prevalencePct: prev, acceptAllPrecisionPct: prev, precisionPct: !snMissing && tp + fp > 0 ? Number(((tp / (tp + fp)) * 100).toFixed(1)) : null, precisionCI95: !snMissing ? wilsonCI95(tp, tp + fp) : null, recallPct: !snMissing && pos > 0 ? Number(((tp / pos) * 100).toFixed(1)) : null, recallCI95: !snMissing ? wilsonCI95(tp, pos) : null, byClass }
}

const haversineArcsec = (ra1: number, dec1: number, ra2: number, dec2: number) => {
  const r = Math.PI / 180; const a = Math.sin(((dec2 - dec1) * r) / 2) ** 2 + Math.cos(dec1 * r) * Math.cos(dec2 * r) * Math.sin(((ra2 - ra1) * r) / 2) ** 2
  return Number((((2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))) * 180) / Math.PI * 3600).toFixed(3))
}

async function fetchBrowserGaiaDirect(ra: number, dec: number, prev: CatalogQueryResult<GaiaMatch>): Promise<CatalogQueryResult<GaiaMatch> | null> {
  const raStr = ra.toFixed(6); const decStr = dec.toFixed(6); const radStr = (3 / 3600).toFixed(9)
  const endpoints = [
    { name: 'Browser -> ESA Gaia', url: `https://gea.esac.esa.int/tap-server/tap/sync?REQUEST=doQuery&LANG=ADQL&FORMAT=json&QUERY=${encodeURIComponent(`SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag FROM gaiadr3.gaia_source WHERE 1 = CONTAINS(POINT(ra, dec), CIRCLE(${raStr}, ${decStr}, ${radStr}))`)}` },
    { name: 'Browser -> NOIRLab', url: `https://datalab.noirlab.edu/tap/sync?REQUEST=doQuery&LANG=ADQL&FORMAT=json&QUERY=${encodeURIComponent(`SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag FROM gaia_dr3.gaia_source WHERE 1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${raStr}, ${decStr}, ${radStr}))`)}` },
  ]
  for (const ep of endpoints) {
    try {
      const c = new AbortController(); const t = window.setTimeout(() => c.abort(), 16000)
      const res = await fetch(ep.url, { signal: c.signal }); window.clearTimeout(t)
      if (!res.ok) continue
      const json = (await res.json()) as { metadata?: Array<{ name?: string }>; data?: Array<Array<unknown>> }
      const cols = (json.metadata ?? []).map((m) => String(m?.name ?? ''))
      const matches: GaiaMatch[] = (json.data ?? []).map((row) => {
        const rec: Record<string, unknown> = {}; cols.forEach((col, i) => { rec[col] = row[i] })
        const mRa = Number(rec.ra); const mDec = Number(rec.dec); const gMag = rec.phot_g_mean_mag != null ? Number(rec.phot_g_mean_mag) : null
        return { sourceId: String(rec.source_id ?? ''), ra: Number.isFinite(mRa) ? mRa : ra, dec: Number.isFinite(mDec) ? mDec : dec, photGMeanMag: gMag !== null && Number.isFinite(gMag) ? Number(gMag.toFixed(3)) : null, parallax: null, pmra: null, pmdec: null, sepArcsec: Number.isFinite(mRa) && Number.isFinite(mDec) ? haversineArcsec(ra, dec, mRa, mDec) : 0 }
      }).sort((a, b) => a.sepArcsec - b.sepArcsec)
      return { ...prev, status: matches.length > 0 ? 'match' : 'no_match', reason: undefined, queryUrl: ep.url, browserUrl: ep.url, queriedAtUtc: new Date().toISOString(), matchCount: matches.length, matches, rawSummary: matches.length > 0 ? matches.map((m) => `Gaia DR3 ${m.sourceId} (${m.sepArcsec}")`).join('; ') : `0 rows (${ep.name})`, attempts: [...prev.attempts, { url: ep.url, httpStatus: res.status, detail: `${ep.name} 200 OK` }] }
    } catch { /* next */ }
  }
  return null
}

async function resolveDedicatedGaia(ra: number, dec: number, simbadMatches: SimbadMatch[], prevGaia: CatalogQueryResult<GaiaMatch>) {
  try {
    const c = new AbortController(); const t = window.setTimeout(() => c.abort(), 16000)
    const res = await fetch('/api/gaia', { method: 'POST', signal: c.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ra, dec, simbadMatches }) })
    window.clearTimeout(t)
    if (res.ok) {
      const json = (await res.json()) as { ok: boolean; gaia?: CatalogQueryResult<GaiaMatch> }
      if (json.ok && json.gaia && json.gaia.status !== 'not_run') return json.gaia
      if (json.ok && json.gaia) return (await fetchBrowserGaiaDirect(ra, dec, json.gaia)) ?? json.gaia
    }
  } catch { /* fallback */ }
  return (await fetchBrowserGaiaDirect(ra, dec, prevGaia)) ?? prevGaia
}

async function resolveDedicatedSkybot(ra: number, dec: number, epochIso: string, prev: CatalogQueryResult<SkybotMatch>) {
  try {
    const c = new AbortController(); const t = window.setTimeout(() => c.abort(), 12000)
    const res = await fetch('/api/skybot', { method: 'POST', signal: c.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ra, dec, epochIso }) })
    window.clearTimeout(t)
    if (res.ok) {
      const j = (await res.json()) as { ok: boolean; skybot?: CatalogQueryResult<SkybotMatch> }
      if (j.ok && j.skybot) return j.skybot
    }
  } catch { /* keep prev */ }
  return prev
}

function reapplyCatalogsToVariant(v: BacktestVariantEval, seed: BenchmarkSeedItem, gaia: CatalogQueryResult<GaiaMatch>, skybot: CatalogQueryResult<SkybotMatch>): BacktestVariantEval {
  const cm = { ...v.candidate.crossMatch, gaia, skybot }
  const sk = evaluateSkepticRules({
    id: seed.oid, iauId: seed.iauId, archive: 'ZTF / ALeRCE', detections: v.candidate.detections,
    apparentMagnitude: v.candidate.apparentMagnitude, apparentMagnitudeBand: v.candidate.apparentMagnitudeBand,
    isFirstAlertVariant: v.variant === 'first_alert', alertMjd: v.t0Mjd, scoutMetrics: null, ztfMetrics: v.candidate.ztfMetrics, crossMatch: cm, evidence: v.candidate.evidence,
  })
  const ok = sk.rules.find((r) => r.id === 'real_bogus_score')?.status === 'PASS' && sk.rules.find((r) => r.id === 'catalog_coincidence')?.status !== 'FLAG' && sk.rules.find((r) => r.id === 'solar_system_match')?.status !== 'FLAG' && sk.rules.find((r) => r.id === 'magnitude_plausibility')?.status === 'PASS'
  return { ...v, rbFieldUsed: sk.rbFieldUsed, rbThresholdUsed: sk.rbThresholdUsed, drbSelectionReason: sk.drbSelectionReason, triagedAsTransientCandidate: ok, candidate: { ...v.candidate, crossMatch: cm, skeptic: sk } }
}

const TITLES: Record<Exclude<BacktestClass, 'BOGUS_ARTIFACT'>, string> = { SN: 'SN (BTS/TNS Spectroscopic)', AGN: 'AGN (ALeRCE Label)', CV_STAR: 'CV/Nova (ALeRCE Label)', ASTEROID: 'Asteroid (ALeRCE Label)' }
const btn = (bg: string, color: string, border = '1px solid #334155') => ({ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '7px 11px', borderRadius: 9, fontSize: 11, fontWeight: 700, background: bg, color, border })

export function ArchivalBacktestPanel({ observer: _o, onUsageLogged: _u }: { observer: ObserverLocation; onUsageLogged: (r: ExplainResponse) => void }) {
  const { t: tr } = useI18n()
  const [cohortMode, setCohortMode] = useState<'dev' | 'holdout'>('dev')
  const [seedList, setSeedList] = useState<BenchmarkSeedItem[]>([])
  const [datasetVersion, setDatasetVersion] = useState('dev-v1.2.0-25')
  const [rulesVersion, setRulesVersion] = useState('rules-v2.0.0-frozen')
  const [snapshotStatus, setSnapshotStatus] = useState('Loading...')
  const [btsLog, setBtsLog] = useState<BtsLog | null>(null)
  const [seeding, setSeeding] = useState(false); const [running, setRunning] = useState(false)
  // A ref (not state): the async loop in runLiveBacktest must see the Stop click immediately.
  const abortRef = useRef(false)
  const [progress, setProgress] = useState({ done: 0, total: 0, failed: 0, stage: '' })
  const [skippedLog, setSkippedLog] = useState<Array<{ oid: string; reason: string }>>([])
  const [evaluated, setEvaluated] = useState<BacktestEvaluatedObject[]>([])
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string | null>(null)
  const [variantTab, setVariantTab] = useState<'first_alert' | 'first_3_days'>('first_alert')
  const [visionRunning, setVisionRunning] = useState(false); const [visionResults, setVisionResults] = useState<Record<string, VisionTriageResponse>>({})
  const [visionStats, setVisionStats] = useState<{ available: number; unavailable: number } | null>(null); const [visionNotice, setVisionNotice] = useState<string | null>(null)

  const buildHoldoutCohort = async () => {
    setSeeding(true); setError(null)
    try {
      const res = await fetch('/api/backtest?action=seed&cohort=holdout&per_class=50')
      const j = (await res.json()) as { ok: boolean; rulesVersion?: string; counts?: Record<string, number>; missingClasses?: string[]; btsLog?: BtsLog; items?: BenchmarkSeedItem[] }
      if (j.btsLog) setBtsLog(j.btsLog)
      if (!j.ok || (j.missingClasses && j.missingClasses.length > 0)) {
        setError(tr('Class missing ({classes}) — metrics not computable. BTS log: HTTP {status}, {bytes} bytes, {err}.', { classes: (j.missingClasses ?? ['SN']).join(', '), status: j.btsLog?.httpStatus ?? 'err', bytes: j.btsLog?.bytesRead ?? 0, err: j.btsLog?.error ?? '0 SN rows' }))
      }
      if (j.items && j.items.length > 0) {
        setCohortMode('holdout'); setSeedList(j.items); setDatasetVersion(`holdout-v2.0.0-${j.items.length}`); setRulesVersion(j.rulesVersion || 'rules-v2.0.0-frozen')
        setEvaluated([]); setSkippedLog([]); setVisionResults({}); setSnapshotStatus(`Holdout built (${j.items.length} objects, 0 dev overlap)`)
      }
    } catch (e) { setError(e instanceof Error ? e.message : tr('Seed failed')) } finally { setSeeding(false) }
  }

  const loadStaticCohort = async (mode: 'dev' | 'holdout') => {
    setCohortMode(mode); setError(null); setSkippedLog([])
    const url = mode === 'dev' ? '/data/benchmark-dev.json' : '/data/benchmark-holdout.json'
    try {
      const res = await fetch(url); if (!res.ok) throw new Error(`HTTP ${res.status} on ${url}`)
      const j = (await res.json()) as StaticSnapshotJson
      if (mode === 'holdout' && !j.seedList?.length && !j.evaluatedObjects?.length) { await buildHoldoutCohort(); return }
      setSeedList(j.seedList ?? []); setDatasetVersion(j.version); setRulesVersion(j.rulesVersion || 'rules-v2.0.0-frozen')
      setEvaluated(j.evaluatedObjects ?? []); setVisionResults(j.visionResults ?? {})
      setSnapshotStatus(j.evaluatedObjects?.length > 0 ? `Static JSON loaded (${j.evaluatedObjects.length} objects)` : `Manifest loaded (${j.seedList?.length ?? 0} IDs ready)`)
    } catch (e) { setError(e instanceof Error ? e.message : tr('Load failed')) }
  }

  useEffect(() => { void loadStaticCohort('dev') }, [])

  const runLiveBacktest = async () => {
    if (seedList.length === 0) { setError(tr('Seed list empty.')); return }
    setRunning(true); abortRef.current = false; setError(null); setEvaluated([]); setSkippedLog([]); setVisionResults({}); setVisionStats(null)
    let done = 0; let failed = 0; const collected: BacktestEvaluatedObject[] = []
    setProgress({ done: 0, total: seedList.length, failed: 0, stage: 'Starting...' })

    for (const item of seedList) {
      if (abortRef.current) break
      let evalObj: BacktestEvaluatedObject | null = null; let reason = 'Timeout / HTTP 504'
      setProgress({ done, total: seedList.length, failed, stage: `${item.oid}: ALeRCE+SIMBAD+SkyBoT` })
      for (let a = 0; a < 2 && !evalObj; a++) {
        try {
          const res = await fetch('/api/backtest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [item] }) })
          if (res.ok) {
            const j = (await res.json()) as { ok: boolean; evaluated?: BacktestEvaluatedObject[]; skipped?: Array<{ oid: string; reason: string }> }
            if (j.ok && j.evaluated?.length) evalObj = j.evaluated[0]
            else if (j.skipped?.length) { reason = j.skipped[0].reason; if (!reason.includes('timeout')) break }
          } else reason = `HTTP ${res.status}`
        } catch (e) { reason = e instanceof Error ? e.message : 'Network err' }
        if (!evalObj && a === 0) await new Promise((r) => window.setTimeout(r, 350))
      }
      if (evalObj) {
        let g = evalObj.firstAlert.candidate.crossMatch.gaia
        let sb = evalObj.firstAlert.candidate.crossMatch.skybot
        if (g.status === 'not_run') {
          setProgress({ done, total: seedList.length, failed, stage: `${item.oid}: Gaia DR3` })
          g = await resolveDedicatedGaia(evalObj.firstAlert.candidate.ra, evalObj.firstAlert.candidate.dec, evalObj.firstAlert.candidate.crossMatch.simbad.matches, g)
        }
        if (sb.status === 'not_run') {
          setProgress({ done, total: seedList.length, failed, stage: `${item.oid}: SkyBoT queue retry` })
          sb = await resolveDedicatedSkybot(evalObj.firstAlert.candidate.ra, evalObj.firstAlert.candidate.dec, evalObj.firstAlertIso || new Date().toISOString(), sb)
        }
        evalObj = { ...evalObj, firstAlert: reapplyCatalogsToVariant(evalObj.firstAlert, evalObj.seed, g, sb), first3Days: reapplyCatalogsToVariant(evalObj.first3Days, evalObj.seed, g, sb) }
        collected.push(evalObj); setEvaluated([...collected])
      } else { failed += 1; setSkippedLog((p) => [...p, { oid: item.oid, reason }]) }
      done += 1; setProgress({ done, total: seedList.length, failed, stage: '' })
      await new Promise((r) => window.setTimeout(r, 120))
    }
    setSnapshotStatus(`Live run complete (${collected.length}/${seedList.length})`); setRunning(false)
  }

  const runVisionExperiment = async () => {
    if (evaluated.length === 0) return
    setVisionRunning(true); setVisionNotice(tr('Checking cutout availability on avro.alerce.online...'))
    const withCandid = evaluated.filter((e) => Boolean(e.firstAlertCandid))
    const avail: BacktestEvaluatedObject[] = []; let unavail = 0; let netErrors = 0; const nextVis: Record<string, VisionTriageResponse> = {}

    for (const item of withCandid) {
      try {
        const res = await fetch('/api/vision-triage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ oid: item.seed.oid, candid: item.firstAlertCandid, checkOnly: true }) })
        const j = (await res.json()) as VisionTriageResponse
        if (j.status === 'stamp_available') avail.push(item)
        else { unavail += 1; nextVis[item.seed.oid] = j }
      } catch { unavail += 1; netErrors += 1 }
    }
    setVisionStats({ available: avail.length, unavailable: unavail }); setVisionResults({ ...nextVis })
    if (avail.length === 0) { setVisionNotice(`0/${withCandid.length} had PNG cutouts.${netErrors > 0 ? ` (${netErrors} request(s) failed)` : ''}`); setVisionRunning(false); return }
    setVisionNotice(`Running pinned Vision model on ${avail.length} available cutouts (${unavail} unavailable)...`)

    let rateLimited = false
    for (const item of avail) {
      try {
        const res = await fetch('/api/vision-triage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ oid: item.seed.oid, candid: item.firstAlertCandid }) })
        const j = (await res.json()) as VisionTriageResponse
        nextVis[item.seed.oid] = j; setVisionResults({ ...nextVis })
        if (res.status === 429 || j.status === 'rate_limited') { setVisionNotice(`Stopped at rate limit: ${j.reason}`); rateLimited = true; break }
      } catch { netErrors += 1 }
      await new Promise((r) => window.setTimeout(r, 2200))
    }
    if (netErrors > 0) setVisionNotice((prev) => `${rateLimited ? (prev ?? '') : ''}${rateLimited ? ' · ' : ''}${netErrors} request(s) failed (network/JSON)`)
    setVisionRunning(false)
  }

  const downloadStaticSnapshotJson = () => {
    const snap = { version: datasetVersion, rulesVersion, cohortType: cohortMode, generatedAtUtc: new Date().toISOString(), seedList, skippedObjects: skippedLog, metricsFirstAlert_t0: computeAstrophysicalMetrics(evaluated, (o) => o.firstAlert), metricsFirst3Days_t0Plus72h: computeAstrophysicalMetrics(evaluated, (o) => o.first3Days), evaluatedObjects: evaluated, visionResults }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' }))
    a.download = cohortMode === 'holdout' ? 'benchmark-holdout.json' : 'benchmark-dev.json'; a.click()
  }

  const seedCounts = seedList.reduce<Record<string, number>>((acc, s) => { acc[s.expectedClass] = (acc[s.expectedClass] || 0) + 1; return acc }, {})
  const mT0 = computeAstrophysicalMetrics(evaluated, (o) => o.firstAlert); const m72 = computeAstrophysicalMetrics(evaluated, (o) => o.first3Days)
  const activeM = variantTab === 'first_alert' ? mT0 : m72
  const bogusRows = evaluated.filter((r) => r.seed.expectedClass === 'BOGUS_ARTIFACT')
  const bogusDrbHigh = bogusRows.filter((r) => { const v = r.firstAlert.rbFieldUsed === 'DRB' ? r.firstAlert.candidate.ztfMetrics?.medianDrb : r.firstAlert.candidate.ztfMetrics?.medianRb; return v != null && v >= (r.firstAlert.rbThresholdUsed ?? 0.5) }).length
  const bogusVisDone = bogusRows.filter((r) => visionResults[r.seed.oid]?.status === 'completed'); const bogusVisArt = bogusVisDone.filter((r) => visionResults[r.seed.oid]?.prediction === 'artifact').length

  const visEntries = Object.values(visionResults); const visDone = visEntries.filter((v) => v.status === 'completed'); const visUnavail = visEntries.filter((v) => v.status === 'stamp_unavailable').length
  let vTp = 0; let vFp = 0; let vFn = 0; let vTn = 0
  for (const v of visDone) {
    const it = evaluated.find((e) => e.seed.oid === v.oid); if (!it) continue
    const isBog = it.seed.expectedClass === 'BOGUS_ARTIFACT'; const predArt = v.prediction === 'artifact'
    if (isBog && predArt) vTp += 1; else if (!isBog && predArt) vFp += 1; else if (isBog && !predArt) vFn += 1; else vTn += 1
  }
  const vPrompt = visDone.reduce((s, v) => s + v.usage.promptTokens, 0); const vComp = visDone.reduce((s, v) => s + v.usage.completionTokens, 0)
  const vThink = visDone.reduce((s, v) => s + (v.usage.thinkingTokens ?? 0), 0); const vTot = visDone.reduce((s, v) => s + v.usage.totalTokens, 0)
  const vCost = visDone.reduce((s, v) => s + v.usage.estimatedPaidCostUsd, 0); const vModel = visDone[0]?.model ?? visEntries[0]?.model ?? 'gemini-3-flash-preview'
  const vAcc = visDone.length > 0 ? Number((((vTp + vTn) / visDone.length) * 100).toFixed(1)) : null

  return (
    <section style={{ borderRadius: 18, border: '1px solid rgba(192,132,252,0.3)', background: 'rgba(15,23,42,0.72)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#d8b4fe' }}>
            <FlaskConical size={15} /><span>{tr('Archival Benchmark · Frozen Rules & Holdout Split')}</span>
            <span style={{ fontSize: 10, padding: '2px 7px', borderRadius: 999, background: '#1e293b', color: '#7dd3fc', fontFamily: 'monospace' }}>{datasetVersion} · {rulesVersion}</span>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 11, color: '#94a3b8', lineHeight: 1.5 }}>
            <strong>{tr(snapshotStatus)}.</strong> Frozen rules (<code style={{ color: '#7dd3fc' }}>{rulesVersion}</code>): Variant A (<code style={{ color: '#7dd3fc' }}>t0</code>) marks detection_count N/A; RB/DRB chosen by availability/epoch (<code style={{ color: '#7dd3fc' }}>MJD &lt; 58610</code> sentinel 0 → RB &ge; 0.30, else DRB &ge; 0.50); SIMBAD rejects persistent types only; <strong>Bogus excluded from Precision/Recall</strong>.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button type="button" disabled={running || seeding} onClick={() => void loadStaticCohort('dev')} style={btn(cohortMode === 'dev' ? '#38bdf8' : '#1e293b', cohortMode === 'dev' ? '#020617' : '#cbd5e1')}>{tr('Development Set ({n})', { n: 25 })}</button>
          <button type="button" disabled={running || seeding} onClick={() => void loadStaticCohort('holdout')} style={btn(cohortMode === 'holdout' ? '#38bdf8' : '#1e293b', cohortMode === 'holdout' ? '#020617' : '#cbd5e1')}>{tr('Load Static Holdout (/public)')}</button>
          <button type="button" disabled={seeding || running} onClick={() => void buildHoldoutCohort()} style={btn('rgba(251,191,36,0.16)', '#fde68a', '1px solid rgba(251,191,36,0.35)')}>{seeding ? tr('Building...') : tr('Build NEW Holdout (50/Class, 0 Dev Overlap)')}</button>
          {!running ? (
            <button type="button" onClick={() => void runLiveBacktest()} style={btn('rgba(192,132,252,0.2)', '#e9d5ff', '1px solid rgba(192,132,252,0.45)')}>{evaluated.length > 0 ? <RefreshCw size={13} /> : <Play size={13} />}<span>{evaluated.length > 0 ? tr('Re-run Live ({n})', { n: seedList.length }) : tr('Run Live ({n})', { n: seedList.length })}</span></button>
          ) : (
            <button type="button" onClick={() => { abortRef.current = true }} style={btn('rgba(244,63,94,0.2)', '#fecdd3', '1px solid rgba(244,63,94,0.45)')}><Square size={12} /><span>{tr('Stop')} ({progress.done}/{progress.total})</span></button>
          )}
          {evaluated.length > 0 && (
            <>
              <button type="button" disabled={visionRunning} onClick={() => void runVisionExperiment()} style={btn('rgba(52,211,153,0.18)', '#6ee7b7', '1px solid rgba(52,211,153,0.4)')}>{visionRunning ? <Loader2 size={13} className="ss-spin" /> : <Eye size={13} />}<span>{visionRunning ? tr('Running Vision...') : tr('Vision Stamp Experiment')}</span></button>
              <button type="button" onClick={downloadStaticSnapshotJson} style={btn('#1e293b', '#7dd3fc')}><Download size={13} /><span>{tr('Save /public JSON')}</span></button>
            </>
          )}
        </div>
      </div>

      {btsLog && (
        <div style={{ fontSize: 10, fontFamily: 'monospace', color: '#94a3b8', background: '#040711', border: '1px solid #1e293b', borderRadius: 8, padding: '6px 9px' }}>
          BTS CSV Log: HTTP {btsLog.httpStatus ?? 'ERR'} · {btsLog.bytesRead.toLocaleString()} bytes · {btsLog.linesRead} lines · {btsLog.snPicked} SNe picked{btsLog.error ? ` · error: ${btsLog.error}` : ''}
        </div>
      )}

      {!running && evaluated.length === 0 && seedList.length > 0 && (
        <div style={{ borderRadius: 12, background: 'rgba(56,189,248,0.08)', border: '1px solid rgba(56,189,248,0.3)', padding: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 11 }}>
          <div>
            <div style={{ fontWeight: 800, color: '#7dd3fc' }}>{tr('Cohort Ready ({mode} · {n} objects queued)', { mode: cohortMode.toUpperCase(), n: seedList.length })}</div>
            <div style={{ color: '#cbd5e1', marginTop: 2, fontFamily: 'monospace', fontSize: 10 }}>SN: {seedCounts.SN ?? 0} · AGN: {seedCounts.AGN ?? 0} · CV/Nova: {seedCounts.CV_STAR ?? 0} · Bogus: {seedCounts.BOGUS_ARTIFACT ?? 0} · Asteroid: {seedCounts.ASTEROID ?? 0}</div>
          </div>
          <button type="button" onClick={() => void runLiveBacktest()} style={btn('#38bdf8', '#020617', 'none')}><Play size={13} /><span>{tr('Run Live Evaluation Now ({n})', { n: seedList.length })}</span></button>
        </div>
      )}

      {(running || progress.failed > 0) && (
        <div style={{ fontSize: 11, fontFamily: 'monospace', color: progress.failed > 0 ? '#fbbf24' : '#7dd3fc' }}>
          <div>{running ? `Running ${progress.done}/${progress.total} · ${progress.stage}` : `Evaluated ${evaluated.length}/${progress.total}`}{progress.failed > 0 ? ` · ${progress.failed} skipped` : ''}</div>
          {skippedLog.length > 0 && <div style={{ fontSize: 10, color: '#fda4af', marginTop: 3 }}>Skipped: {skippedLog.slice(0, 8).map((s) => `${s.oid} (${s.reason})`).join(' · ')}{skippedLog.length > 8 ? ` (+${skippedLog.length - 8} more)` : ''}</div>}
        </div>
      )}
      {error && <div style={{ borderRadius: 10, padding: '10px 12px', background: 'rgba(244,63,94,0.14)', border: '1px solid rgba(244,63,94,0.4)', color: '#fecdd3', fontSize: 12 }}><strong>{tr('Error:')}</strong> {error}</div>}

      {evaluated.length > 0 && (
        <>
          {mT0.snMissing && (
            <div style={{ borderRadius: 10, padding: '10px 12px', background: 'rgba(244,63,94,0.16)', border: '1px solid rgba(244,63,94,0.45)', color: '#fecdd3', fontSize: 12, fontWeight: 700 }}>
              {tr('Class missing (SN n = 0) — Precision / Recall metrics not computable.')}
            </div>
          )}

          <div style={{ borderRadius: 12, background: '#040711', border: '1px solid #1e293b', padding: 12, overflowX: 'auto' }}>
            <div style={{ fontSize: 10, fontWeight: 800, color: '#7dd3fc', fontFamily: 'monospace', marginBottom: 6 }}>
              [{cohortMode.toUpperCase()} COHORT · BOGUS EXCLUDED] SN PREVALENCE = {mT0.prevalencePct ?? 'N/A'}% · ACCEPT-ALL BASELINE = {mT0.acceptAllPrecisionPct ?? 'N/A'}%
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, fontFamily: 'monospace' }}>
              <thead><tr style={{ borderBottom: '1px solid #1e293b', color: '#94a3b8', fontSize: 10 }}><th style={{ padding: '4px 8px', textAlign: 'left' }}>{tr('Variant / Headline')}</th><th style={{ padding: '4px 8px', textAlign: 'left' }}>{tr('Metric (95% Wilson CI)')}</th><th style={{ padding: '4px 8px', textAlign: 'left' }}>{tr('Recall / Coverage')}</th><th style={{ padding: '4px 8px', textAlign: 'left' }}>{tr('Details / Matrix')}</th></tr></thead>
              <tbody>
                {[{ name: 'Variant A: First Alert (t0, detection_count N/A)', m: mT0 }, { name: 'Variant B: First 3 Days (t0 + 72h)', m: m72 }].map(({ name, m }) => (
                  <tr key={name} style={{ borderBottom: '1px solid rgba(30,41,59,0.5)', color: '#e2e8f0' }}>
                    <td style={{ padding: '5px 8px', fontWeight: 700 }}>{tr(name)}</td>
                    <td style={{ padding: '5px 8px', color: '#34d399' }}>Prec: {m.snMissing ? tr('N/A (SN missing)') : `${m.precisionPct ?? 'n/a'}%`} {m.precisionCI95 ? `[${m.precisionCI95[0]}%–${m.precisionCI95[1]}%]` : ''}</td>
                    <td style={{ padding: '5px 8px', color: '#38bdf8' }}>Rec: {m.snMissing ? tr('N/A (SN missing)') : `${m.recallPct ?? 'n/a'}%`} {m.recallCI95 ? `[${m.recallCI95[0]}%–${m.recallCI95[1]}%]` : ''}</td>
                    <td style={{ padding: '5px 8px' }}>TP={m.tp} · FP={m.fp} · FN={m.fn} · TN={m.tn} (n={m.n})</td>
                  </tr>
                ))}
                {/* Separate Headline Row: Asteroids */}
                <tr style={{ background: 'rgba(251,191,36,0.06)', color: '#fde68a' }}>
                  <td style={{ padding: '5px 8px', fontWeight: 800 }}>{tr('Headline Row: Asteroids ({v})', { v: variantTab === 'first_alert' ? 't0' : 't0+72h' })}</td>
                  <td style={{ padding: '5px 8px' }}>FP Rate: {activeM.byClass.ASTEROID.fpRatePct ?? 'n/a'}% {activeM.byClass.ASTEROID.fpCI95 ? `[${activeM.byClass.ASTEROID.fpCI95[0]}%–${activeM.byClass.ASTEROID.fpCI95[1]}%]` : ''}</td>
                  <td style={{ padding: '5px 8px' }}>{tr('SkyBoT answered')}: {activeM.byClass.ASTEROID.skybotOk}/{activeM.byClass.ASTEROID.n}</td>
                  <td style={{ padding: '5px 8px' }}>t0 MPC ssdistnr hits: {activeM.byClass.ASTEROID.mpcSsoHits}/{activeM.byClass.ASTEROID.n} · {tr('Rejected')}: {activeM.byClass.ASTEROID.rejected}/{activeM.byClass.ASTEROID.n}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" onClick={() => setVariantTab('first_alert')} style={btn(variantTab === 'first_alert' ? '#38bdf8' : '#1e293b', variantTab === 'first_alert' ? '#020617' : '#cbd5e1', 'none')}>{tr('Inspect Variant A (t0)')}</button>
            <button type="button" onClick={() => setVariantTab('first_3_days')} style={btn(variantTab === 'first_3_days' ? '#38bdf8' : '#1e293b', variantTab === 'first_3_days' ? '#020617' : '#cbd5e1', 'none')}>{tr('Inspect Variant B (t0 + 72h)')}</button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 8 }}>
            {(['SN', 'AGN', 'CV_STAR', 'ASTEROID'] as const).map((cls) => {
              const b = activeM.byClass[cls]; if (b.n === 0) return null
              const isSn = cls === 'SN'; const ci = wilsonCI95(isSn ? b.triagedPositive : b.rejected, b.n)
              return (
                <div key={cls} style={{ borderRadius: 12, background: '#040711', border: '1px solid #1e293b', padding: 10, fontSize: 11 }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8' }}>{tr(TITLES[cls])} (n={b.n})</div>
                  <div style={{ marginTop: 4, fontSize: 15, fontWeight: 800, color: isSn ? '#34d399' : '#fbbf24' }}>{isSn ? tr('{a}/{n} Survived', { a: b.triagedPositive, n: b.n }) : tr('{a}/{n} Rejected', { a: b.rejected, n: b.n })}{ci && <span style={{ fontSize: 10, fontWeight: 500, color: '#94a3b8', marginLeft: 5 }}>[{ci[0]}–{ci[1]}%]</span>}</div>
                  {!isSn && <div style={{ marginTop: 2, fontSize: 10, fontFamily: 'monospace', color: '#fda4af' }}>FP Rate: {b.fpRatePct ?? 'n/a'}% {b.fpCI95 ? `[${b.fpCI95[0]}–${b.fpCI95[1]}%]` : ''}</div>}
                  <div style={{ marginTop: 3, fontSize: 10, fontFamily: 'monospace', color: '#94a3b8' }}>SIMBAD type: {b.simbadTypeMatch} · Gaia: {b.gaiaOk}/{b.n} · SkyBoT: {b.skybotOk}/{b.n}</div>
                </div>
              )
            })}
          </div>

          {bogusRows.length > 0 && (
            <div style={{ borderRadius: 12, background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.35)', padding: 12, fontSize: 11 }}>
              <div style={{ fontWeight: 800, color: '#fcd34d', marginBottom: 4 }}>{tr('Separate: Bogus Cohort Label Disagreement (Excluded from Precision/Recall · n = {n})', { n: bogusRows.length })}</div>
              <div style={{ color: '#cbd5e1', marginBottom: 6 }}>ALeRCE <code style={{ color: '#7dd3fc' }}>stamp_classifier=bogus</code> where DRB/RB passes real threshold: <strong>{bogusDrbHigh}/{bogusRows.length}</strong> · {tr('Vision agrees artifact')}: <strong>{bogusVisDone.length > 0 ? `${bogusVisArt}/${bogusVisDone.length}` : 'n/a'}</strong></div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontFamily: 'monospace', fontSize: 10 }}>
                {bogusRows.map((r) => {
                  const v = r.firstAlert; const s = v.rbFieldUsed === 'DRB' ? `DRB=${v.candidate.ztfMetrics?.medianDrb?.toFixed(3)}` : `RB=${v.candidate.ztfMetrics?.medianRb?.toFixed(3)}`; const vis = visionResults[r.seed.oid]
                  return <span key={r.seed.oid} style={{ background: '#040711', border: '1px solid #1e293b', borderRadius: 6, padding: '3px 7px', color: '#e2e8f0' }}>{r.seed.oid}: bogus · {s} · vis={vis ? (vis.status === 'completed' ? vis.prediction : vis.status) : 'n/a'}</span>
                })}
              </div>
            </div>
          )}

          {(visEntries.length > 0 || visionNotice) && (
            <div style={{ borderRadius: 12, background: '#040814', border: '1px solid rgba(52,211,153,0.35)', padding: 12, fontSize: 11 }}>
              <div style={{ fontWeight: 800, color: '#6ee7b7', marginBottom: 4 }}>{tr('Multimodal Vision Stamp Experiment')} · {tr('Pinned Model')}: {vModel}</div>
              {visionNotice && <div style={{ color: '#fbbf24', marginBottom: 4 }}>{tr(visionNotice)}</div>}
              <div style={{ color: '#cbd5e1' }}>{tr('Completed')}: <strong>{visDone.length}</strong> · {tr('Unavailable')}: <strong>{visUnavail}</strong>{visionStats ? ` (pre-checked ${visionStats.available} avail)` : ''} · {tr('Accuracy (Bogus vs Non-Bogus)')}: <strong>{vAcc !== null ? `${vAcc}% (${vTp + vTn}/${visDone.length})` : 'n/a'}</strong> · {tr('Matrix (Bogus=Pos)')}: <strong>TP={vTp}, FP={vFp}, FN={vFn}, TN={vTn}</strong></div>
              <div style={{ color: '#94a3b8', marginTop: 2, fontSize: 10, fontFamily: 'monospace' }}>Tokens: {vTot.toLocaleString()} (in={vPrompt}, out={vComp}, thinking={vThink}) · Est. Paid Cost: ${vCost.toFixed(6)} ({visDone.length > 0 ? `$${(vCost / visDone.length).toFixed(6)}/obj` : 'n/a'}; $0.00 actual on free tier)</div>
            </div>
          )}

          <div style={{ overflowX: 'auto', maxHeight: 460 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, textAlign: 'left' }}>
              <thead><tr style={{ borderBottom: '1px solid #1e293b', color: '#94a3b8', fontFamily: 'monospace', fontSize: 10 }}><th style={{ padding: '6px 8px' }}>{tr('Object')}</th><th style={{ padding: '6px 8px' }}>{tr('Label & Source')}</th><th style={{ padding: '6px 8px' }}>{tr('Dets / Field')}</th><th style={{ padding: '6px 8px' }}>SIMBAD (3″)</th><th style={{ padding: '6px 8px' }}>Gaia DR3 (3″)</th><th style={{ padding: '6px 8px' }}>SkyBoT / MPC</th><th style={{ padding: '6px 8px' }}>{tr('Decision')}</th><th style={{ padding: '6px 8px' }}>Vision</th><th style={{ padding: '6px 8px' }}>{tr('Details')}</th></tr></thead>
              <tbody>
                {evaluated.map((row) => {
                  const v = variantTab === 'first_alert' ? row.firstAlert : row.first3Days
                  const sim = v.candidate.crossMatch.simbad; const gaia = v.candidate.crossMatch.gaia; const sky = v.candidate.crossMatch.skybot
                  const ssDist = v.candidate.ztfMetrics?.ssDistArcsec; const vis = visionResults[row.seed.oid]; const exp = Boolean(expandedRows[row.seed.oid])
                  const valShown = v.rbFieldUsed === 'DRB' ? `DRB ${v.candidate.ztfMetrics?.medianDrb?.toFixed(3)}` : v.rbFieldUsed === 'RB' ? `RB ${v.candidate.ztfMetrics?.medianRb?.toFixed(3)}` : 'n/a'
                  return (
                    <Fragment key={row.seed.oid}>
                      <tr style={{ borderBottom: '1px solid rgba(30,41,59,0.65)', color: '#e2e8f0' }}>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace', fontWeight: 700 }}><a href={v.candidate.evidence.explorerUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#38bdf8', display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}>{row.seed.oid} <ExternalLink size={10} /></a></td>
                        <td style={{ padding: '6px 8px' }}><div style={{ fontWeight: 700 }}>{row.seed.labelText}{row.seed.iauId ? ` (${row.seed.iauId})` : ''}</div><div style={{ fontSize: 9, color: row.seed.labelSource.startsWith('TNS') ? '#34d399' : '#94a3b8' }}>{row.seed.labelSource}</div></td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>{v.truncatedDetections}/{v.totalDetectionsAvailable} · {valShown}</td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}><span style={{ color: v.simbadTypeMatch === 'type_match' ? '#34d399' : v.simbadTypeMatch === 'other_match' ? '#38bdf8' : sim.status === 'not_run' ? '#fbbf24' : '#94a3b8' }}>{sim.status === 'match' ? `${sim.matches[0]?.mainId} [${v.simbadMatchedOtype}]` : sim.status}</span>{sim.status === 'not_run' && <div style={{ fontSize: 9, color: '#fda4af' }}>{sim.rawSummary}</div>}</td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}><span style={{ color: gaia.status === 'match' ? '#34d399' : gaia.status === 'not_run' ? '#fbbf24' : '#94a3b8' }}>{gaia.status === 'match' ? `${gaia.matchCount} star` : gaia.status}</span>{gaia.status === 'not_run' && <div style={{ fontSize: 9, color: '#fda4af' }}>{gaia.rawSummary}</div>}</td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>{ssDist != null ? `MPC ${ssDist}"` : 'MPC none'} · {sky.status === 'match' ? sky.matches[0]?.name : sky.status}{sky.status === 'not_run' && <div style={{ fontSize: 9, color: '#fda4af' }}>{sky.rawSummary}</div>}</td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace', color: row.seed.expectedClass === 'BOGUS_ARTIFACT' ? '#94a3b8' : v.triagedAsTransientCandidate ? '#34d399' : '#fbbf24', fontWeight: 700 }}>{row.seed.expectedClass === 'BOGUS_ARTIFACT' ? `${tr('DISAGREE_VIEW')} (${v.candidate.skeptic.heuristicScore})` : `${v.triagedAsTransientCandidate ? tr('CANDIDATE') : tr('REJECTED')} (${v.candidate.skeptic.heuristicScore})`}</td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace', fontSize: 10 }}>{vis ? (vis.status === 'completed' ? `${vis.prediction} (${vis.usage.totalTokens}t, th=${vis.usage.thinkingTokens})` : vis.status) : '—'}</td>
                        <td style={{ padding: '6px 8px' }}><button type="button" onClick={() => setExpandedRows((p) => ({ ...p, [row.seed.oid]: !p[row.seed.oid] }))} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: '#1e293b', color: '#cbd5e1', padding: '3px 6px', borderRadius: 5, fontSize: 10 }}>{exp ? <ChevronUp size={11} /> : <ChevronDown size={11} />}<span>{tr('Details')}</span></button></td>
                      </tr>
                      {exp && (
                        <tr style={{ background: '#020617', borderBottom: '1px solid #1e293b' }}>
                          <td colSpan={9} style={{ padding: '10px 12px', fontSize: 10, fontFamily: 'monospace', color: '#cbd5e1' }}>
                            <div style={{ marginBottom: 4, color: '#7dd3fc' }}>Rules: {v.rulesVersion} · t0 MJD: {v.t0Mjd ?? 'n/a'} · t0 candid: {v.t0Candid ?? 'n/a'} · {v.drbSelectionReason}</div>
                            <div style={{ marginBottom: 4 }}><strong>Score ({v.candidate.skeptic.heuristicScore}/100):</strong> {v.candidate.skeptic.scoreBreakdown.map((s) => `${s.label}: ${s.points >= 0 ? '+' : ''}${s.points}`).join(' · ')}</div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>{v.candidate.skeptic.rules.map((r) => <span key={r.id} style={{ padding: '2px 6px', borderRadius: 4, background: '#0f172a', border: '1px solid #1e293b', color: r.status === 'PASS' ? '#34d399' : r.status === 'FLAG' ? '#f43f5e' : '#fbbf24' }}>{r.label}: {r.status} ({r.value})</span>)}</div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
