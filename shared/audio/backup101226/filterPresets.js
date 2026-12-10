/**
 * Vorfilter-Presets fuer CelloCoach Audio-Eingang (shared/audio/filterPresets.js).
 * Definiert Hochpass-, Tiefpass-, Kerb- und Kompressor-Parameter fuer verschiedene
 * Aufnahmeumgebungen (Standard-Raum, Laptop-Mikrofon, Hallig, Externes Interface, Raw).
 */

export const FILTER_PRESETS = {
  celloStandard: {
    id: 'celloStandard',
    label: 'Cello Standard (Raum)',
    description: 'Ausgewogener Hochpass ab 52 Hz gegen Trittschall und sanfter Tiefpass ab 4.8 kHz gegen Bogenrauschen.',
    highpassHz: 52,
    highpassQ: 0.707,
    lowpassHz: 4800,
    lowpassQ: 0.707,
    notchHz: 50,
    notchQ: 12,
    compressor: {
      enabled: false,
      threshold: -24,
      knee: 18,
      ratio: 3,
      attack: 0.005,
      release: 0.15,
    },
    yinThreshold: 0.14,
    rmsGate: 0.008,
  },
  laptopMic: {
    id: 'laptopMic',
    label: 'Laptop / Tablet-Mikrofon',
    description: ' Unterdrueckt Lüfterbrummen (50/100 Hz) und hochfrequentes Rauschen interner Mikrofone.',
    highpassHz: 58,
    highpassQ: 0.85,
    lowpassHz: 3800,
    lowpassQ: 0.707,
    notchHz: 50,
    notchQ: 10,
    compressor: {
      enabled: true,
      threshold: -26,
      knee: 20,
      ratio: 3.5,
      attack: 0.004,
      release: 0.18,
    },
    yinThreshold: 0.15,
    rmsGate: 0.011,
  },
  noisyRoom: {
    id: 'noisyRoom',
    label: 'Lauter / Halliger Raum',
    description: 'Strengeres Rausch-Gate und engeres Frequenzband fuer Unterrichtsraeume mit Nebengeraeuschen.',
    highpassHz: 60,
    highpassQ: 0.9,
    lowpassHz: 3400,
    lowpassQ: 0.8,
    notchHz: 50,
    notchQ: 8,
    compressor: {
      enabled: false,
      threshold: -22,
      knee: 15,
      ratio: 2.5,
      attack: 0.006,
      release: 0.14,
    },
    yinThreshold: 0.12,
    rmsGate: 0.016,
  },
  studioInterface: {
    id: 'studioInterface',
    label: 'Audio-Interface / Clip-Mikro',
    description: 'Offenes Obertonspektrum bis 6.5 kHz fuer praezise Erkennung von leerer Saite vs. 4. Finger.',
    highpassHz: 45,
    highpassQ: 0.707,
    lowpassHz: 6500,
    lowpassQ: 0.707,
    notchHz: 0,
    notchQ: 10,
    compressor: {
      enabled: false,
      threshold: -20,
      knee: 12,
      ratio: 2,
      attack: 0.005,
      release: 0.12,
    },
    yinThreshold: 0.13,
    rmsGate: 0.005,
  },
  rawBypass: {
    id: 'rawBypass',
    label: 'Ungefiltert (Diagnose)',
    description: 'Minimale Filterung fuer Messzwecke und Oberton-Kalibrierung.',
    highpassHz: 30,
    highpassQ: 0.5,
    lowpassHz: 10000,
    lowpassQ: 0.5,
    notchHz: 0,
    notchQ: 10,
    compressor: {
      enabled: false,
      threshold: -18,
      knee: 10,
      ratio: 1.5,
      attack: 0.01,
      release: 0.1,
    },
    yinThreshold: 0.15,
    rmsGate: 0.004,
  },
};

export const DEFAULT_FILTER_PRESET_ID = 'celloStandard';

/**
 * Liefert ein Preset-Objekt anhand seiner ID (mit Fallback auf celloStandard).
 * @param {string} [presetId]
 */
export function getFilterPreset(presetId) {
  if (presetId && Object.prototype.hasOwnProperty.call(FILTER_PRESETS, presetId)) {
    return FILTER_PRESETS[presetId];
  }
  return FILTER_PRESETS[DEFAULT_FILTER_PRESET_ID];
}

/**
 * Gibt alle verfuegbaren Presets als Array fuer UI-Dropdowns zurueck.
 */
export function listFilterPresets() {
  return Object.values(FILTER_PRESETS);
}

export default FILTER_PRESETS;
