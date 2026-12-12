/**
 * Timbre-Vergleich: leere Saite vs. gegriffen (v. a. 4. Finger).
 * Beruecksichtigt die saitenabhaengige Oberton-Brillanz auf dem Cello:
 * Dickere tiefe Saiten (G2 ~98 Hz) haben naturgemaess weniger h>=5 Energie als D3/A3.
 */

export const DEFAULT_TIMBRE_CONFIG = Object.freeze({
  harmonicLow: 0.58,
  harmonicHigh: 0.90,
  highHarmLow: 0.24,
  highHarmHigh: 0.58,
  ratioLow: 1.7,
  ratioHigh: 4.5,
  harmonicWeight: 0.16,
  highHarmWeight: 0.64,
  centroidWeight: 0.20,
  smoothing: 0.32,
  openThreshold: 0.56,
  hysteresis: 0.08,
  lockAfterFrames: 14,
});


const clamp01 = (x) => Math.min(1, Math.max(0, x));

/**
 * Momentaner Score 0..1 (1 = leere Saite).
 * @param {{frequency:number, spectralCentroid:number, harmonicRatio:number, highHarmonicRatio?:number}} frame
 */
export function timbreScore(frame, cfg = DEFAULT_TIMBRE_CONFIG) {
  if (!frame || !frame.frequency || !Number.isFinite(frame.spectralCentroid) || !Number.isFinite(frame.harmonicRatio)) {
    return null;
  }
  const h = clamp01((frame.harmonicRatio - cfg.harmonicLow) / (cfg.harmonicHigh - cfg.harmonicLow));
  const ratio = frame.spectralCentroid / frame.frequency;
  const c = clamp01((ratio - cfg.ratioLow) / (cfg.ratioHigh - cfg.ratioLow));

  if (Number.isFinite(frame.highHarmonicRatio)) {
    // Frequenz-Skalierung: G2 (~98 Hz) -> Faktor ~0.48, D3 (~147 Hz) -> ~0.82, A3 (~220 Hz) -> 1.05
    // G2 (~98 Hz) -> scale 0.38 (hhLow~0.09, hhHigh~0.22)
    // D3 (~147 Hz) -> scale 0.72 (hhLow~0.17, hhHigh~0.42)
    // A3 (~220 Hz) -> scale 1.15 (hhLow~0.28, hhHigh~0.67)
    const fNorm = clamp01((frame.frequency - 95) / (220 - 95));
    const scale = 0.38 + 0.77 * fNorm;
    const hhLow = cfg.highHarmLow * scale;
    const hhHigh = Math.max(hhLow + 0.08, cfg.highHarmHigh * scale);

    const hh = clamp01((frame.highHarmonicRatio - hhLow) / (hhHigh - hhLow));
    return cfg.harmonicWeight * h + cfg.highHarmWeight * hh + cfg.centroidWeight * c;
  }
  return 0.6 * h + 0.4 * c;
}

/**
 * Zustandsbehafteter Klassifizierer mit Einschwing-Evidenz, EMA-Glaettung,
 * Hysterese & Sustain-Lock; reset() bei neuem Anschlag / Bogenwechsel.
 */
export class TimbreClassifier {
  constructor(config = {}) {
    this.cfg = { ...DEFAULT_TIMBRE_CONFIG, ...config };
    this.score = null;
    this.lastDecision = null;
    this.frameCount = 0;
    this.weightedSum = 0;
    this.weightTotal = 0;
    this.locked = false;
  }

  reset() {
    this.score = null;
    this.lastDecision = null;
    this.frameCount = 0;
    this.weightedSum = 0;
    this.weightTotal = 0;
    this.locked = false;
  }

  /** @returns {{isOpenString:boolean|null, score:number|null, certainty:number}} */
  update(frame) {
    const s = timbreScore(frame, this.cfg);
    if (s === null) return { isOpenString: this.lastDecision, score: this.score, certainty: 0 };

    this.frameCount++;

    if (this.locked && this.lastDecision !== null) {
      return {
        isOpenString: this.lastDecision,
        score: this.score,
        certainty: clamp01(
          Math.abs(this.score - this.cfg.openThreshold) /
            Math.max(this.cfg.openThreshold, 1 - this.cfg.openThreshold)
        ),
      };
    }

    const clarityWeight = Number.isFinite(frame.clarity) ? Math.max(0.25, frame.clarity) : 0.85;
    const attackFactor = this.frameCount === 1 ? 0.35 : 1.0;
    const w = clarityWeight * attackFactor;

    this.weightedSum += s * w;
    this.weightTotal += w;

    const windowMean = this.weightTotal > 0 ? this.weightedSum / this.weightTotal : s;
    const ema = this.score === null ? s : this.score + this.cfg.smoothing * (s - this.score);
    this.score = 0.60 * windowMean + 0.40 * ema;

    const t = this.cfg.openThreshold;
    const hyst = this.cfg.hysteresis ?? 0.08;

    if (this.lastDecision === null) {
      this.lastDecision = this.score >= t;
    } else if (this.lastDecision && this.score < t - hyst) {
      this.lastDecision = false;
    } else if (!this.lastDecision && this.score >= t + hyst) {
      this.lastDecision = true;
    }

    const lockAfter = this.cfg.lockAfterFrames ?? 12;
    if (lockAfter > 0 && this.frameCount >= lockAfter && Math.abs(this.score - t) >= hyst * 0.5) {
      this.locked = true;
    }

    return {
      isOpenString: this.lastDecision,
      score: this.score,
      certainty: clamp01(Math.abs(this.score - t) / Math.max(t, 1 - t)),
    };
  }
}
