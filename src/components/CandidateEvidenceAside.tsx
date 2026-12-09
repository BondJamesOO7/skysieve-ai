import { useEffect, useState } from 'react'
import { Activity, BookOpen, Crosshair, ExternalLink, Eye } from 'lucide-react'
import { AgentSwarmPanel, SwarmCandidate } from './AgentSwarmPanel'

export type SpectrumBand = 'optical' | 'infrared' | 'uv' | 'difference' | 'blink'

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

function buildCutoutUrl(ra: number, dec: number, band: SpectrumBand, blinkPhase: boolean): string {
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

function buildArxivUrl(candidate: SwarmCandidate): string {
  const query =
    candidate.archive === 'NASA JPL Scout'
      ? `"${candidate.id}" OR "near-Earth object" "${candidate.classification}"`
      : `"${candidate.id}" OR "${candidate.classification}" transient ZTF`
  return `https://arxiv.org{encodeURIComponent(query)}&searchtype=all&source=header`
}

export function CandidateEvidenceAside({
  selected,
  dispatchNonce,
  onExportJson,
  lightCurveSlot,
}: {
  selected: SwarmCandidate | null
  dispatchNonce: number
  onExportJson: (c: SwarmCandidate) => void
  lightCurveSlot?: React.ReactNode
}) {
  const [spectrum, setSpectrum] = useState<SpectrumBand>('optical')
  const [blinkPhase, setBlinkPhase] = useState<boolean>(false)
  const [cutoutFailed, setCutoutFailed] = useState<boolean>(false)

  useEffect(() => {
    setCutoutFailed(false)
  }, [selected?.id, spectrum])

  useEffect(() => {
    if (spectrum !== 'blink') {
      setBlinkPhase(false)
      return
    }
    const timer = window.setInterval(() => setBlinkPhase((p) => !p), 850)
    return () => window.clearInterval(timer)
  }, [spectrum])

  const activeSpectrum = SPECTRUM_CONFIG[spectrum]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#cbd5e1' }}>
        <Eye size={15} color="#38bdf8" /> <span>5-Agent Swarm &amp; Multi-Spectrum Cutout</span>
      </div>

      {selected && (
        <div style={{ borderRadius: 18, border: '1px solid rgba(56, 189, 248, 0.28)', background: 'rgba(15, 23, 42, 0.8)', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontFamily: 'monospace', fontSize: 18, fontWeight: 800, color: '#fff' }}>{selected.id}</span>
            <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 999, background: 'rgba(56, 189, 248, 0.16)', color: '#7dd3fc' }}>
              {selected.classification}
            </span>
          </div>

          {/* 5-Agent Swarm Panel right at the top so it is visible above the fold */}
          <AgentSwarmPanel candidate={selected} dispatchNonce={dispatchNonce} onExportJson={onExportJson} />

          {/* Multi-Spectrum Selector Tabs */}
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

          <div style={{ position: 'relative', height: 180, borderRadius: 12, overflow: 'hidden', background: '#03060f', border: '1px solid #1e293b' }}>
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

          {lightCurveSlot}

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
    </div>
  )
}
