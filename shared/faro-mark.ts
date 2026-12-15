// Faro’s painted mark. AGPL-3.0-only, with the trademark terms in NOTICE.md.
// Coordinates in the transparent, square artwork shared by the UI and the film compositor.
export const MARK_BOX = '0 0 24 24'
export const MARK_CENTER = 12
export const MARK_LANTERN = 6.55
export const MARK_GROUND = 22.3

export const MARK_EXPOSURES = [
  { angle: 0, lantern: 'M11.72,6.53Q11.78,6.25,12.04,6.27Q12.34,6.29,12.36,6.55Q12.28,6.82,12.02,6.83Q11.75,6.81,11.72,6.53Z' },
  { angle: -.42, lantern: 'M11.68,6.54Q11.73,6.18,12.05,6.2Q12.35,6.22,12.41,6.52Q12.35,6.88,12.03,6.88Q11.73,6.84,11.68,6.54Z' },
  { angle: .36, lantern: 'M11.76,6.52Q11.81,6.28,12.04,6.28Q12.29,6.31,12.3,6.56Q12.23,6.8,12.02,6.78Q11.78,6.77,11.76,6.52Z' },
  { angle: .15, lantern: 'M11.7,6.55Q11.77,6.24,12.05,6.23Q12.38,6.28,12.37,6.55Q12.32,6.83,12.01,6.84Q11.73,6.8,11.7,6.55Z' },
] as const
