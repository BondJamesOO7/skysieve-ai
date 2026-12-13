// Shared sky-projection helpers (used by the Observatory view and the landing page).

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
