import * as Astronomy from 'astronomy-engine'
import type { MotionTelemetry } from '../../api/_lib/types'

export interface ObserverLocation {
  label: string
  latitude: number
  longitude: number
  elevationM: number
  source: 'browser_geolocation' | 'manual' | 'preset_fallback'
}

export const DEFAULT_OBSERVATORY: ObserverLocation = {
  label: 'Cerro Paranal (Manual Fallback)',
  latitude: -24.6275,
  longitude: -70.4044,
  elevationM: 2635,
  source: 'preset_fallback',
}

export interface Plus12hProjection {
  available: boolean
  methodLabel: 'Linear extrapolation' | 'Stationary' | 'Unavailable'
  nextRaDeg: number | null
  nextDecDeg: number | null
  dRaDeg12h: number | null
  dDecDeg12h: number | null
  formulaExplanation: string
}

export interface VisibilityReport {
  computedAtUtc: string
  observer: ObserverLocation
  plus12h: Plus12hProjection
  targetAltNowDeg: number
  targetAzNowDeg: number
  targetAlt12hDeg: number | null
  targetAz12hDeg: number | null
  sunAltNowDeg: number
  twilightState: 'DAYLIGHT' | 'CIVIL TWILIGHT' | 'NAUTICAL TWILIGHT' | 'ASTRONOMICAL NIGHT'
  moonAltNowDeg: number
  moonIlluminationPct: number
  moonPhaseAngleDeg: number
  moonSeparationNowDeg: number
  maxTargetAltNext24hDeg: number
  darkObservableHoursNext24h: number
  bestTimeUtc: string | null
  calculationNotes: string[]
}

function j2000Vector(raDeg: number, decDeg: number, time: Astronomy.AstroTime): Astronomy.Vector {
  const raRad = (raDeg * Math.PI) / 180
  const decRad = (decDeg * Math.PI) / 180
  const cosDec = Math.cos(decRad)
  return new Astronomy.Vector(
    cosDec * Math.cos(raRad),
    cosDec * Math.sin(raRad),
    Math.sin(decRad),
    time,
  )
}

function targetHorizonAt(
  raJ2000Deg: number,
  decJ2000Deg: number,
  date: Date,
  observer: Astronomy.Observer,
) {
  const time = new Astronomy.AstroTime(date)
  const vecEqj = j2000Vector(raJ2000Deg, decJ2000Deg, time)
  const rot = Astronomy.Rotation_EQJ_EQD(time)
  const vecEqd = Astronomy.RotateVector(rot, vecEqj)
  const eqd = Astronomy.EquatorFromVector(vecEqd)
  const hor = Astronomy.Horizon(time, observer, eqd.ra, eqd.dec, 'normal')
  return { altitude: hor.altitude, azimuth: hor.azimuth, eqjVec: vecEqj, time }
}

export function computePlus12hPosition(
  raDeg: number,
  decDeg: number,
  motion: MotionTelemetry,
): Plus12hProjection {
  if (!motion.available || motion.dRaArcsecMin === null || motion.dDecArcsecMin === null) {
    return {
      available: false,
      methodLabel: 'Unavailable',
      nextRaDeg: null,
      nextDecDeg: null,
      dRaDeg12h: null,
      dDecDeg12h: null,
      formulaExplanation: motion.note,
    }
  }

  if (motion.dRaArcsecMin === 0 && motion.dDecArcsecMin === 0) {
    return {
      available: true,
      methodLabel: 'Stationary',
      nextRaDeg: Number(raDeg.toFixed(5)),
      nextDecDeg: Number(decDeg.toFixed(5)),
      dRaDeg12h: 0,
      dDecDeg12h: 0,
      formulaExplanation: 'Stationary transient (dRA = 0"/min, dDec = 0"/min): +12h RA/Dec equals current J2000 coordinates.',
    }
  }

  const dtMin = 12 * 60
  const cosDec = Math.max(0.05, Math.cos((decDeg * Math.PI) / 180))
  const dRaDeg12h = (motion.dRaArcsecMin * dtMin) / (3600 * cosDec)
  const dDecDeg12h = (motion.dDecArcsecMin * dtMin) / 3600

  const nextRaDeg = Number((((raDeg + dRaDeg12h) % 360 + 360) % 360).toFixed(5))
  const nextDecDeg = Number(Math.max(-89.9, Math.min(89.9, decDeg + dDecDeg12h)).toFixed(5))

  return {
    available: true,
    methodLabel: 'Linear extrapolation',
    nextRaDeg,
    nextDecDeg,
    dRaDeg12h: Number(dRaDeg12h.toFixed(4)),
    dDecDeg12h: Number(dDecDeg12h.toFixed(4)),
    formulaExplanation: `Linear extrapolation (no +12h uncertainty propagation): ΔRA = (${motion.dRaArcsecMin}"/min × 720 min) / (3600 × cos(${decDeg.toFixed(2)}°)) = ${dRaDeg12h >= 0 ? '+' : ''}${dRaDeg12h.toFixed(4)}°; ΔDec = (${motion.dDecArcsecMin}"/min × 720 min) / 3600 = ${dDecDeg12h >= 0 ? '+' : ''}${dDecDeg12h.toFixed(4)}°`,
  }
}

