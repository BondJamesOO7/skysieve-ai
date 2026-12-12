import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, Download, Eye, ExternalLink, FlaskConical, Loader2, Play, RefreshCw, Square } from 'lucide-react'
import { evaluateSkepticRules } from '../../api/_lib/skeptic'
import type {
  BacktestClass,
  BacktestEvaluatedObject,
  BacktestVariantEval,
  BenchmarkSeedItem,
  CatalogQueryResult,
  ExplainResponse,
  GaiaMatch,
  SimbadMatch,
  VisionTriageResponse,
} from '../../api/_lib/types'
import { BENCHMARK_VERSION, FIXED_BENCHMARK_ITEMS } from '../data/benchmarkDataset'
import { PRECOMPUTED_SNAPSHOT, type PrecomputedBenchmarkSnapshot } from '../data/precomputedBenchmark'
import type { ObserverLocation } from '../lib/astronomy'

const LOCAL_STORAGE_KEY = 'skysieve_frozen_snapshot_v1'

interface VariantMetrics {
  n: number
  tp: number
  fp: number
  fn: number
  tn: number
  prevalencePct: number | null
  acceptAllPrecisionPct: number | null
  precisionPct: number | null
  precisionCI95: [number, number] | null
  recallPct: number | null
  recallCI95: [number, number] | null
  byClass: Record<
    BacktestClass,
    {
      n: number
      triagedPositive: number
      rejected: number
      simbadTypeMatch: number
      simbadOtherMatch: number
      gaiaOk: number
      skybotOk: number
    }
  >
}

function wilsonCI95(k: number, n: number): [number, number] | null {
  if (n <= 0) return null
  const z = 1.959964
  const p = k / n
  const z2 = z * z
  const denom = 1 + z2 / n
  const center = (p + z2 / (2 * n)) / denom
  const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom
  return [Number((Math.max(0, center - margin) * 100).toFixed(1)), Number((Math.min(1, center + margin) * 100).toFixed(1))]
}

function computeVariantMetrics(
  items: BacktestEvaluatedObject[],
  pick: (o: BacktestEvaluatedObject) => BacktestEvaluatedObject['firstAlert'],
): VariantMetrics {
  const classes: BacktestClass[] = ['SN', 'AGN', 'CV_STAR', 'BOGUS_ARTIFACT', 'ASTEROID']
  const byClass = Object.fromEntries(
    classes.map((c) => [
      c,
      { n: 0, triagedPositive: 0, rejected: 0, simbadTypeMatch: 0, simbadOtherMatch: 0, gaiaOk: 0, skybotOk: 0 },
    ]),
  ) as VariantMetrics['byClass']

  let tp = 0
  let fp = 0
  let fn = 0
  let tn = 0

  for (const row of items) {
    const v = pick(row)
    const cls = row.seed.expectedClass
    const bucket = byClass[cls]
    bucket.n += 1
    if (v.triagedAsTransientCandidate) bucket.triagedPositive += 1
    else bucket.rejected += 1

    if (v.simbadTypeMatch === 'type_match') bucket.simbadTypeMatch += 1
    if (v.simbadTypeMatch === 'other_match') bucket.simbadOtherMatch += 1
    if (v.candidate.crossMatch.gaia.status === 'match' || v.candidate.crossMatch.gaia.status === 'no_match') {
      bucket.gaiaOk += 1
    }
    if (v.candidate.crossMatch.skybot.status === 'match' || v.candidate.crossMatch.skybot.status === 'no_match') {
      bucket.skybotOk += 1
    }

    const expectedPositive = cls === 'SN'
    if (expectedPositive && v.triagedAsTransientCandidate) tp += 1
    else if (!expectedPositive && v.triagedAsTransientCandidate) fp += 1
    else if (expectedPositive && !v.triagedAsTransientCandidate) fn += 1
    else tn += 1
  }

  const total = items.length
  const totalPos = tp + fn
  const prevalencePct = total > 0 ? Number(((totalPos / total) * 100).toFixed(1)) : null
  const precisionPct = tp + fp > 0 ? Number(((tp / (tp + fp)) * 100).toFixed(1)) : null
  const recallPct = tp + fn > 0 ? Number(((tp / (tp + fn)) * 100).toFixed(1)) : null

  return {
    n: total,
    tp,
    fp,
    fn,
    tn,
    prevalencePct,
    acceptAllPrecisionPct: prevalencePct,
    precisionPct,
    precisionCI95: wilsonCI95(tp, tp + fp),
    recallPct,
    recallCI95: wilsonCI95(tp, tp + fn),
    byClass,
  }
}

function haversineArcsec(ra1Deg: number, dec1Deg: number, ra2Deg: number, dec2Deg: number): number {
  const toRad = Math.PI / 180
  const ra1 = ra1Deg * toRad
  const dec1 = dec1Deg * toRad
  const ra2 = ra2Deg * toRad
  const dec2 = dec2Deg * toRad
  const dRa = ra2 - ra1
  const dDec = dec2 - dec1
  const a = Math.sin(dDec / 2) ** 2 + Math.cos(dec1) * Math.cos(dec2) * Math.sin(dRa / 2) ** 2
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
  return Number((((c * 180) / Math.PI) * 3600).toFixed(3))
}

