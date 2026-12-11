import { useState } from 'react'
import { Download, ExternalLink, FlaskConical, Loader2, Play, Sparkles } from 'lucide-react'
import type { ExplainResponse, SkyCandidate } from '../../api/_lib/types'
import { computeVisibilityReport, type ObserverLocation } from '../lib/astronomy'

interface BacktestItem {
  groundTruthGroup: string
  candidate: SkyCandidate
}

interface CohortApiResponse {
  ok: boolean
  testedAtUtc: string
  cohortsQueried: Array<{ label: string; url: string }>
  items: BacktestItem[]
  error?: string
}

interface BacktestSummary {
  totalObjects: number
  snePassedRbAndDet: number
  sneTotal: number
  knownMatchedInSimbadOrGaia: number
  knownStarOrAgnTotal: number
  asteroidFlaggedOrSso: number
  asteroidTotal: number
}

interface BacktestView {
  testedAtUtc: string
  cohortsQueried: Array<{ label: string; url: string }>
  summary: BacktestSummary
  items: BacktestItem[]
}

function buildSummary(items: BacktestItem[]): BacktestSummary {
  const knownStarOrAgn = items.filter(
    (i) => i.groundTruthGroup === 'AGN (Known Extragalactic)' || i.groundTruthGroup === 'CV/Nova (Known Star)',
  )
  const knownMatchedInSimbadOrGaia = knownStarOrAgn.filter(
    (i) => i.candidate.crossMatch.simbad.status === 'match' || i.candidate.crossMatch.gaia.status === 'match',
  ).length
  const sneItems = items.filter((i) => i.groundTruthGroup === 'SNIa (Transient)')
  const snePassedRbAndDet = sneItems.filter((i) => {
    const detRule = i.candidate.skeptic.rules.find((r) => r.id === 'detection_count')
    const rbRule = i.candidate.skeptic.rules.find((r) => r.id === 'real_bogus_score')
    return detRule?.status === 'PASS' && rbRule?.status === 'PASS'
  }).length
  const asteroidItems = items.filter((i) => i.groundTruthGroup === 'Asteroid (Solar System)')
  const asteroidFlaggedOrSso = asteroidItems.filter((i) => {
    const ssoRule = i.candidate.skeptic.rules.find((r) => r.id === 'solar_system_match')
    const detRule = i.candidate.skeptic.rules.find((r) => r.id === 'detection_count')
    return ssoRule?.status === 'FLAG' || detRule?.status === 'FLAG'
  }).length

  return {
    totalObjects: items.length,
    snePassedRbAndDet,
    sneTotal: sneItems.length,
    knownMatchedInSimbadOrGaia,
    knownStarOrAgnTotal: knownStarOrAgn.length,
    asteroidFlaggedOrSso,
    asteroidTotal: asteroidItems.length,
  }
}