export function computeVisibilityReport(
  raDeg: number,
  decDeg: number,
  motion: MotionTelemetry,
  loc: ObserverLocation,
  nowDate = new Date(),
): VisibilityReport {
  const observer = new Astronomy.Observer(loc.latitude, loc.longitude, loc.elevationM)
  const plus12h = computePlus12hPosition(raDeg, decDeg, motion)

  const targetNow = targetHorizonAt(raDeg, decDeg, nowDate, observer)
  const sunEqNow = Astronomy.Equator(Astronomy.Body.Sun, targetNow.time, observer, true, true)
  const sunHorNow = Astronomy.Horizon(targetNow.time, observer, sunEqNow.ra, sunEqNow.dec, 'normal')

  const moonEqNow = Astronomy.Equator(Astronomy.Body.Moon, targetNow.time, observer, true, true)
  const moonHorNow = Astronomy.Horizon(targetNow.time, observer, moonEqNow.ra, moonEqNow.dec, 'normal')
  const moonIllum = Astronomy.Illumination(Astronomy.Body.Moon, targetNow.time)
  const moonGeoVec = Astronomy.GeoVector(Astronomy.Body.Moon, targetNow.time, true)
  const moonSepNow = Astronomy.AngleBetween(targetNow.eqjVec, moonGeoVec)

  let targetAlt12hDeg: number | null = null
  let targetAz12hDeg: number | null = null
  if (plus12h.available && plus12h.nextRaDeg !== null && plus12h.nextDecDeg !== null) {
    const plus12Date = new Date(nowDate.getTime() + 12 * 3600 * 1000)
    const target12h = targetHorizonAt(plus12h.nextRaDeg, plus12h.nextDecDeg, plus12Date, observer)
    targetAlt12hDeg = Number(target12h.altitude.toFixed(1))
    targetAz12hDeg = Number(target12h.azimuth.toFixed(1))
  }

  let maxAlt = -90
  let darkObservableSteps = 0
  let bestTimeUtc: string | null = null
  let bestScore = -999

  for (let step = 0; step < 48; step++) {
    const fracHours = step * 0.5
    const sampleDate = new Date(nowDate.getTime() + fracHours * 3600 * 1000)
    const sampleTime = new Astronomy.AstroTime(sampleDate)

    let sampleRa = raDeg
    let sampleDec = decDeg
    if (plus12h.available && plus12h.dRaDeg12h !== null && plus12h.dDecDeg12h !== null) {
      const tScale = fracHours / 12
      sampleRa = (((raDeg + plus12h.dRaDeg12h * tScale) % 360) + 360) % 360
      sampleDec = Math.max(-89.9, Math.min(89.9, decDeg + plus12h.dDecDeg12h * tScale))
    }

    const tHor = targetHorizonAt(sampleRa, sampleDec, sampleDate, observer)
    const sEq = Astronomy.Equator(Astronomy.Body.Sun, sampleTime, observer, true, true)
    const sHor = Astronomy.Horizon(sampleTime, observer, sEq.ra, sEq.dec, 'normal')

    if (tHor.altitude > maxAlt) maxAlt = tHor.altitude
    if (tHor.altitude >= 20 && sHor.altitude <= -12) {
      darkObservableSteps += 1
      if (tHor.altitude > bestScore) {
        bestScore = tHor.altitude
        bestTimeUtc = sampleDate.toISOString().slice(11, 16) + ' UTC'
      }
    }
  }

  const sunAlt = sunHorNow.altitude
  const twilightState: VisibilityReport['twilightState'] =
    sunAlt > 0
      ? 'DAYLIGHT'
      : sunAlt > -6
        ? 'CIVIL TWILIGHT'
        : sunAlt > -12
          ? 'NAUTICAL TWILIGHT'
          : 'ASTRONOMICAL NIGHT'

  return {
    computedAtUtc: nowDate.toISOString(),
    observer: loc,
    plus12h,
    targetAltNowDeg: Number(targetNow.altitude.toFixed(1)),
    targetAzNowDeg: Number(targetNow.azimuth.toFixed(1)),
    targetAlt12hDeg,
    targetAz12hDeg,
    sunAltNowDeg: Number(sunAlt.toFixed(1)),
    twilightState,
    moonAltNowDeg: Number(moonHorNow.altitude.toFixed(1)),
    moonIlluminationPct: Number((moonIllum.phase_fraction * 100).toFixed(0)),
    moonPhaseAngleDeg: Number(moonIllum.phase_angle.toFixed(1)),
    moonSeparationNowDeg: Number(moonSepNow.toFixed(1)),
    maxTargetAltNext24hDeg: Number(maxAlt.toFixed(1)),
    darkObservableHoursNext24h: Number((darkObservableSteps * 0.5).toFixed(1)),
    bestTimeUtc,
    calculationNotes: [
      `J2000 (RA ${raDeg.toFixed(4)}°, Dec ${decDeg.toFixed(4)}°) precessed to Equator of Date via astronomy-engine Rotation_EQJ_EQD(t).`,
      `Topocentric Alt/Az computed via Horizon(t, Observer(${loc.latitude.toFixed(4)}°, ${loc.longitude.toFixed(4)}°, ${loc.elevationM}m), ra_h, dec_deg, 'normal').`,
      `Sun & Moon apparent coordinates from Equator(Body.Sun/Moon, t, observer, true, true); lunar phase from Illumination(Body.Moon, t); target-Moon separation from AngleBetween().`,
      `24h observability counts 30-min steps where Target Alt >= 20.0° and Sun Alt <= -12.0° (nautical/astronomical darkness).`,
      `+12h (${plus12h.methodLabel}): ${plus12h.formulaExplanation}`,
    ],
  }
}
