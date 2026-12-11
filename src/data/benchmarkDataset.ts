import type { BenchmarkSeedItem } from '../../api/_lib/types'

export const BENCHMARK_VERSION = 'v1.0.0-fixed-seed-25'

export const FIXED_BENCHMARK_ITEMS: BenchmarkSeedItem[] = [
  // Spectroscopically confirmed SNe from Caltech ZTF Bright Transient Survey (BTS / TNS)
  { oid: 'ZTF18aaqskoy', expectedClass: 'SN', labelText: 'SN Ia', labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: 'SN2018bdi' },
  { oid: 'ZTF18abddmrf', expectedClass: 'SN', labelText: 'SN Ia', labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: 'SN2018dch' },
  { oid: 'ZTF18abdfazk', expectedClass: 'SN', labelText: 'SN Ia', labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: 'SN2018dco' },
  { oid: 'ZTF18abdrmin', expectedClass: 'SN', labelText: 'SN Ia', labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: null },
  { oid: 'ZTF18abdmgab', expectedClass: 'SN', labelText: 'SN Ia', labelSource: 'TNS / ZTF BTS Spectroscopic', iauId: null },

  // AGN controls (ALeRCE lc_classifier — classifier label, not spectroscopic ground truth unless matched in SIMBAD)
  { oid: 'ZTF18aacddbi', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18aacddbk', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18aacdgtp', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18aarwmop', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF19aatvnvi', expectedClass: 'AGN', labelText: 'AGN', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },

  // CV / Variable Star controls
  { oid: 'ZTF18aaihyon', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18abbkvwg', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18abdlzpm', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18aazndjw', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18abmawng', expectedClass: 'CV_STAR', labelText: 'CV/Nova', labelSource: 'ALeRCE lc_classifier (classifier label, not ground truth)' },

  // Negatives: Bogus / Detector Artifacts (ALeRCE stamp_classifier)
  { oid: 'ZTF18aapddsi', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18aaqbfgg', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18aaqbpnm', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18aaqbqdo', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF18aaqdffv', expectedClass: 'BOGUS_ARTIFACT', labelText: 'Bogus Artifact', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },

  // Negatives: Solar System Asteroids (ALeRCE stamp_classifier)
  { oid: 'ZTF22abnggcv', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23abnhjjg', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF23aanxmbf', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF19aagxgmd', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
  { oid: 'ZTF19aavotva', expectedClass: 'ASTEROID', labelText: 'Asteroid', labelSource: 'ALeRCE stamp_classifier (classifier label, not ground truth)' },
]