export function ArchivalBacktestPanel({
  observer,
  onUsageLogged,
}: {
  observer: ObserverLocation
  onUsageLogged: (resp: ExplainResponse) => void
}) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BacktestView | null>(null)
  const [llmRunning, setLlmRunning] = useState(false)
  const [llmProgress, setLlmProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 })
  const [llmResults, setLlmResults] = useState<Record<string, ExplainResponse>>({})

  const runBacktest = async () => {
    setLoading(true)
    setError(null)
    setLlmResults({})
    try {
      const cohorts = ['snia', 'agn', 'cv', 'asteroid'] as const
      const responses = await Promise.all(
        cohorts.map(async (c) => {
          const res = await fetch(`/api/backtest?cohort=${c}`)
          if (!res.ok) {
            const txt = await res.text()
            throw new Error(`Cohort ${c} HTTP ${res.status}: ${txt.slice(0, 120)}`)
          }
          return (await res.json()) as CohortApiResponse
        }),
      )

      const seen = new Set<string>()
      const mergedItems: BacktestItem[] = []
      const mergedCohorts: Array<{ label: string; url: string }> = []
      for (const r of responses) {
        if (!r.ok) continue
        mergedCohorts.push(...(r.cohortsQueried ?? []))
        for (const it of r.items ?? []) {
          if (seen.has(it.candidate.id)) continue
          seen.add(it.candidate.id)
          mergedItems.push(it)
        }
      }

      if (mergedItems.length === 0) {
        setError('No archival objects returned from ALeRCE.')
        return
      }

      setResult({
        testedAtUtc: new Date().toISOString(),
        cohortsQueried: mergedCohorts,
        summary: buildSummary(mergedItems),
        items: mergedItems,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error running backtest')
    } finally {
      setLoading(false)
    }
  }

  const runGeminiBatch = async () => {
    if (!result || result.items.length === 0) return
    setLlmRunning(true)
    const items = result.items
    let doneCount = 0
    setLlmProgress({ done: 0, total: items.length })

    for (const { candidate } of items) {
      const vis = computeVisibilityReport(candidate.ra, candidate.dec, candidate.motion, observer)
      try {
        const res = await fetch('/api/explain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            candidate,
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
          setLlmResults((prev) => ({ ...prev, [candidate.id]: json }))
          if (json.llmStatus === 'completed') {
            onUsageLogged(json)
          }
        }
      } catch {
        // Ignore single failure
      } finally {
        doneCount += 1
        setLlmProgress({ done: doneCount, total: items.length })
      }
      if (doneCount < items.length) {
        await new Promise((r) => window.setTimeout(r, 2000))
      }
    }
    setLlmRunning(false)
  }

  const exportBacktestJson = () => {
    if (!result) return
    const payload = {
      benchmark: 'SkySieve AI Historical ZTF / ALeRCE Validation',
      exportedAtUtc: new Date().toISOString(),
      summary: result.summary,
      cohortsQueried: result.cohortsQueried,
      items: result.items.map((it) => ({
        ...it,
        llmExplain: llmResults[it.candidate.id] ?? null,
      })),
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `skysieve-archival-backtest-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const explainedValues = Object.values(llmResults).filter((r) => r.llmStatus === 'completed')
  const failedLlmCount = Object.values(llmResults).filter((r) => r.llmStatus === 'error').length
  const batchTokens = explainedValues.reduce((s, r) => s + r.usage.totalTokens, 0)
  const batchCostUsd = explainedValues.reduce((s, r) => s + r.usage.measuredCostUsd, 0)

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
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#d8b4fe' }}>
            <FlaskConical size={15} />
            <span>Archival Backtest · 12 Real Historical ZTF Objects (Ground-Truth Validation)</span>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: '#94a3b8' }}>
            Fetches 3 SNIa, 3 AGN, 3 CV/Nova, and 3 Asteroid alerts directly from ALeRCE archives and evaluates SIMBAD, Gaia DR3, SkyBoT, and Skeptic rules live.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            disabled={loading}
            onClick={() => void runBacktest()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 13px',
              borderRadius: 9,
              fontSize: 11,
              fontWeight: 800,
              cursor: loading ? 'wait' : 'pointer',
              background: 'rgba(192, 132, 252, 0.2)',
              color: '#e9d5ff',
              border: '1px solid rgba(192, 132, 252, 0.45)',
            }}
          >
            {loading ? <Loader2 size={13} /> : <Play size={13} />}
            <span>{loading ? 'Running 4 Historical Cohorts...' : 'Run Archival Backtest (12 Objects)'}</span>
          </button>

          {result && (
            <>
              <button
                type="button"
                disabled={llmRunning}
                onClick={() => void runGeminiBatch()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '8px 12px',
                  borderRadius: 9,
                  fontSize: 11,
                  fontWeight: 800,
                  cursor: llmRunning ? 'wait' : 'pointer',
                  background: 'rgba(52, 211, 153, 0.18)',
                  color: '#6ee7b7',
                  border: '1px solid rgba(52, 211, 153, 0.4)',
                }}
              >
                {llmRunning ? <Loader2 size={13} /> : <Sparkles size={13} />}
                <span>
                  {llmRunning
                    ? `Explaining ${llmProgress.done}/${llmProgress.total}...`
                    : `Explain All ${result.items.length} with Gemini`}
                </span>
              </button>

              <button
                type="button"
                onClick={exportBacktestJson}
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
                <span>Export Backtest JSON</span>
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div style={{ borderRadius: 10, padding: '10px 12px', background: 'rgba(244, 63, 94, 0.14)', border: '1px solid rgba(244, 63, 94, 0.4)', color: '#fecdd3', fontSize: 12 }}>
          <strong>Backtest error:</strong> {error}
        </div>
      )}

      {result && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
            <div style={{ borderRadius: 12, background: '#040711', border: '1px solid #1e293b', padding: 12 }}>
              <div style={{ fontSize: 10, color: '#94a3b8' }}>CONFIRMED SNIa (DET + RB PASS)</div>
              <div style={{ marginTop: 4, fontSize: 20, fontWeight: 800, color: '#34d399' }}>
                {result.summary.snePassedRbAndDet} / {result.summary.sneTotal}
              </div>
            </div>
            <div style={{ borderRadius: 12, background: '#040711', border: '1px solid #1e293b', padding: 12 }}>
              <div style={{ fontSize: 10, color: '#94a3b8' }}>KNOWN AGN + CV MATCHED (SIMBAD/GAIA)</div>
              <div style={{ marginTop: 4, fontSize: 20, fontWeight: 800, color: '#38bdf8' }}>
                {result.summary.knownMatchedInSimbadOrGaia} / {result.summary.knownStarOrAgnTotal}
              </div>
            </div>
            <div style={{ borderRadius: 12, background: '#040711', border: '1px solid #1e293b', padding: 12 }}>
              <div style={{ fontSize: 10, color: '#94a3b8' }}>ASTEROIDS FLAGGED (SSO OR 1-EPOCH)</div>
              <div style={{ marginTop: 4, fontSize: 20, fontWeight: 800, color: '#fbbf24' }}>
                {result.summary.asteroidFlaggedOrSso} / {result.summary.asteroidTotal}
              </div>
            </div>
            <div style={{ borderRadius: 12, background: '#040711', border: '1px solid #1e293b', padding: 12 }}>
              <div style={{ fontSize: 10, color: '#94a3b8' }}>BACKTEST LLM COST (n = {explainedValues.length})</div>
              <div style={{ marginTop: 4, fontSize: 18, fontWeight: 800, color: '#c084fc' }}>
                {explainedValues.length > 0 ? `${batchTokens.toLocaleString()} tok · $${batchCostUsd.toFixed(5)}` : 'Not run yet'}
              </div>
              {failedLlmCount > 0 && (
                <div style={{ fontSize: 10, color: '#fbbf24', marginTop: 2 }}>
                  {failedLlmCount} skipped due to Gemini free-tier quota/rate limit (429)
                </div>
              )}
            </div>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #1e293b', color: '#94a3b8', fontFamily: 'monospace', fontSize: 10 }}>
                  <th style={{ padding: '7px 8px' }}>Object</th>
                  <th style={{ padding: '7px 8px' }}>Ground Truth</th>
                  <th style={{ padding: '7px 8px' }}>Dets / DRB</th>
                  <th style={{ padding: '7px 8px' }}>SIMBAD (3″)</th>
                  <th style={{ padding: '7px 8px' }}>Gaia DR3 (3″)</th>
                  <th style={{ padding: '7px 8px' }}>SSO (MPC / SkyBoT)</th>
                  <th style={{ padding: '7px 8px' }}>Heuristic</th>
                  <th style={{ padding: '7px 8px' }}>Rules (P/F/NR)</th>
                </tr>
              </thead>
              <tbody>
                {result.items.map(({ groundTruthGroup, candidate }) => {
                  const sim = candidate.crossMatch.simbad
                  const gaia = candidate.crossMatch.gaia
                  const sky = candidate.crossMatch.skybot
                  const ssDist = candidate.ztfMetrics?.ssDistArcsec
                  const llm = llmResults[candidate.id]
                  return (
                    <tr key={candidate.id} style={{ borderBottom: '1px solid rgba(30,41,59,0.65)', color: '#e2e8f0' }}>
                      <td style={{ padding: '7px 8px', fontFamily: 'monospace', fontWeight: 700 }}>
                        <a href={candidate.evidence.explorerUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#38bdf8', display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}>
                          {candidate.id} <ExternalLink size={10} />
                        </a>
                      </td>
                      <td style={{ padding: '7px 8px' }}>{groundTruthGroup}</td>
                      <td style={{ padding: '7px 8px', fontFamily: 'monospace' }}>
                        {candidate.detections} / {candidate.ztfMetrics?.medianDrb?.toFixed(2) ?? 'n/a'}
                      </td>
                      <td style={{ padding: '7px 8px', fontFamily: 'monospace', color: sim.status === 'match' ? '#34d399' : sim.status === 'not_run' ? '#fbbf24' : '#94a3b8' }}>
                        {sim.status === 'match' ? sim.matches[0]?.mainId || 'match' : sim.status}
                      </td>
                      <td style={{ padding: '7px 8px', fontFamily: 'monospace', color: gaia.status === 'match' ? '#34d399' : gaia.status === 'not_run' ? '#fbbf24' : '#94a3b8' }}>
                        {gaia.status === 'match' ? `${gaia.matchCount} star` : gaia.status}
                      </td>
                      <td style={{ padding: '7px 8px', fontFamily: 'monospace', color: ssDist !== null && ssDist !== undefined ? '#fbbf24' : sky.status === 'match' ? '#fbbf24' : '#94a3b8' }}>
                        {ssDist !== null && ssDist !== undefined
                          ? `MPC ${ssDist}" (${candidate.ztfMetrics?.ssName ?? 'SSO'})`
                          : sky.status === 'match'
                            ? `SkyBoT: ${sky.matches[0]?.name}`
                            : `SkyBoT: ${sky.status}`}
                      </td>
                      <td style={{ padding: '7px 8px', fontFamily: 'monospace' }}>{candidate.skeptic.heuristicScore}/100</td>
                      <td style={{ padding: '7px 8px', fontFamily: 'monospace' }}>
                        {candidate.skeptic.passedCount}P/{candidate.skeptic.flaggedCount}F/{candidate.skeptic.notRunCount}NR
                        {llm?.llmStatus === 'completed' ? ` · ${llm.usage.totalTokens}t` : llm?.llmStatus === 'error' ? ' · 429' : ''}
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
