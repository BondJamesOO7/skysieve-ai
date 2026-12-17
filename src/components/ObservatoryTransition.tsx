import { useCallback, useEffect, useRef } from 'react'
import { useI18n } from './i18n'

const DURATION = 1400
const COVER_AT = 200 // overlay já opaco: pode trocar a rota por baixo

interface Props {
  onDone: () => void
  onCovered?: () => void
}

export default function ObservatoryTransition({ onDone, onCovered }: Props) {
  const { t } = useI18n()
  const cb = useRef({ onDone, onCovered })
  cb.current = { onDone, onCovered }
  const covered = useRef(false)
  const done = useRef(false)

  const cover = useCallback(() => {
    if (covered.current) return
    covered.current = true
    cb.current.onCovered?.()
  }, [])

  const finish = useCallback(() => {
    cover()
    if (done.current) return
    done.current = true
    cb.current.onDone()
  }, [cover])

  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const coverTimer = window.setTimeout(cover, reduce ? 0 : COVER_AT)
    const endTimer = window.setTimeout(finish, reduce ? 150 : DURATION)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(coverTimer)
      window.clearTimeout(endTimer)
      window.removeEventListener('keydown', onKey)
    }
  }, [cover, finish])

  return (
    <div className="ot-root" onClick={finish} role="presentation">
      <style>{CSS}</style>
      <svg className="ot-svg" viewBox="0 0 800 450" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
        <defs>
          <linearGradient id="ot-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#0b1020" />
            <stop offset="1" stopColor="#14223d" />
          </linearGradient>
          <linearGradient id="ot-tail" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="110" y2="-36">
            <stop offset="0" stopColor="#fde68a" />
            <stop offset="0.4" stopColor="#f59e0b" stopOpacity="0.6" />
            <stop offset="1" stopColor="#f59e0b" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="ot-beam" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0" stopColor="#22d3ee" stopOpacity="0.55" />
            <stop offset="1" stopColor="#22d3ee" stopOpacity="0" />
          </linearGradient>
          <clipPath id="ot-dome-clip">
            <path d="M330 300 A70 70 0 0 1 470 300 Z" />
          </clipPath>
        </defs>

        <rect width="800" height="450" fill="url(#ot-sky)" />

        <g fill="#e2e8f0">
          <circle className="ot-star" cx="90" cy="60" r="1.2" />
          <circle className="ot-star ot-d2" cx="210" cy="120" r="1" />
          <circle className="ot-star" cx="320" cy="48" r="1.3" />
          <circle className="ot-star ot-d2" cx="560" cy="90" r="1.1" />
          <circle className="ot-star" cx="690" cy="150" r="1.2" />
          <circle className="ot-star ot-d2" cx="740" cy="52" r="1" />
          <circle className="ot-star" cx="470" cy="150" r="0.9" />
          <circle className="ot-star ot-d2" cx="140" cy="190" r="0.9" />
        </g>

        <g className="ot-meteor">
          <line x1="0" y1="0" x2="110" y2="-36" stroke="url(#ot-tail)" strokeWidth="2.4" strokeLinecap="round" />
          <circle r="2.6" fill="#fde68a" />
          <circle r="6" fill="#f59e0b" opacity="0.25" />
        </g>

        <path d="M0 450 L0 360 L120 320 L220 345 L330 300 L400 300 L470 300 L560 330 L660 290 L800 350 L800 450 Z" fill="#060a14" />
        <path d="M330 300 L400 300 L470 300" stroke="#22d3ee" strokeOpacity="0.35" strokeWidth="1" fill="none" />

        <rect x="330" y="296" width="140" height="14" fill="#060a14" />
        <path d="M330 300 A70 70 0 0 1 470 300 Z" fill="#0a1224" stroke="#22d3ee" strokeOpacity="0.6" strokeWidth="1.5" />
        <g clipPath="url(#ot-dome-clip)">
          <rect className="ot-slit" x="388" y="225" width="24" height="80" fill="#f59e0b" />
        </g>
        <path className="ot-beam" d="M388 232 L412 232 L470 -20 L330 -20 Z" fill="url(#ot-beam)" />
      </svg>

      <button type="button" className="ot-skip" onClick={finish}>
        {t('Skip')} · Esc
      </button>
    </div>
  )
}

const CSS = `
.ot-root{position:fixed;inset:0;z-index:9999;background:#0b1020;cursor:pointer;
  animation:ot-fade ${DURATION}ms linear forwards}
.ot-svg{width:100%;height:100%;display:block}
.ot-star{animation:ot-tw 1.2s ease-in-out infinite alternate}
.ot-d2{animation-delay:.5s}
.ot-slit{transform-box:fill-box;transform-origin:center bottom;transform:scaleX(0);
  animation:ot-slit 700ms cubic-bezier(.22,.8,.3,1) 180ms forwards}
.ot-beam{opacity:0;animation:ot-beam 600ms ease-out 450ms forwards}
.ot-meteor{opacity:0;animation:ot-meteor 650ms linear 350ms forwards}
.ot-skip{position:absolute;right:20px;bottom:18px;background:none;border:1px solid rgba(34,211,238,.35);
  color:#22d3ee;font:500 12px ui-monospace,monospace;padding:6px 10px;border-radius:6px;
  opacity:0;animation:ot-skipin 300ms ease 200ms forwards;cursor:pointer}
.ot-skip:hover,.ot-skip:focus-visible{border-color:#f59e0b;color:#f59e0b;outline:none}
@keyframes ot-fade{0%{opacity:0}12%{opacity:1}78%{opacity:1}100%{opacity:0}}
@keyframes ot-tw{from{opacity:.25}to{opacity:1}}
@keyframes ot-slit{to{transform:scaleX(1)}}
@keyframes ot-beam{to{opacity:.8}}
@keyframes ot-skipin{to{opacity:.8}}
@keyframes ot-meteor{
  0%{opacity:0;transform:translate(700px,30px)}
  12%{opacity:1}
  80%{opacity:1}
  100%{opacity:0;transform:translate(170px,210px)}
}
@media (prefers-reduced-motion:reduce){
  .ot-root,.ot-star,.ot-slit,.ot-beam,.ot-meteor{animation:none}
  .ot-slit{transform:scaleX(1)} .ot-meteor{display:none}
}
`
