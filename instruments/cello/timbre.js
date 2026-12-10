/**
 * Timbre-Vergleich: leere Saite vs. gegriffen (v. a. 4. Finger).
 * Leere Saiten klingen offener: höherer harmonicRatio, deutlich mehr hohe Obertöne (h >= 5)
 * und höherer Spectral Centroid relativ zu f0.
 * Die Fingerkuppe dämpft vor allem hohe Teiltöne ab dem 5. Oberton stark weg.
 */

export const DEFAULT_TIMBRE_CONFIG = Object.freeze({
  harmonicLow: 0.55,
  harmonicHigh: 0.85,
  highHarmLow: 0.06,   // Anteil Obertöne h>=5 bei 4. Finger
  highHarmHigh: 0.28,  // Anteil Obertöne h>=5 bei leerer Saite
  ratioLow: 1.5,       // spectralCentroid / f0
  ratioHigh: 4.0,
  harmonicWeight: 0.35,
  highHarmWeight: 0.40,
  centroidWeight: 0.25,
  smoothing: 0.32,
  openThreshold: 0.5,
  hysteresis: 0.05     // verhindert Hin-und-her-Springen nahe 0.5
});

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/**
 * Momentaner Score 0..1 (1 = leere Saite).
 * @param {{frequency:number, spectralCentroid:number, harmonicRatio:number, highHarmonicRatio?:number}} frame
 */
export function timbreScore(frame, cfg = DEFAULT_TIMBRE_CONFIG) {
  if (!frame.frequency || !Number.isFinite(frame.spectralCentroid) || !Number.isFinite(frame.harmonicRatio)) {
    return null;
  }
  const h = clamp01((frame.harmonicRatio - cfg.harmonicLow) / (cfg.harmonicHigh - cfg.harmonicLow));
  const ratio = frame.spectralCentroid / frame.frequency;
  const c = clamp01((ratio - cfg.ratioLow) / (cfg.ratioHigh - cfg.ratioLow));

  if (Number.isFinite(frame.highHarmonicRatio) && frame.highHarmonicRatio > 0) {
    const hh = clamp01((frame.highHarmonicRatio - cfg.highHarmLow) / (cfg.highHarmHigh - cfg.highHarmLow));
    return cfg.harmonicWeight * h + cfg.highHarmWeight * hh + cfg.centroidWeight * c;
  }
  // Fallback (falls ältere Test-Mocks kein highHarmonicRatio liefern)
  return 0.6 * h + 0.4 * c;
}

/** Zustandsbehafteter Klassifizierer mit EMA-Glättung & Hysterese; reset() bei neuem Anschlag. */
export class TimbreClassifier {
  constructor(config = {}) {
    this.cfg = { ...DEFAULT_TIMBRE_CONFIG, ...config };
    this.score = null;
    this.lastDecision = null;
  }

  reset() {
    this.score = null;
    this.lastDecision = null;
  }

  /** @returns {{isOpenString:boolean|null, score:number|null, certainty:number}} */
  update(frame) {
    const s = timbreScore(frame, this.cfg);
    if (s === null) return { isOpenString: this.lastDecision, score: this.score, certainty: 0 };

    this.score = this.score === null ? s : this.score + this.cfg.smoothing * (s - this.score);
    const t = this.cfg.openThreshold;
    const hyst = this.cfg.hysteresis ?? 0.05;

    if (this.lastDecision === null) {
      this.lastDecision = this.score >= t;
    } else if (this.lastDecision && this.score < t - hyst) {
      this.lastDecision = false;
    } else if (!this.lastDecision && this.score >= t + hyst) {
      this.lastDecision = true;
    }

    return {
      isOpenString: this.lastDecision,
      score: this.score,
      certainty: clamp01(Math.abs(this.score - t) / Math.max(t, 1 - t))
    };
  }
}
