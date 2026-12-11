import { useState } from 'react'
import { Download, Eye, ExternalLink, FlaskConical, Loader2, Play, Square } from 'lucide-react'
import type {
  BacktestClass,
  BacktestEvaluatedObject,
  BenchmarkSeedItem,
  ExplainResponse,
  VisionTriageResponse,
} from '../../api/_lib/types'
import { BENCHMARK_VERSION, FIXED_BENCHMARK_ITEMS } from '../data/benchmarkDataset'
import type { ObserverLocation } from '../lib/astronomy'

interface VariantMetrics {
  n: number
  tp: number
  fp: number
  fn: number
  tn: number
  precisionPct: number | null
  recallPct: number | null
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

  const precisionPct = tp + fp > 0 ? Number(((tp / (tp + fp)) * 100).toFixed(1)) : null
  const recallPct = tp + fn > 0 ? Number(((tp / (tp + fn)) * 100).toFixed(1)) : null
  return { n: items.length, tp, fp, fn, tn, precisionPct, recallPct, byClass }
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
  const [seeding, setSeeding] = useState(false)
  const [running, setRunning] = useState(false)
  const [abortFlag, setAbortFlag] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number; failed: number }>({
    done: 0,
    total: 0,
    failed: 0,
  })
  const [skippedLog, setSkippedLog] = useState<Array<{ oid: string; reason: string }>>([])
  const [evaluated, setEvaluated] = useState<BacktestEvaluatedObject[]>([])
  const [error, setError] = useState<string | null>(null)
  const [variantTab, setVariantTab] = useState<'first_alert' | 'first_3_days'>('first_alert')

  const [visionRunning, setVisionRunning] = useState(false)
  const [visionResults, setVisionResults] = useState<Record<string, VisionTriageResponse>>({})
  const [visionNotice, setVisionNotice] = useState<string | null>(null)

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
    setProgress({ done: 0, total: dataset.length, failed: 0 })

    let doneCount = 0
    let failedCount = 0

    for (let i = 0; i < dataset.length; i += 1) {
      if (abortFlag) break
      const item = dataset[i]
      let handled = false
      let lastFailReason = 'Timeout / HTTP 504'

      for (let attempt = 0; attempt < 2 && !handled; attempt++) {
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
              setEvaluated((prev) => [...prev, ...json.evaluated!])
              handled = true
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
        if (!handled && attempt === 0) {
          await new Promise((r) => window.setTimeout(r, 350))
        }
      }

      if (!handled) {
        failedCount += 1
        setSkippedLog((prev) => [...prev, { oid: item.oid, reason: lastFailReason }])
      }
      doneCount += 1
      setProgress({ done: doneCount, total: dataset.length, failed: failedCount })
      await new Promise((r) => window.setTimeout(r, 200))
    }
    setRunning(false)
  }

  const runVisionExperiment = async () => {
    if (evaluated.length === 0) return
    setVisionRunning(true)
    setVisionNotice(null)

    // Prioritize 2023+ objects first (avro.alerce.online cutouts are reliably available for newer alerts)
    const sortNewestFirst = (a: BacktestEvaluatedObject, b: BacktestEvaluatedObject) =>
      b.seed.oid.localeCompare(a.seed.oid)

    const realPool = evaluated
      .filter((e) => e.firstAlertCandid && (e.seed.expectedClass === 'SN' || e.seed.expectedClass === 'AGN' || e.seed.expectedClass === 'CV_STAR'))
      .sort(sortNewestFirst)
      .slice(0, 5)
    const bogusPool = evaluated
      .filter((e) => e.firstAlertCandid && e.seed.expectedClass === 'BOGUS_ARTIFACT')
      .sort(sortNewestFirst)
      .slice(0, 5)
    const sample = [...realPool, ...bogusPool]

    if (sample.length === 0) {
      setVisionNotice('No objects with first-alert candid available for stamp retrieval.')
      setVisionRunning(false)
      return
    }

    for (const item of sample) {
      try {
        const res = await fetch('/api/vision-triage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ oid: item.seed.oid, candid: item.firstAlertCandid }),
        })
        const json = (await res.json()) as VisionTriageResponse
        setVisionResults((prev) => ({ ...prev, [item.seed.oid]: json }))
        if (res.status === 429 || json.status === 'rate_limited') {
          setVisionNotice(json.reason)
          break
        }
      } catch {
        // Ignore single failure
      }
      await new Promise((r) => window.setTimeout(r, 1200))
    }
    setVisionRunning(false)
  }

  const exportBenchmarkJson = () => {
    const mAlert = computeVariantMetrics(evaluated, (o) => o.firstAlert)
    const m3Days = computeVariantMetrics(evaluated, (o) => o.first3Days)
    const payload = {
      datasetVersion: datasetLabel,
      exportedAtUtc: new Date().toISOString(),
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

  const metricsT0 = computeVariantMetrics(evaluated, (o) => o.firstAlert)
  const metrics72h = computeVariantMetrics(evaluated, (o) => o.first3Days)
  const activeMetrics = variantTab === 'first_alert' ? metricsT0 : metrics72h

  const visionEntries = Object.values(visionResults)
  const visionCompleted = visionEntries.filter((v) => v.status === 'completed')
  const visionCorrect = visionCompleted.filter((v) => {
    const item = evaluated.find((e) => e.seed.oid === v.oid)
    if (!item) return false
    const expectedReal = item.seed.expectedClass !== 'BOGUS_ARTIFACT'
    return (v.prediction === 'real') === expectedReal
  }).length
  const visionTokens = visionCompleted.reduce((s, v) => s + v.usage.totalTokens, 0)
  const visionPaidCost = visionCompleted.reduce((s, v) => s + v.usage.estimatedPaidCostUsd, 0)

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
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: '#94a3b8' }}>
            SNe labels: <strong>TNS / ZTF BTS Spectroscopic</strong> · AGN, CV/Nova, Bogus &amp; Asteroid labels:{' '}
            <strong>ALeRCE classifier labels (not spectroscopic ground truth)</strong>. No full-history leakage.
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
              <Play size={13} />
              <span>Run Benchmark ({dataset.length} Objects)</span>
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
                <span>{visionRunning ? 'Running Vision Stamps...' : 'Optional: Vision Stamp Experiment'}</span>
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
            </>
          )}
        </div>
      </div>

      {(running || progress.failed > 0) && (
        <div style={{ fontSize: 11, fontFamily: 'monospace', color: progress.failed > 0 ? '#fbbf24' : '#7dd3fc' }}>
          <div>
            {running
              ? `Evaluating truncated t0 & t0+72h (1 object/call): ${progress.done} / ${progress.total}`
              : `Completed ${evaluated.length}/${progress.total}`}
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
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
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
                Variant A: First Alert (t0, 1 det)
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
                Variant B: First 3 Days (t0 + 72h)
              </button>
            </div>

            <div style={{ fontSize: 11, fontFamily: 'monospace', color: '#cbd5e1' }}>
              Transient Triage (SN = positive, AGN/CV/Bogus/Asteroid = reject): Precision{' '}
              <strong style={{ color: '#34d399' }}>{activeMetrics.precisionPct ?? 'n/a'}%</strong> · Recall{' '}
              <strong style={{ color: '#38bdf8' }}>{activeMetrics.recallPct ?? 'n/a'}%</strong> (TP={activeMetrics.tp}, FP={activeMetrics.fp}, FN={activeMetrics.fn}, TN={activeMetrics.tn})
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 8 }}>
            {(['SN', 'AGN', 'CV_STAR', 'BOGUS_ARTIFACT', 'ASTEROID'] as const).map((cls) => {
              const b = activeMetrics.byClass[cls]
              if (b.n === 0) return null
              const isSn = cls === 'SN'
              return (
                <div key={cls} style={{ borderRadius: 12, background: '#040711', border: '1px solid #1e293b', padding: 10, fontSize: 11 }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8' }}>{CLASS_TITLES[cls]} (n={b.n})</div>
                  <div style={{ marginTop: 4, fontSize: 15, fontWeight: 800, color: isSn ? '#34d399' : '#fbbf24' }}>
                    {isSn ? `${b.triagedPositive}/${b.n} Survived Triage` : `${b.rejected}/${b.n} Correctly Rejected`}
                  </div>
                  <div style={{ marginTop: 3, fontSize: 10, fontFamily: 'monospace', color: '#94a3b8' }}>
                    SIMBAD type match: {b.simbadTypeMatch} · other: {b.simbadOtherMatch} · Gaia ok: {b.gaiaOk}/{b.n} · SkyBoT ok: {b.skybotOk}/{b.n}
                  </div>
                </div>
              )
            })}
          </div>

          {(visionEntries.length > 0 || visionNotice) && (
            <div style={{ borderRadius: 12, background: '#040814', border: '1px solid rgba(52, 211, 153, 0.35)', padding: 12, fontSize: 11 }}>
              <div style={{ fontWeight: 800, color: '#6ee7b7', marginBottom: 4 }}>
                Multimodal Vision Stamp Experiment (Science / Template / Difference Cutouts)
              </div>
              {visionNotice && <div style={{ color: '#fbbf24', marginBottom: 4 }}>{visionNotice}</div>}
              <div style={{ color: '#cbd5e1' }}>
                Completed: <strong>{visionCompleted.length}/{visionEntries.length}</strong> · Accuracy vs Cohort Labels:{' '}
                <strong>
                  {visionCompleted.length > 0 ? `${Math.round((visionCorrect / visionCompleted.length) * 100)}% (${visionCorrect}/${visionCompleted.length})` : 'n/a'}
                </strong>{' '}
                · Tokens: <strong>{visionTokens.toLocaleString()}</strong> · Est. Paid Cost:{' '}
                <strong>${visionPaidCost.toFixed(6)}</strong> ($0.00 actual on free tier)
              </div>
            </div>
          )}

          <div style={{ overflowX: 'auto', maxHeight: 420 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #1e293b', color: '#94a3b8', fontFamily: 'monospace', fontSize: 10 }}>
                  <th style={{ padding: '6px 8px' }}>Object</th>
                  <th style={{ padding: '6px 8px' }}>Label &amp; Source</th>
                  <th style={{ padding: '6px 8px' }}>Window Dets / RB</th>
                  <th style={{ padding: '6px 8px' }}>SIMBAD (3″ &amp; otype)</th>
                  <th style={{ padding: '6px 8px' }}>Gaia DR3 (3″)</th>
                  <th style={{ padding: '6px 8px' }}>SkyBoT / MPC</th>
                  <th style={{ padding: '6px 8px' }}>Decision</th>
                  <th style={{ padding: '6px 8px' }}>Vision</th>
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
                  const simError = sim.status === 'not_run' ? sim.rawSummary : null
                  const gaiaError = gaia.status === 'not_run' ? gaia.rawSummary : null
                  const skyError = sky.status === 'not_run' ? sky.rawSummary : null
                  const drbVal = v.candidate.ztfMetrics?.medianDrb
                  const rbVal = v.candidate.ztfMetrics?.medianRb
                  const shownRb =
                    drbVal !== null && drbVal !== undefined && drbVal > 0
                      ? `DRB ${drbVal.toFixed(2)}`
                      : `RB ${rbVal?.toFixed(2) ?? 'n/a'}`

                  return (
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
                        {v.truncatedDetections}/{v.totalDetectionsAvailable} · {shownRb}
                      </td>
                      <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>
                        <span style={{ color: v.simbadTypeMatch === 'type_match' ? '#34d399' : v.simbadTypeMatch === 'other_match' ? '#38bdf8' : sim.status === 'not_run' ? '#fbbf24' : '#94a3b8' }}>
                          {sim.status === 'match'
                            ? `${sim.matches[0]?.mainId} [${v.simbadMatchedOtype}] (${v.simbadTypeMatch})`
                            : sim.status}
                        </span>
                        {simError && <div style={{ fontSize: 9, color: '#fda4af' }}>{simError}</div>}
                      </td>
                      <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>
                        <span style={{ color: gaia.status === 'match' ? '#34d399' : gaia.status === 'not_run' ? '#fbbf24' : '#94a3b8' }}>
                          {gaia.status === 'match' ? `${gaia.matchCount} star` : gaia.status}
                        </span>
                        {gaiaError && <div style={{ fontSize: 9, color: '#fda4af' }}>{gaiaError}</div>}
                      </td>
                      <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>
                        <span>
                          {ssDist !== null && ssDist !== undefined ? `MPC ${ssDist}"` : 'MPC none'} · {sky.status === 'match' ? sky.matches[0]?.name : sky.status}
                        </span>
                        {skyError && <div style={{ fontSize: 9, color: '#fda4af' }}>{skyError}</div>}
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
                            : visRes.status
                          : '—'}
                      </td>
                    </tr>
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
