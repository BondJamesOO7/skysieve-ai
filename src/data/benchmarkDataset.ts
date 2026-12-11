import type { BenchmarkSeedItem } from '../../api/_lib/types'

export const BENCHMARK_VERSION = 'v1.1.0-verified-25'

export const FIXED_BENCHMARK_ITEMS: BenchmarkSeedItem[] = [
  // Spectroscopically confirmed SNe from Caltech ZTF Bright Transient Survey (BTS / TNS)
  { oid: 'ZTF18aaqskoy', expectedClass: 'SN', labelText: 'SN Ia', labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: 'SN2018bdi' },
  { oid: 'ZTF18abddmrf', expectedClass: 'SN', labelText: 'SN Ia', labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: 'SN2018dch' },
  { oid: 'ZTF18abdfazk', expectedClass: 'SN', labelText: 'SN Ia', labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: 'SN2018dco' },
  { oid: 'ZTF18abdrmin', expectedClass: 'SN', labelText: 'SN Ia', labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: null },
  { oid: 'ZTF18abdmgab', expectedClass: 'SN', labelText: 'SN Ia', labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: null },

  // AGN controls (ALeRCE lc_classifier — classifier label, not ground truth unless matched in SIMBAD)
  { oid: 'ZTF18aarwmop', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF19aatvnvi', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aaabdxv', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aaabcgy', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aaabdzs', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },

  // CV / Variable Star controls (ALeRCE lc_classifier)
  { oid: 'ZTF18abbkvwg', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18abdlzpm', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18aazndjw', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18abmawng', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aaabyho', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },

  // Negatives: 2023 Bogus / Detector Artifacts (ALeRCE stamp_classifier)
  { oid: 'ZTF23aabbbbc', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aabbbfp', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aabbblg', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aabbblp', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aabbbmm', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },

  // Negatives: Solar System Asteroids (ALeRCE stamp_classifier)
  { oid: 'ZTF23aaafwqn', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aaakpjl', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aaamhtz', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aanxmbf', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF19aavotva', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
]
