/**
 * Erprobte Vorfilter-/Detektor-Presets (aus dem alten Monolith übernommen).
 * Keys kompatibel zu configurePreFilters({ hpFreq, shelfFreq, shelfGain, lpFreq,
 * yinThreshold, onsetMaxDiff, historySize }). Reine Daten, kein Audiozugriff.
 */

export const CELLO_DEFAULT_A4 = 442;

export const CELLO_FILTER_PRESETS = Object.freeze({
  acoustic: Object.freeze({
    hpFreq: 45,
    shelfFreq: 135,
    shelfGain: 4.5,
    lpFreq: 1350,
    yinThreshold: 0.28,
    onsetMaxDiff: 0.2,
    historySize: 4,
    rmsThreshold: 0.0075,
    micGain: 3
  }),
  ecello: Object.freeze({
    hpFreq: 45,
    shelfFreq: 135,
    shelfGain: 0,
    lpFreq: 1350,
    yinThreshold: 0.22,
    onsetMaxDiff: 0.2,
    historySize: 4,
    rmsThreshold: 0.01,
    micGain: 1
  })
});

export const CELLO_DEFAULT_PRESET = 'acoustic';
