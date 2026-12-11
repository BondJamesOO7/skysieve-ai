import type { BenchmarkSeedItem } from '../../api/_lib/types'

export const BENCHMARK_VERSION = 'v1.2.0-verified-25'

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
  { oid: 'ZTF23aaabcgy', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aaabdzs', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF17aaacfxd', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },

  // CV / Variable Star controls (ALeRCE lc_classifier)
  { oid: 'ZTF18abbkvwg', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18abdlzpm', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18aazndjw', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18abmawng', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF17aaaaabx', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },

  // Negatives: Recent Bogus / Detector Artifacts (ALeRCE stamp_classifier, DRB ~ 0.0004)
  { oid: 'ZTF26aclfoll', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF26aclfolj', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF26aclfodg', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF26aclfnzr', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF26aclfnzh', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },

  // Negatives: Solar System Asteroids (ALeRCE stamp_classifier)
  { oid: 'ZTF23aaafwqn', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aaakpjl', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aaamhtz', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aanxmbf', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF19aavotva', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
]