async function fetchBrowserGaiaDirect(ra: number, dec: number, prev: CatalogQueryResult<GaiaMatch>): Promise<CatalogQueryResult<GaiaMatch> | null> {
  const raStr = ra.toFixed(6)
  const decStr = dec.toFixed(6)
  const radStr = (3 / 3600).toFixed(9)
  const endpoints = [
    {
      name: 'Browser -> ESA Gaia TAP',
      url: `https://gea.esac.esa.int/tap-server/tap/sync?REQUEST=doQuery&LANG=ADQL&FORMAT=json&QUERY=${encodeURIComponent(`SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag, parallax, pmra, pmdec FROM gaiadr3.gaia_source WHERE 1 = CONTAINS(POINT(ra, dec), CIRCLE(${raStr}, ${decStr}, ${radStr}))`)}`,
    },
    {
      name: 'Browser -> NOIRLab Data Lab',
      url: `https://datalab.noirlab.edu/tap/sync?REQUEST=doQuery&LANG=ADQL&FORMAT=json&QUERY=${encodeURIComponent(`SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag, parallax, pmra, pmdec FROM gaia_dr3.gaia_source WHERE 1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${raStr}, ${decStr}, ${radStr}))`)}`,
    },
  ]

  for (const ep of endpoints) {
    try {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 18000)
      const res = await fetch(ep.url, { signal: controller.signal })
      window.clearTimeout(timer)
      if (!res.ok) continue
      const json = (await res.json()) as { metadata?: Array<{ name?: string }>; data?: Array<Array<unknown>> }
      const cols = Array.isArray(json.metadata) ? json.metadata.map((m) => String(m?.name ?? '')) : []
      const rows = Array.isArray(json.data) ? json.data : []
      const matches: GaiaMatch[] = rows
        .map((row) => {
          const rec: Record<string, unknown> = {}
          cols.forEach((col, i) => {
            rec[col] = row[i]
          })
          const mRa = Number(rec.ra)
          const mDec = Number(rec.dec)
          const gMag = rec.phot_g_mean_mag !== null && rec.phot_g_mean_mag !== undefined ? Number(rec.phot_g_mean_mag) : null
          const plx = rec.parallax !== null && rec.parallax !== undefined ? Number(rec.parallax) : null
          return {
            sourceId: String(rec.source_id ?? ''),
            ra: Number.isFinite(mRa) ? mRa : ra,
            dec: Number.isFinite(mDec) ? mDec : dec,
            photGMeanMag: gMag !== null && Number.isFinite(gMag) ? Number(gMag.toFixed(3)) : null,
            parallax: plx !== null && Number.isFinite(plx) ? Number(plx.toFixed(3)) : null,
            pmra: null,
            pmdec: null,
            sepArcsec: Number.isFinite(mRa) && Number.isFinite(mDec) ? haversineArcsec(ra, dec, mRa, mDec) : 0,
          }
        })
        .sort((a, b) => a.sepArcsec - b.sepArcsec)

      return {
        ...prev,
        status: matches.length > 0 ? 'match' : 'no_match',
        reason: undefined,
        queryUrl: ep.url,
        browserUrl: ep.url,
        queriedAtUtc: new Date().toISOString(),
        matchCount: matches.length,
        matches,
        rawSummary:
          matches.length > 0
            ? matches.map((m) => `Gaia DR3 ${m.sourceId}${m.photGMeanMag !== null ? ` (G=${m.photGMeanMag.toFixed(2)})` : ''} (${m.sepArcsec}")`).join('; ')
            : `0 rows within 3.0" (${ep.name})`,
        attempts: [...prev.attempts, { url: ep.url, httpStatus: res.status, detail: `${ep.name} 200 OK (${matches.length} rows)` }],
      }
    } catch {
      // Try next or fall back
    }
  }
  return null
}

async function resolveDedicatedGaia(
  ra: number,
  dec: number,
  simbadMatches: SimbadMatch[],
  prevGaia: CatalogQueryResult<GaiaMatch>,
): Promise<CatalogQueryResult<GaiaMatch>> {
  try {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 18000)
    const res = await fetch('/api/gaia', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ra, dec, simbadMatches }),
    })
    window.clearTimeout(timer)
    if (res.ok) {
      const json = (await res.json()) as { ok: boolean; gaia?: CatalogQueryResult<GaiaMatch> }
      if (json.ok && json.gaia && json.gaia.status !== 'not_run') {
        return json.gaia
      }
      if (json.ok && json.gaia) {
        const direct = await fetchBrowserGaiaDirect(ra, dec, json.gaia)
        return direct ?? json.gaia
      }
    }
  } catch {
    // Fallback to browser direct CORS query
  }
  const direct = await fetchBrowserGaiaDirect(ra, dec, prevGaia)
  return direct ?? prevGaia
}

function reapplyGaiaToVariant(
  v: BacktestVariantEval,
  seed: BenchmarkSeedItem,
  gaia: CatalogQueryResult<GaiaMatch>,
): BacktestVariantEval {
  const nextCrossMatch = { ...v.candidate.crossMatch, gaia }
  const nextSkeptic = evaluateSkepticRules({
    id: seed.oid,
    iauId: seed.iauId,
    archive: 'ZTF / ALeRCE',
    detections: v.candidate.detections,
    apparentMagnitude: v.candidate.apparentMagnitude,
    apparentMagnitudeBand: v.candidate.apparentMagnitudeBand,
    scoutMetrics: null,
    ztfMetrics: v.candidate.ztfMetrics,
    crossMatch: nextCrossMatch,
    evidence: v.candidate.evidence,
  })
  const rbRule = nextSkeptic.rules.find((r) => r.id === 'real_bogus_score')
  const catRule = nextSkeptic.rules.find((r) => r.id === 'catalog_coincidence')
  const ssoRule = nextSkeptic.rules.find((r) => r.id === 'solar_system_match')
  const magRule = nextSkeptic.rules.find((r) => r.id === 'magnitude_plausibility')
  const triagedAsTransientCandidate =
    rbRule?.status === 'PASS' &&
    catRule?.status !== 'FLAG' &&
    ssoRule?.status !== 'FLAG' &&
    magRule?.status === 'PASS'

  return {
    ...v,
    rbFieldUsed: nextSkeptic.rbFieldUsed,
    rbThresholdUsed: nextSkeptic.rbThresholdUsed,
    triagedAsTransientCandidate,
    candidate: {
      ...v.candidate,
      crossMatch: nextCrossMatch,
      skeptic: nextSkeptic,
    },
  }
}

