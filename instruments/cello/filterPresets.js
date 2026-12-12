/**
 * Erprobte Vorfilter-/Detektor-Presets.
 * Wichtig: lpFreq muss hoch genug sein (>= 3200 Hz), damit computeHarmonics im Worklet
 * die Obertöne h=5..10 auf D3 (735..1470 Hz) und A3 (1100..2200 Hz) für die Trennung
 * Leersaite vs. 4. Finger ungedämpft messen kann!
 */

export const CELLO_DEFAULT_A4 = 442;

export const CELLO_FILTER_PRESETS = Object.freeze({
  acoustic: Object.freeze({
    hpFreq: 48,
    shelfFreq: 135,
    shelfGain: 3.5,
    lpFreq: 3400,
    yinThreshold: 0.24,
    onsetMaxDiff: 0.18,
    historySize: 4,
    rmsThreshold: 0.0075,
    micGain: 3
  }),
  ecello: Object.freeze({
    hpFreq: 48,
    shelfFreq: 135,
    shelfGain: 0,
    lpFreq: 3600,
    yinThreshold: 0.20,
    onsetMaxDiff: 0.18,
    historySize: 4,
    rmsThreshold: 0.01,
    micGain: 1
  })
});

export const CELLO_DEFAULT_PRESET = 'acoustic';
