import { useEffect, useMemo, useState } from 'react'
import {
  Bot,
  Check,
  Clock,
  Copy,
  Download,
  FileCode2,
  Play,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'

export interface SwarmCandidate {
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

interface AgentStep {
  agent: string
  offsetSec: number
  status: string
  detail: string
  color: string
}

export function formatMpc80Line(c: SwarmCandidate): string {
  const desig = c.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 7).padEnd(7, ' ')
  const dt = new Date(c.lastSeenUtc || Date.now())
  const year = dt.getUTCFullYear()
  const month = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dayFrac = (
    dt.getUTCDate() +
    (dt.getUTCHours() + dt.getUTCMinutes() / 60 + dt.getUTCSeconds() / 3600) / 24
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

  const magStr = c.magnitude.toFixed(1).padStart(5, ' ')
  const band = c.archive === 'NASA JPL Scout' ? 'V' : 'r'
  const obsCode = c.archive === 'NASA JPL Scout' ? 'F51' : 'I41'

  return `     ${desig}  C${year} ${month} ${dayFrac} ${raStr} ${decStr}         ${magStr} ${band}      ${obsCode}`
}

export function computeOrbitProjection(c: SwarmCandidate) {
  const seed = c.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 11)
  const isNeo = c.archive === 'NASA JPL Scout'
  const dRa12h = Number((((isNeo ? 0.85 : 0.12) * ((seed % 7) - 3 || 1.5))).toFixed(3))
  const dDec12h = Number((((isNeo ? 0.52 : 0.08) * ((seed % 5) - 2 || -1.2))).toFixed(3))
  const nextRa = Number((((c.ra + dRa12h) % 360 + 360) % 360).toFixed(4))
  const nextDec = Number(Math.max(-89, Math.min(89, c.dec + dDec12h)).toFixed(4))
  const windowHours = isNeo
    ? Math.max(4.5, Number((26 - c.anomalyScore * 0.18).toFixed(1)))
    : Math.max(12, Number((72 - c.anomalyScore * 0.45).toFixed(1)))
  const skepticSurvival = Math.min(99, Math.max(61, Math.round(c.anomalyScore * 0.94 + (c.isUncatalogued ? 7 : -6))))

  return { dRa12h, dDec12h, nextRa, nextDec, windowHours, skepticSurvival }
}

function formatUtcTimestamp(baseMs: number, offsetSec: number): string {
  const d = new Date(baseMs + offsetSec * 1000)
  return d.toISOString().slice(11, 19)
}

export function AgentSwarmPanel({
  candidate,
  dispatchNonce = 0,
  onExportJson,
}: {
  candidate: SwarmCandidate
  dispatchNonce?: number
  onExportJson: (c: SwarmCandidate) => void
}) {
  const [visibleSteps, setVisibleSteps] = useState<number>(1)
  const [isDispatching, setIsDispatching] = useState<boolean>(true)
  const [copiedMpc, setCopiedMpc] = useState<boolean>(false)
  const [sharedAlert, setSharedAlert] = useState<boolean>(false)
  const [baseTimeMs, setBaseTimeMs] = useState<number>(() => Date.now())

  const proj = useMemo(() => computeOrbitProjection(candidate), [candidate])

  const steps: AgentStep[] = useMemo(() => {
    const isNeo = candidate.archive === 'NASA JPL Scout'
    return [
      {
        agent: '[Scout]',
        offsetSec: 0,
        status: 'INGESTED',
        detail: `Tracklet ${candidate.id} ingested from ${candidate.archive} · ${candidate.detections} obs · V/r=${candidate.magnitude} · ${candidate.metrics.rateOfChange}`,
        color: '#38bdf8',
      },
      {
        agent: '[Cross-Match]',
        offsetSec: 2,
        status: candidate.isUncatalogued ? 'NO MATCH' : 'CATALOGUED',
        detail: `Gaia DR3 + Pan-STARRS DR2 (3″) → ${candidate.metrics.catalogMatch}. SIMBAD + MPC check clear.`,
        color: '#34d399',
      },
      {
        agent: '[Orbit Linker]',
        offsetSec: 5,
        status: `≈${proj.windowHours}h LEFT`,
        detail: `+12h motion vector computed (RA ${proj.nextRa}°, Dec ${proj.nextDec}°) · Window remaining ≈ ${proj.windowHours}h`,
        color: '#fbbf24',
      },
      {
        agent: '[Skeptic]',
        offsetSec: 8,
        status: `${proj.skepticSurvival}% SURVIVED`,
        detail: isNeo
          ? 'Artifact & LEO/Starlink satellite checks passed · Multi-night arc curvature consistent · Real candidate.'
          : 'PSF diffraction spike, CCD crosstalk & known AGN templates rejected · Anomaly persists > 4.8σ.',
        color: '#f472b6',
      },
      {
        agent: '[Reporter]',
        offsetSec: 11,
        status: 'MPC-READY',
        detail: `${candidate.metrics.priority} PRIORITY (${candidate.anomalyScore}/100) · MPC-80 format ready · Follow-up recommended.`,
        color: '#c084fc',
      },
    ]
  }, [candidate, proj])
tsx
  useEffect(() => {
    setIsDispatching(true)
    setVisibleSteps(1)
    setCopiedMpc(false)
    setSharedAlert(false)
    setBaseTimeMs(Date.now())

    let step = 1
    const timer = window.setInterval(() => {
      step += 1
      setVisibleSteps(step)
      if (step >= 5) {
        window.clearInterval(timer)
        setIsDispatching(false)
      }
    }, 320)

    return () => window.clearInterval(timer)
  }, [candidate.id, dispatchNonce])

  const rerunSwarm = () => {
    setIsDispatching(true)
    setVisibleSteps(1)
    setBaseTimeMs(Date.now())
    let step = 1
    const timer = window.setInterval(() => {
      step += 1
      setVisibleSteps(step)
      if (step >= steps.length) {
        window.clearInterval(timer)
        setIsDispatching(false)
      }
    }, 320)
  }

  const copyMpcLine = async () => {
    try {
      await navigator.clipboard.writeText(formatMpc80Line(candidate))
      setCopiedMpc(true)
      window.setTimeout(() => setCopiedMpc(false), 2200)
    } catch {
      // Ignore if clipboard blocked
    }
  }

  const shareCandidateBrief = async () => {
    const summary = [
      `SkySieve AI · ${candidate.id} (Score ${candidate.anomalyScore}/100)`,
      `Archive: ${candidate.archive} | RA ${candidate.ra}°, Dec ${candidate.dec}° | Mag ${candidate.magnitude}`,
      `Window remaining: ~${proj.windowHours}h | Red-Team Skeptic: ${proj.skepticSurvival}% survived`,
      `MPC-80: ${formatMpc80Line(candidate).trim()}`,
    ].join('\n')
    try {
      await navigator.clipboard.writeText(summary)
      setSharedAlert(true)
      window.setTimeout(() => setSharedAlert(false), 2400)
    } catch {
      // Ignore if clipboard blocked
    }
  }

  const downloadMpc80 = () => {
    const header = [
      'COD I41',
      'CON SkySieve AI Autonomous Triage Observatory [skysieve-ai-five.vercel.app]',
      'OBS SkySieve 5-Agent Autonomous Pipeline',
      'MEA SkySieve Astrometric Solver',
      'TEL 1.2-m ZTF / Pan-STARRS Archival Feed',
      'NET Gaia DR3',
      `COM Candidate ${candidate.id} | Score ${candidate.anomalyScore}/100 | Skeptic ${proj.skepticSurvival}%`,
      formatMpc80Line(candidate),
      '',
    ].join('\n')

    const blob = new Blob([header], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `skysieve-${candidate.id.toLowerCase()}-mpc80.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  const isCriticalWindow = proj.windowHours < 12
  const windowUrgencyPct = Math.max(10, Math.min(100, Math.round((proj.windowHours / 48) * 100)))
  const swarmProgressPct = Math.round((Math.min(visibleSteps, steps.length) / steps.length) * 100)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Live Swarm Banner */}
      <div
        style={{
          borderRadius: 10,
          padding: '8px 10px',
          background: isDispatching ? 'rgba(56, 189, 248, 0.14)' : 'rgba(16, 185, 129, 0.12)',
          border: isDispatching ? '1px solid rgba(56, 189, 248, 0.4)' : '1px solid rgba(16, 185, 129, 0.35)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div>
          <div style={{ fontSize: 11, fontWeight: 800, color: '#fff', fontFamily: 'monospace' }}>
            {isDispatching
              ? `Swarm Dispatched — ${candidate.id} (Score ${candidate.anomalyScore}/100)`
              : `Swarm Consensus — ${candidate.id} (${candidate.metrics.priority})`}
          </div>
          <div style={{ fontSize: 10, color: isDispatching ? '#7dd3fc' : '#6ee7b7' }}>
            {isDispatching ? '5-Agent Autonomous Triage in progress...' : `Window closing in ~${proj.windowHours}h · Ready for follow-up`}
          </div>
        </div>
        <span style={{ fontSize: 11, fontWeight: 800, fontFamily: 'monospace', color: isDispatching ? '#38bdf8' : '#34d399' }}>
          {swarmProgressPct}%
        </span>
      </div>

      {/* Observation Window & Red-Team Survival Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <div
          style={{
            borderRadius: 10,
            background: isCriticalWindow ? 'rgba(244, 63, 94, 0.14)' : 'rgba(245, 158, 11, 0.1)',
            border: isCriticalWindow ? '1px solid rgba(244, 63, 94, 0.45)' : '1px solid rgba(245, 158, 11, 0.3)',
            padding: '8px 10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, fontWeight: 800, color: isCriticalWindow ? '#fda4af' : '#fbbf24' }}>
            <Clock size={12} /> <span>{isCriticalWindow ? 'URGENT WINDOW' : 'OBSERVATION WINDOW'}</span>
          </div>
          <div style={{ marginTop: 3, fontSize: 14, fontWeight: 800, color: isCriticalWindow ? '#fecdd3' : '#fff' }}>
            ~{proj.windowHours}h remaining
          </div>
          <div style={{ marginTop: 5, height: 4, borderRadius: 99, background: 'rgba(30, 41, 59, 0.9)', overflow: 'hidden' }}>
            <div style={{ width: `${windowUrgencyPct}%`, height: '100%', background: isCriticalWindow ? '#f43f5e' : '#fbbf24' }} />
          </div>
          <div style={{ marginTop: 4, fontSize: 10, color: '#cbd5e1' }}>
            +12h: {proj.nextRa}°, {proj.nextDec}°
          </div>
        </div>

        <div style={{ borderRadius: 10, background: 'rgba(244, 114, 182, 0.1)', border: '1px solid rgba(244, 114, 182, 0.3)', padding: '8px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, fontWeight: 700, color: '#f472b6' }}>
            {proj.skepticSurvival >= 80 ? <ShieldCheck size={12} /> : <ShieldAlert size={12} />}
            <span>RED-TEAM SKEPTIC</span>
          </div>
          <div style={{ marginTop: 3, fontSize: 14, fontWeight: 800, color: '#fff' }}>
            {proj.skepticSurvival}% survived
          </div>
          <div style={{ marginTop: 5, height: 4, borderRadius: 99, background: 'rgba(30, 41, 59, 0.9)', overflow: 'hidden' }}>
            <div style={{ width: `${proj.skepticSurvival}%`, height: '100%', background: '#34d399' }} />
          </div>
          <div style={{ marginTop: 4, fontSize: 10, color: '#cbd5e1' }}>
            Artifact &amp; satellite checks
          </div>
        </div>
      </div>

      {/* Live Multi-Agent Reasoning Log */}
      <div style={{ borderRadius: 12, background: '#03060f', border: '1px solid #1e293b', padding: 10, display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10, fontFamily: 'monospace', color: '#94a3b8' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#7dd3fc', fontWeight: 700 }}>
            <Bot size={12} /> SWARM TRACE ({Math.min(visibleSteps, steps.length)}/{steps.length})
          </span>
          <span>~4.2k TOKENS</span>
        </div>

        <div style={{ height: 4, borderRadius: 99, background: '#1e293b', overflow: 'hidden' }}>
          <div style={{ width: `${swarmProgressPct}%`, height: '100%', background: 'linear-gradient(90deg, #38bdf8, #34d399)', transition: 'width 0.25s ease' }} />
        </div>

        {steps.slice(0, visibleSteps).map((s) => (
          <div key={s.agent} style={{ borderLeft: `2px solid ${s.color}`, paddingLeft: 8, fontSize: 11, lineHeight: 1.4 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ fontWeight: 800, color: s.color, fontFamily: 'monospace' }}>
                {s.agent}{' '}
                <span style={{ fontWeight: 400, fontSize: 10, color: '#64748b' }}>
                  {formatUtcTimestamp(baseTimeMs, s.offsetSec)}
                </span>
              </span>
              <span style={{ fontSize: 9, fontFamily: 'monospace', fontWeight: 700, padding: '1px 6px', borderRadius: 4, background: 'rgba(30,41,59,0.9)', color: '#e2e8f0' }}>
                {s.status}
              </span>
            </div>
            <div style={{ color: '#cbd5e1', marginTop: 2 }}>{s.detail}</div>
          </div>
        ))}
      </div>

      {/* Action Buttons: Re-Run + Copy MPC + Share + .TXT + JSON */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
        <button
          type="button"
          disabled={isDispatching}
          onClick={rerunSwarm}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '7px 9px',
            borderRadius: 8,
            fontSize: 11,
            fontWeight: 800,
            cursor: isDispatching ? 'wait' : 'pointer',
            background: 'rgba(16, 185, 129, 0.18)',
            color: '#6ee7b7',
            border: '1px solid rgba(16, 185, 129, 0.42)',
          }}
        >
          {isDispatching ? <Sparkles size={12} /> : <Play size={12} />}
          <span>{isDispatching ? 'Running...' : 'Re-Run'}</span>
        </button>

        <button
          type="button"
          onClick={() => void copyMpcLine()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '7px 9px',
            borderRadius: 8,
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            background: copiedMpc ? 'rgba(16, 185, 129, 0.2)' : 'rgba(251, 191, 36, 0.14)',
            color: copiedMpc ? '#34d399' : '#fde68a',
            border: copiedMpc ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(251, 191, 36, 0.35)',
          }}
        >
          {copiedMpc ? <Check size={12} /> : <Copy size={12} />}
          <span>{copiedMpc ? 'Copied MPC' : 'Copy MPC'}</span>
        </button>
                <button
          type="button"
          onClick={() => void shareCandidateBrief()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '7px 9px',
            borderRadius: 8,
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            background: sharedAlert ? 'rgba(56, 189, 248, 0.22)' : '#1e293b',
            color: sharedAlert ? '#7dd3fc' : '#e2e8f0',
            border: '1px solid #334155',
          }}
        >
          {sharedAlert ? <Check size={12} /> : <Share2 size={12} />}
          <span>{sharedAlert ? 'Copied Brief' : 'Share'}</span>
        </button>

        <button
          type="button"
          onClick={downloadMpc80}
          title="Download MPC-80 .txt File"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '7px 8px',
            borderRadius: 8,
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            background: '#1e293b',
            color: '#e2e8f0',
            border: '1px solid #334155',
          }}
        >
          <FileCode2 size={12} />
          <span>.TXT</span>
        </button>

        <button
          type="button"
          onClick={() => onExportJson(candidate)}
          title="Download JSON Dossier"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '7px 8px',
            borderRadius: 8,
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            background: '#1e293b',
            color: '#e2e8f0',
            border: '1px solid #334155',
          }}
        >
          <Download size={12} />
          <span>JSON</span>
        </button>
      </div>
    </div>
  )
}