const CLASS_TITLES: Record<BacktestClass, string> = {
  SN: 'SN (BTS/TNS Spectroscopic)',
  AGN: 'AGN (ALeRCE Label)',
  CV_STAR: 'CV/Nova (ALeRCE Label)',
  BOGUS_ARTIFACT: 'Bogus Artifact (ALeRCE Label)',
  ASTEROID: 'Asteroid (ALeRCE Label)',
}

export function ArchivalBacktestPanel({
  observer: _observer,
  onUsageLogged: _onUsageLogged,
}: {
  observer: ObserverLocation
  onUsageLogged: (resp: ExplainResponse) => void
}) {
  const [dataset, setDataset] = useState<BenchmarkSeedItem[]>(FIXED_BENCHMARK_ITEMS)
  const [datasetLabel, setDatasetLabel] = useState<string>(BENCHMARK_VERSION)
  const [snapshotSource, setSnapshotSource] = useState<'none' | 'repo_precomputed' | 'browser_cache' | 'live_run'>('none')
  const [snapshotTimeUtc, setSnapshotTimeUtc] = useState<string | null>(null)
  const [seeding, setSeeding] = useState(false)
  const [running, setRunning] = useState(false)
  const [abortFlag, setAbortFlag] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number; failed: number; stage: string }>({
    done: 0,
    total: 0,
    failed: 0,
    stage: '',
  })
  const [skippedLog, setSkippedLog] = useState<Array<{ oid: string; reason: string }>>([])
  const [evaluated, setEvaluated] = useState<BacktestEvaluatedObject[]>([])
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string | null>(null)
  const [variantTab, setVariantTab] = useState<'first_alert' | 'first_3_days'>('first_alert')

  const [visionRunning, setVisionRunning] = useState(false)
  const [visionResults, setVisionResults] = useState<Record<string, VisionTriageResponse>>({})
  const [visionNotice, setVisionNotice] = useState<string | null>(null)

  // Instant load from repo precomputed snapshot or local browser frozen snapshot
  useEffect(() => {
    if (PRECOMPUTED_SNAPSHOT && PRECOMPUTED_SNAPSHOT.evaluatedObjects.length > 0) {
      setDataset(PRECOMPUTED_SNAPSHOT.seedList)
      setDatasetLabel(PRECOMPUTED_SNAPSHOT.version)
      setEvaluated(PRECOMPUTED_SNAPSHOT.evaluatedObjects)
      setVisionResults(PRECOMPUTED_SNAPSHOT.visionResults ?? {})
      setSnapshotTimeUtc(PRECOMPUTED_SNAPSHOT.generatedAtUtc)
      setSnapshotSource('repo_precomputed')
      return
    }
    try {
      const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw) as PrecomputedBenchmarkSnapshot
      if (parsed?.evaluatedObjects?.length > 0) {
        setDataset(parsed.seedList)
        setDatasetLabel(parsed.version)
        setEvaluated(parsed.evaluatedObjects)
        setVisionResults(parsed.visionResults ?? {})
        setSnapshotTimeUtc(parsed.generatedAtUtc)
        setSnapshotSource('browser_cache')
      }
    } catch {
      // Ignore invalid localStorage
    }
  }, [])

  const saveFrozenBrowserSnapshot = (
    nextEvaluated: BacktestEvaluatedObject[],
    nextVision: Record<string, VisionTriageResponse>,
  ) => {
    const snap: PrecomputedBenchmarkSnapshot = {
      version: datasetLabel,
      generatedAtUtc: new Date().toISOString(),
      seedList: dataset,
      evaluatedObjects: nextEvaluated,
      visionResults: nextVision,
    }
    try {
      window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(snap))
      setSnapshotTimeUtc(snap.generatedAtUtc)
    } catch {
      // Ignore quota exceeded
    }
  }

  const expandTo100PerClass = async () => {
    setSeeding(true)
    setError(null)
    try {
      const res = await fetch('/api/backtest?action=seed&per_class=100')
      if (!res.ok) throw new Error(`Seed HTTP ${res.status}`)
      const json = (await res.json()) as { ok: boolean; items?: BenchmarkSeedItem[] }
      if (json.ok && json.items && json.items.length > 0) {
        setDataset(json.items)
        setDatasetLabel(`expanded-frozen-${json.items.length}-objects`)
        setEvaluated([])
        setSkippedLog([])
        setVisionResults({})
        setSnapshotSource('none')
      } else {
        setError('Could not expand dataset from ALeRCE/BTS.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed loading 100/class cohort')
    } finally {
      setSeeding(false)
    }
  }

  const runFixedBacktest = async () => {
    setRunning(true)
    setAbortFlag(false)
    setError(null)
    setEvaluated([])
    setSkippedLog([])
    setVisionResults({})
    setSnapshotSource('live_run')
    setProgress({ done: 0, total: dataset.length, failed: 0, stage: 'Starting live run...' })

    let doneCount = 0
    let failedCount = 0
    const collected: BacktestEvaluatedObject[] = []

    for (let i = 0; i < dataset.length; i += 1) {
      if (abortFlag) break
      const item = dataset[i]
      let evalObj: BacktestEvaluatedObject | null = null
      let lastFailReason = 'Timeout / HTTP 504'

      setProgress({ done: doneCount, total: dataset.length, failed: failedCount, stage: `${item.oid}: ALeRCE + SIMBAD + SkyBoT` })

      for (let attempt = 0; attempt < 2 && !evalObj; attempt++) {
        try {
          const res = await fetch('/api/backtest', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items: [item] }),
          })
          if (res.ok) {
            const json = (await res.json()) as {
              ok: boolean
              evaluated?: BacktestEvaluatedObject[]
              skipped?: Array<{ oid: string; reason: string }>
            }
            if (json.ok && Array.isArray(json.evaluated) && json.evaluated.length > 0) {
              evalObj = json.evaluated[0]
            } else if (Array.isArray(json.skipped) && json.skipped.length > 0) {
              lastFailReason = json.skipped[0].reason
              if (!lastFailReason.includes('timeout')) break
            }
          } else {
            lastFailReason = `HTTP ${res.status}`
          }
        } catch (err) {
          lastFailReason = err instanceof Error ? err.message : 'Network error'
        }
        if (!evalObj && attempt === 0) {
          await new Promise((r) => window.setTimeout(r, 350))
        }
      }

      if (evalObj) {
        // Dedicated per-object Gaia DR3 check (15-18s timeout + SIMBAD Gaia ID reuse + browser fallback)
        if (evalObj.firstAlert.candidate.crossMatch.gaia.status === 'not_run') {
          setProgress({ done: doneCount, total: dataset.length, failed: failedCount, stage: `${item.oid}: Gaia DR3 (dedicated)` })
          const gaiaRes = await resolveDedicatedGaia(
            evalObj.firstAlert.candidate.ra,
            evalObj.firstAlert.candidate.dec,
            evalObj.firstAlert.candidate.crossMatch.simbad.matches,
            evalObj.firstAlert.candidate.crossMatch.gaia,
          )
          evalObj = {
            ...evalObj,
            firstAlert: reapplyGaiaToVariant(evalObj.firstAlert, evalObj.seed, gaiaRes),
            first3Days: reapplyGaiaToVariant(evalObj.first3Days, evalObj.seed, gaiaRes),
          }
        }
        collected.push(evalObj)
        setEvaluated([...collected])
      } else {
        failedCount += 1
        setSkippedLog((prev) => [...prev, { oid: item.oid, reason: lastFailReason }])
      }

      doneCount += 1
      setProgress({ done: doneCount, total: dataset.length, failed: failedCount, stage: '' })
      await new Promise((r) => window.setTimeout(r, 180))
    }

    if (collected.length > 0) {
      saveFrozenBrowserSnapshot(collected, {})
    }
    setRunning(false)
  }

  const runVisionExperiment = async () => {
    if (evaluated.length === 0) return
    setVisionRunning(true)
    setVisionNotice(null)

    const withCandid = evaluated.filter((e) => Boolean(e.firstAlertCandid))
    if (withCandid.length === 0) {
      setVisionNotice('No objects with first-alert candid available for stamp retrieval.')
      setVisionRunning(false)
      return
    }

    const updatedVision: Record<string, VisionTriageResponse> = { ...visionResults }
    for (const item of withCandid) {
      let done = false
      for (let attempt = 0; attempt < 2 && !done; attempt++) {
        try {
          const res = await fetch('/api/vision-triage', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ oid: item.seed.oid, candid: item.firstAlertCandid }),
          })
          const json = (await res.json()) as VisionTriageResponse
          updatedVision[item.seed.oid] = json
          setVisionResults({ ...updatedVision })
          if (res.status === 429 || json.status === 'rate_limited') {
            if (attempt === 0) {
              setVisionNotice('Rate limit hit; backing off 10s before retrying...')
              await new Promise((r) => window.setTimeout(r, 10000))
              continue
            } else {
              setVisionNotice(json.reason)
              saveFrozenBrowserSnapshot(evaluated, updatedVision)
              setVisionRunning(false)
              return
            }
          }
          done = true
        } catch {
          done = true
        }
      }
      await new Promise((r) => window.setTimeout(r, 2200))
    }
    saveFrozenBrowserSnapshot(evaluated, updatedVision)
    setVisionRunning(false)
  }

  const exportBenchmarkJson = () => {
    const mAlert = computeVariantMetrics(evaluated, (o) => o.firstAlert)
    const m3Days = computeVariantMetrics(evaluated, (o) => o.first3Days)
    const payload = {
      datasetVersion: datasetLabel,
      exportedAtUtc: new Date().toISOString(),
      knownObjectRule: 'SIMBAD match rejects persistent astrophysical types (stars, galaxies, AGN/QSO, CV, variables) and ignores SN*/Transient types or object own ID.',
      seedList: dataset,
      skippedObjects: skippedLog,
      metricsFirstAlert_t0: mAlert,
      metricsFirst3Days_t0Plus72h: m3Days,
      evaluatedObjects: evaluated,
      visionExperimentResults: visionResults,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `skysieve-benchmark-${datasetLabel}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const downloadPrecomputedTs = () => {
    const snap: PrecomputedBenchmarkSnapshot = {
      version: datasetLabel,
      generatedAtUtc: snapshotTimeUtc || new Date().toISOString(),
      seedList: dataset,
      evaluatedObjects: evaluated,
      visionResults,
    }
    const content = `import type { BacktestEvaluatedObject, BenchmarkSeedItem, VisionTriageResponse } from '../../api/_lib/types'\n\nexport interface PrecomputedBenchmarkSnapshot {\n  version: string\n  generatedAtUtc: string\n  seedList: BenchmarkSeedItem[]\n  evaluatedObjects: BacktestEvaluatedObject[]\n  visionResults: Record<string, VisionTriageResponse>\n}\n\nexport const PRECOMPUTED_SNAPSHOT: PrecomputedBenchmarkSnapshot | null = ${JSON.stringify(snap, null, 2)}\n`
    const blob = new Blob([content], { type: 'text/typescript;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'precomputedBenchmark.ts'
    a.click()
    URL.revokeObjectURL(url)
  }

  const metricsT0 = computeVariantMetrics(evaluated, (o) => o.firstAlert)
  const metrics72h = computeVariantMetrics(evaluated, (o) => o.first3Days)
  const activeMetrics = variantTab === 'first_alert' ? metricsT0 : metrics72h

  // Bogus vs Non-Bogus Vision Confusion Matrix
  const visionEntries = Object.values(visionResults)
  const visionCompleted = visionEntries.filter((v) => v.status === 'completed')
  let vTpBogus = 0
  let vFpBogus = 0
  let vFnBogus = 0
  let vTnReal = 0
  for (const v of visionCompleted) {
    const item = evaluated.find((e) => e.seed.oid === v.oid)
    if (!item) continue
    const isBogusTruth = item.seed.expectedClass === 'BOGUS_ARTIFACT'
    const predArtifact = v.prediction === 'artifact'
    if (isBogusTruth && predArtifact) vTpBogus += 1
    else if (!isBogusTruth && predArtifact) vFpBogus += 1
    else if (isBogusTruth && !predArtifact) vFnBogus += 1
    else vTnReal += 1
  }
  const visionTokens = visionCompleted.reduce((s, v) => s + v.usage.totalTokens, 0)
  const visionPaidCost = visionCompleted.reduce((s, v) => s + v.usage.estimatedPaidCostUsd, 0)
  const visionAccPct = visionCompleted.length > 0 ? Number((((vTpBogus + vTnReal) / visionCompleted.length) * 100).toFixed(1)) : null

  return (
    <section
      style={{
        borderRadius: 18,
        border: '1px solid rgba(192, 132, 252, 0.3)',
        background: 'rgba(15, 23, 42, 0.72)',
        padding: 18,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#d8b4fe' }}>
            <FlaskConical size={15} />
            <span>Fixed Archival Benchmark · Truncated at t0 &amp; t0+72h</span>
            <span style={{ fontSize: 10, padding: '2px 7px', borderRadius: 999, background: '#1e293b', color: '#7dd3fc', fontFamily: 'monospace' }}>
              {datasetLabel} (n={dataset.length})
            </span>
            {snapshotSource !== 'none' && (
              <span style={{ fontSize: 10, padding: '2px 7px', borderRadius: 999, background: 'rgba(16,185,129,0.16)', color: '#34d399', fontFamily: 'monospace' }}>
                {snapshotSource === 'repo_precomputed' ? 'PRECOMPUTED REPO' : snapshotSource === 'browser_cache' ? 'CACHED SNAPSHOT' : 'LIVE RUN'}
              </span>
            )}
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 11, color: '#94a3b8', lineHeight: 1.5 }}>
            SNe labels: <strong>TNS / ZTF BTS Spectroscopic</strong> · AGN, CV, Bogus &amp; Asteroid: <strong>ALeRCE classifier labels (not ground truth)</strong>.
            Known-object rule: SIMBAD match rejects <strong>only persistent types</strong> (stars, galaxies, AGN/QSO, CV, variables) and ignores <code style={{ color: '#7dd3fc' }}>SN*</code>/transient types or target ID. Real/Bogus uses separate thresholds: <strong>DRB &ge; 0.50</strong> vs legacy <strong>RB &ge; 0.30</strong>.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            disabled={seeding || running}
            onClick={() => void expandTo100PerClass()}
            style={{
              padding: '7px 11px',
              borderRadius: 9,
              fontSize: 11,
              fontWeight: 700,
              background: '#1e293b',
              color: '#cbd5e1',
              border: '1px solid #334155',
            }}
          >
            {seeding ? 'Loading 100/class...' : 'Load 100/Class Frozen Cohort'}
          </button>

          {!running ? (
            <button
              type="button"
              onClick={() => void runFixedBacktest()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 13px',
                borderRadius: 9,
                fontSize: 11,
                fontWeight: 800,
                background: 'rgba(192, 132, 252, 0.2)',
                color: '#e9d5ff',
                border: '1px solid rgba(192, 132, 252, 0.45)',
              }}
            >
              {evaluated.length > 0 ? <RefreshCw size={13} /> : <Play size={13} />}
              <span>{evaluated.length > 0 ? `Re-run Live (${dataset.length})` : `Run Benchmark (${dataset.length} Objects)`}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setAbortFlag(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '8px 12px',
                borderRadius: 9,
                fontSize: 11,
                fontWeight: 800,
                background: 'rgba(244, 63, 94, 0.2)',
                color: '#fecdd3',
                border: '1px solid rgba(244, 63, 94, 0.45)',
              }}
            >
              <Square size={12} />
              <span>Stop ({progress.done}/{progress.total})</span>
            </button>
          )}

          {evaluated.length > 0 && (
            <>
              <button
                type="button"
                disabled={visionRunning}
                onClick={() => void runVisionExperiment()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '8px 11px',
                  borderRadius: 9,
                  fontSize: 11,
                  fontWeight: 800,
                  background: 'rgba(52, 211, 153, 0.18)',
                  color: '#6ee7b7',
                  border: '1px solid rgba(52, 211, 153, 0.4)',
                }}
              >
                {visionRunning ? <Loader2 size={13} /> : <Eye size={13} />}
                <span>{visionRunning ? 'Running Vision Stamps...' : 'Vision Stamp Experiment'}</span>
              </button>

              <button
                type="button"
                onClick={exportBenchmarkJson}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '8px 11px',
                  borderRadius: 9,
                  fontSize: 11,
                  fontWeight: 700,
                  background: '#1e293b',
                  color: '#e2e8f0',
                  border: '1px solid #334155',
                }}
              >
                <Download size={13} />
                <span>Export JSON</span>
              </button>

              <button
                type="button"
                onClick={downloadPrecomputedTs}
                title="Save as src/data/precomputedBenchmark.ts to commit into repo"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '8px 10px',
                  borderRadius: 9,
                  fontSize: 11,
                  fontWeight: 700,
                  background: '#1e293b',
                  color: '#7dd3fc',
                  border: '1px solid #334155',
                }}
              >
                <Download size={13} />
                <span>Snapshot .TS</span>
              </button>
            </>
          )}
        </div>
      </div>

      {(running || progress.failed > 0) && (
        <div style={{ fontSize: 11, fontFamily: 'monospace', color: progress.failed > 0 ? '#fbbf24' : '#7dd3fc' }}>
          <div>
            {running ? `Running ${progress.done}/${progress.total} · ${progress.stage}` : `Completed ${evaluated.length}/${progress.total}`}
            {progress.failed > 0 ? ` · ${progress.failed} skipped` : ''}
          </div>
          {skippedLog.length > 0 && (
            <div style={{ fontSize: 10, color: '#fda4af', marginTop: 3 }}>
              Skipped: {skippedLog.map((s) => `${s.oid} (${s.reason})`).join(' · ')}
            </div>
          )}
        </div>
      )}

      {error && (
        <div style={{ borderRadius: 10, padding: '10px 12px', background: 'rgba(244, 63, 94, 0.14)', border: '1px solid rgba(244, 63, 94, 0.4)', color: '#fecdd3', fontSize: 12 }}>
          <strong>Benchmark error:</strong> {error}
        </div>
      )}

      {evaluated.length > 0 && (
        <>
          {/* Side-by-Side Variant A vs Variant B + Wilson 95% CIs + Accept-All Baseline */}
          <div style={{ borderRadius: 12, background: '#040711', border: '1px solid #1e293b', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 10, fontWeight: 800, color: '#7dd3fc', fontFamily: 'monospace' }}>
              VARIANT A (t0) VS VARIANT B (t0 + 72h) · PREVALENCE = {metricsT0.prevalencePct ?? 'n/a'}% · ACCEPT-ALL BASELINE PRECISION = {metricsT0.acceptAllPrecisionPct ?? 'n/a'}% (RECALL 100%)
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, fontFamily: 'monospace' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #1e293b', color: '#94a3b8', fontSize: 10 }}>
                    <th style={{ padding: '4px 8px', textAlign: 'left' }}>Variant</th>
                    <th style={{ padding: '4px 8px', textAlign: 'left' }}>Precision (95% Wilson CI)</th>
                    <th style={{ padding: '4px 8px', textAlign: 'left' }}>Recall (95% Wilson CI)</th>
                    <th style={{ padding: '4px 8px', textAlign: 'left' }}>Confusion Matrix (SN=Pos)</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    { name: 'Variant A: First Alert (t0, 1 det)', m: metricsT0 },
                    { name: 'Variant B: First 3 Days (t0 + 72h)', m: metrics72h },
                  ].map(({ name, m }) => (
                    <tr key={name} style={{ borderBottom: '1px solid rgba(30,41,59,0.5)', color: '#e2e8f0' }}>
                      <td style={{ padding: '5px 8px', fontWeight: 700 }}>{name}</td>
                      <td style={{ padding: '5px 8px', color: '#34d399' }}>
                        {m.precisionPct ?? 'n/a'}% {m.precisionCI95 ? `[${m.precisionCI95[0]}%–${m.precisionCI95[1]}%]` : ''}
                      </td>
                      <td style={{ padding: '5px 8px', color: '#38bdf8' }}>
                        {m.recallPct ?? 'n/a'}% {m.recallCI95 ? `[${m.recallCI95[0]}%–${m.recallCI95[1]}%]` : ''}
                      </td>
                      <td style={{ padding: '5px 8px' }}>
                        TP={m.tp} · FP={m.fp} · FN={m.fn} · TN={m.tn} (n={m.n})
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              onClick={() => setVariantTab('first_alert')}
              style={{
                padding: '6px 11px',
                borderRadius: 8,
                fontSize: 11,
                fontWeight: 800,
                background: variantTab === 'first_alert' ? '#38bdf8' : '#1e293b',
                color: variantTab === 'first_alert' ? '#020617' : '#cbd5e1',
              }}
            >
              Inspect Variant A (t0)
            </button>
            <button
              type="button"
              onClick={() => setVariantTab('first_3_days')}
              style={{
                padding: '6px 11px',
                borderRadius: 8,
                fontSize: 11,
                fontWeight: 800,
                background: variantTab === 'first_3_days' ? '#38bdf8' : '#1e293b',
                color: variantTab === 'first_3_days' ? '#020617' : '#cbd5e1',
              }}
            >
              Inspect Variant B (t0 + 72h)
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 8 }}>
            {(['SN', 'AGN', 'CV_STAR', 'BOGUS_ARTIFACT', 'ASTEROID'] as const).map((cls) => {
              const b = activeMetrics.byClass[cls]
              if (b.n === 0) return null
              const isSn = cls === 'SN'
              const ci = wilsonCI95(isSn ? b.triagedPositive : b.rejected, b.n)
              return (
                <div key={cls} style={{ borderRadius: 12, background: '#040711', border: '1px solid #1e293b', padding: 10, fontSize: 11 }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8' }}>{CLASS_TITLES[cls]} (n={b.n})</div>
                  <div style={{ marginTop: 4, fontSize: 15, fontWeight: 800, color: isSn ? '#34d399' : '#fbbf24' }}>
                    {isSn ? `${b.triagedPositive}/${b.n} Survived` : `${b.rejected}/${b.n} Rejected`}
                    {ci && <span style={{ fontSize: 10, fontWeight: 500, color: '#94a3b8', marginLeft: 5 }}>[{ci[0]}–{ci[1]}%]</span>}
                  </div>
                  <div style={{ marginTop: 3, fontSize: 10, fontFamily: 'monospace', color: '#94a3b8' }}>
                    SIMBAD type: {b.simbadTypeMatch} · Gaia ok: {b.gaiaOk}/{b.n} · SkyBoT ok: {b.skybotOk}/{b.n}
                  </div>
                </div>
              )
            })}
          </div>

          {(visionEntries.length > 0 || visionNotice) && (
            <div style={{ borderRadius: 12, background: '#040814', border: '1px solid rgba(52, 211, 153, 0.35)', padding: 12, fontSize: 11 }}>
              <div style={{ fontWeight: 800, color: '#6ee7b7', marginBottom: 4 }}>
                Multimodal Vision Stamp Experiment — Bogus vs Non-Bogus (Science / Template / Difference Cutouts)
              </div>
              {visionNotice && <div style={{ color: '#fbbf24', marginBottom: 4 }}>{visionNotice}</div>}
              <div style={{ color: '#cbd5e1', lineHeight: 1.5 }}>
                Evaluated: <strong>{visionCompleted.length}/{visionEntries.length}</strong> (remaining: stamp_unavailable/error) · Accuracy:{' '}
                <strong>{visionAccPct !== null ? `${visionAccPct}% (${vTpBogus + vTnReal}/${visionCompleted.length})` : 'n/a'}</strong> ·{' '}
                Confusion Matrix (Bogus = Pos): <strong>TP={vTpBogus}, FP={vFpBogus}, FN={vFnBogus}, TN={vTnReal}</strong>
              </div>
              <div style={{ color: '#94a3b8', marginTop: 2, fontSize: 10, fontFamily: 'monospace' }}>
                Tokens: {visionTokens.toLocaleString()} ({visionCompleted.length > 0 ? Math.round(visionTokens / visionCompleted.length) : 0}/obj) ·
                Est. Paid Cost: ${visionPaidCost.toFixed(6)} ({visionCompleted.length > 0 ? `$${(visionPaidCost / visionCompleted.length).toFixed(6)}/obj` : 'n/a'}; $0.00 actual on free tier)
              </div>
            </div>
          )}

          <div style={{ overflowX: 'auto', maxHeight: 480 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #1e293b', color: '#94a3b8', fontFamily: 'monospace', fontSize: 10 }}>
                  <th style={{ padding: '6px 8px' }}>Object</th>
                  <th style={{ padding: '6px 8px' }}>Label &amp; Source</th>
                  <th style={{ padding: '6px 8px' }}>Dets / Score Field</th>
                  <th style={{ padding: '6px 8px' }}>SIMBAD (3″ &amp; otype)</th>
                  <th style={{ padding: '6px 8px' }}>Gaia DR3 (3″)</th>
                  <th style={{ padding: '6px 8px' }}>SkyBoT / MPC</th>
                  <th style={{ padding: '6px 8px' }}>Decision</th>
                  <th style={{ padding: '6px 8px' }}>Vision</th>
                  <th style={{ padding: '6px 8px' }}>Breakdown</th>
                </tr>
              </thead>
              <tbody>
                {evaluated.map((row) => {
                  const v = variantTab === 'first_alert' ? row.firstAlert : row.first3Days
                  const sim = v.candidate.crossMatch.simbad
                  const gaia = v.candidate.crossMatch.gaia
                  const sky = v.candidate.crossMatch.skybot
                  const ssDist = v.candidate.ztfMetrics?.ssDistArcsec
                  const visRes = visionResults[row.seed.oid]
                  const isExpanded = Boolean(expandedRows[row.seed.oid])
                  const valShown =
                    v.rbFieldUsed === 'DRB'
                      ? `DRB ${v.candidate.ztfMetrics?.medianDrb?.toFixed(2)} (>=${v.rbThresholdUsed?.toFixed(2)})`
                      : v.rbFieldUsed === 'RB'
                        ? `RB ${v.candidate.ztfMetrics?.medianRb?.toFixed(2)} (>=${v.rbThresholdUsed?.toFixed(2)})`
                        : 'n/a'

                  return (
                    <>
                      <tr key={row.seed.oid} style={{ borderBottom: '1px solid rgba(30,41,59,0.65)', color: '#e2e8f0' }}>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace', fontWeight: 700 }}>
                          <a href={v.candidate.evidence.explorerUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#38bdf8', display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}>
                            {row.seed.oid} <ExternalLink size={10} />
                          </a>
                        </td>
                        <td style={{ padding: '6px 8px' }}>
                          <div style={{ fontWeight: 700 }}>{row.seed.labelText}{row.seed.iauId ? ` (${row.seed.iauId})` : ''}</div>
                          <div style={{ fontSize: 9, color: row.seed.labelSource.startsWith('TNS') ? '#34d399' : '#94a3b8' }}>
                            {row.seed.labelSource}
                          </div>
                        </td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>
                          {v.truncatedDetections}/{v.totalDetectionsAvailable} · {valShown}
                        </td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>
                          <span style={{ color: v.simbadTypeMatch === 'type_match' ? '#34d399' : v.simbadTypeMatch === 'other_match' ? '#38bdf8' : sim.status === 'not_run' ? '#fbbf24' : '#94a3b8' }}>
                            {sim.status === 'match'
                              ? `${sim.matches[0]?.mainId} [${v.simbadMatchedOtype}] (${v.simbadTypeMatch})`
                              : sim.status}
                          </span>
                          {sim.status === 'not_run' && <div style={{ fontSize: 9, color: '#fda4af' }}>{sim.rawSummary}</div>}
                        </td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>
                          <span style={{ color: gaia.status === 'match' ? '#34d399' : gaia.status === 'not_run' ? '#fbbf24' : '#94a3b8' }}>
                            {gaia.status === 'match' ? `${gaia.matchCount} star` : gaia.status}
                          </span>
                          {gaia.status === 'not_run' && <div style={{ fontSize: 9, color: '#fda4af' }}>{gaia.rawSummary}</div>}
                        </td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>
                          <span>
                            {ssDist !== null && ssDist !== undefined ? `MPC ${ssDist}"` : 'MPC none'} · {sky.status === 'match' ? sky.matches[0]?.name : sky.status}
                          </span>
                          {sky.status === 'not_run' && <div style={{ fontSize: 9, color: '#fda4af' }}>{sky.rawSummary}</div>}
                        </td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>
                          <span style={{ color: v.triagedAsTransientCandidate ? '#34d399' : '#fbbf24', fontWeight: 700 }}>
                            {v.triagedAsTransientCandidate ? 'CANDIDATE' : 'REJECTED'} ({v.candidate.skeptic.heuristicScore})
                          </span>
                        </td>
                        <td style={{ padding: '6px 8px', fontFamily: 'monospace', fontSize: 10 }}>
                          {visRes
                            ? visRes.status === 'completed'
                              ? `${visRes.prediction} (${visRes.usage.totalTokens}t)`
                              : `${visRes.status}`
                            : '—'}
                          {visRes && visRes.status !== 'completed' && (
                            <div style={{ fontSize: 8, color: '#fda4af', maxWidth: 140 }}>{visRes.reason.slice(0, 60)}</div>
                          )}
                        </td>
                        <td style={{ padding: '6px 8px' }}>
                          <button
                            type="button"
                            onClick={() => setExpandedRows((p) => ({ ...p, [row.seed.oid]: !p[row.seed.oid] }))}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: '#1e293b', color: '#cbd5e1', padding: '3px 6px', borderRadius: 5, fontSize: 10 }}
                          >
                            {isExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                            <span>Details</span>
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr key={`${row.seed.oid}-detail`} style={{ background: '#020617', borderBottom: '1px solid #1e293b' }}>
                          <td colSpan={9} style={{ padding: '10px 12px', fontSize: 10, fontFamily: 'monospace', color: '#cbd5e1' }}>
                            <div style={{ marginBottom: 4, color: '#7dd3fc' }}>
                              t0 MJD: {v.t0Mjd ?? 'n/a'} · t0 candid: {v.t0Candid ?? 'n/a'} · RB source: {v.rbFieldUsed} (from {v.variant} detections) · Rules:{' '}
                              {v.candidate.skeptic.passedCount}P / {v.candidate.skeptic.flaggedCount}F / {v.candidate.skeptic.notRunCount}NR
                            </div>
                            <div style={{ marginBottom: 4 }}>
                              <strong>Score breakdown ({v.candidate.skeptic.heuristicScore}/100):</strong>{' '}
                              {v.candidate.skeptic.scoreBreakdown.map((s) => `${s.label}: ${s.points >= 0 ? '+' : ''}${s.points}`).join(' · ')}
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              {v.candidate.skeptic.rules.map((r) => (
                                <span
                                  key={r.id}
                                  style={{
                                    padding: '2px 6px',
                                    borderRadius: 4,
                                    background: '#0f172a',
                                    border: '1px solid #1e293b',
                                    color: r.status === 'PASS' ? '#34d399' : r.status === 'FLAG' ? '#f43f5e' : '#fbbf24',
                                  }}
                                >
                                  {r.label}: {r.status} ({r.value})
                                </span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </>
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
