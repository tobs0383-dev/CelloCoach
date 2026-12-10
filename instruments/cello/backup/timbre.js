/**
 * Timbre-Vergleich: leere Saite vs. gegriffen (v. a. 4. Finger).
 * Leere Saiten klingen offener: höherer harmonicRatio und heller (Centroid relativ zu f0 höher).
 * Gegriffene Töne sind durch den Finger gedämpft: weniger Obertöne, niedrigerer Centroid.
 */

export const DEFAULT_TIMBRE_CONFIG = Object.freeze({
  harmonicLow: 0.55,   // darunter: sicher gegriffen
  harmonicHigh: 0.85,  // darüber: sicher leer
  ratioLow: 1.5,       // spectralCentroid / f0, darunter: gegriffen
  ratioHigh: 4.0,      // darüber: leer
  harmonicWeight: 0.6,
  smoothing: 0.35,     // EMA-Faktor
  openThreshold: 0.5
});

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/**
 * Momentaner Score 0..1 (1 = leere Saite).
 * @param {{frequency:number, spectralCentroid:number, harmonicRatio:number}} frame
 */
export function timbreScore(frame, cfg = DEFAULT_TIMBRE_CONFIG) {
  if (!frame.frequency || !Number.isFinite(frame.spectralCentroid) || !Number.isFinite(frame.harmonicRatio)) {
    return null;
  }
  const h = clamp01((frame.harmonicRatio - cfg.harmonicLow) / (cfg.harmonicHigh - cfg.harmonicLow));
  const ratio = frame.spectralCentroid / frame.frequency;
  const c = clamp01((ratio - cfg.ratioLow) / (cfg.ratioHigh - cfg.ratioLow));
  return cfg.harmonicWeight * h + (1 - cfg.harmonicWeight) * c;
}

/** Zustandsbehafteter Klassifizierer mit Glättung; reset() bei neuem Anschlag. */
export class TimbreClassifier {
  constructor(config = {}) {
    this.cfg = { ...DEFAULT_TIMBRE_CONFIG, ...config };
    this.score = null;
  }

  reset() {
    this.score = null;
  }

  /** @returns {{isOpenString:boolean|null, score:number|null, certainty:number}} */
  update(frame) {
    const s = timbreScore(frame, this.cfg);
    if (s === null) return { isOpenString: null, score: this.score, certainty: 0 };
    this.score = this.score === null ? s : this.score + this.cfg.smoothing * (s - this.score);
    const t = this.cfg.openThreshold;
    return {
      isOpenString: this.score >= t,
      score: this.score,
      certainty: clamp01(Math.abs(this.score - t) / Math.max(t, 1 - t))
    };
  }
}
