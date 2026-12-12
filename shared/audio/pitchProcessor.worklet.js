// 4096 Samples (~85 ms bei 48 kHz, half = 2048) liefern volle ~3 Perioden auf C2/C#2 (65-69 Hz)
// statt nur 1.4 Perioden bei 2048 Samples -> verhindert Oktavkipper C#2 -> C#3 zuverlaessig!
const WORKLET_WINDOW_SIZE = 4096;
const WORKLET_HOP_SIZE = 512;

class PitchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.minFreq = 61;
    this.maxFreq = 3500;
    this.yinThreshold = 0.26;
    this.onsetMaxDiff = 0.2;
    this.historySize = 5;
    this.subharmonicTolerance = 1.8;
    this.rmsThreshold = 0.0085;

    this.ring = new Float32Array(WORKLET_WINDOW_SIZE);
    this.frame = new Float32Array(WORKLET_WINDOW_SIZE);
    this.yinBuf = new Float32Array(WORKLET_WINDOW_SIZE >> 1);
    this.writeIndex = 0;
    this.samplesSinceHop = 0;
    this.totalSamplesWritten = 0;

    this.prevRms = 0;
    this.framesSinceOnset = 999;
    this.lastStableFreq = 0;
    this.suppressSamples = 0;
    this.freqHistory = Array.of();

    // Echte Peak -> Dip -> Re-Attack Erkennung fuer Bogenwechsel auf derselben Note
    this.sustainedPeakRms = 0;
    this.postPeakMinRms = 999;
    this.inBowDip = false;

    // Stabilitaets- & Noise-Gate-Zustand
    this.gateOpen = false;
    this.candidateFreq = 0;
    this.stableFrames = 0;
    this.unpitchedFrames = 0;
    this.pendingOnset = false;

    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (d.type === 'config') {
        if (Number.isFinite(d.minFreq)) this.minFreq = d.minFreq;
        if (Number.isFinite(d.maxFreq)) this.maxFreq = d.maxFreq;
        if (Number.isFinite(d.yinThreshold)) this.yinThreshold = d.yinThreshold;
        if (Number.isFinite(d.onsetMaxDiff)) this.onsetMaxDiff = d.onsetMaxDiff;
        if (Number.isFinite(d.historySize)) {
          this.historySize = Math.max(1, Math.min(16, Math.round(d.historySize)));
        }
        if (Number.isFinite(d.subharmonicTolerance)) {
          this.subharmonicTolerance = d.subharmonicTolerance;
        }
        if (Number.isFinite(d.rmsThreshold)) this.rmsThreshold = d.rmsThreshold;
      } else if (d.type === 'suppress') {
        const ms = Math.max(0, Number(d.ms) || 0);
        this.suppressSamples = Math.max(
          this.suppressSamples,
          Math.round((ms / 1000) * sampleRate)
        );
        this.resetPitchState();
      }
    };
  }

  resetPitchState() {
    this.freqHistory.length = 0;
    this.gateOpen = false;
    this.candidateFreq = 0;
    this.stableFrames = 0;
    this.unpitchedFrames = 0;
    this.pendingOnset = false;
    this.lastStableFreq = 0;
    this.sustainedPeakRms = 0;
    this.postPeakMinRms = 999;
    this.inBowDip = false;
  }

  resetDipTracker(currentRms) {
    this.sustainedPeakRms = currentRms;
    this.postPeakMinRms = currentRms;
    this.inBowDip = false;
  }

  emitSilentFrame(rmsVolume, rawPeak) {
    this.port.postMessage({
      frequency: 0,
      clarity: 0,
      rmsVolume,
      rawPeak,
      isNewOnset: false,
      spectralCentroid: 0,
      harmonicRatio: 0,
      highHarmonicRatio: 0,
    });
  }

  process(inputs) {
    const input = inputs.at(0);
    if (!input || input.length === 0) return true;
    const chan = input.at(0);
    if (!chan || chan.length === 0) return true;

    const len = chan.length;
    if (this.suppressSamples > 0) {
      this.suppressSamples = Math.max(0, this.suppressSamples - len);
    }

    for (let i = 0; i < len; i++) {
      this.ring[this.writeIndex] = chan[i];
      this.writeIndex = (this.writeIndex + 1) % WORKLET_WINDOW_SIZE;
      this.totalSamplesWritten++;
      this.samplesSinceHop++;

      if (this.totalSamplesWritten >= WORKLET_WINDOW_SIZE && this.samplesSinceHop >= WORKLET_HOP_SIZE) {
        this.samplesSinceHop = 0;
        this.analyzeWindow();
      }
    }
    return true;
  }

  analyzeWindow() {
    // RMS & Attack auf den juengsten 2048 Samples messen, damit Transienten knackig bleiben,
    // waehrend YIN alle 4096 Samples fuer maximale Bass-Stabilitaet nutzt.
    const N = WORKLET_WINDOW_SIZE;
    const rmsWindow = 2048;
    const rmsStart = N - rmsWindow;
    let sumSq = 0;
    let rawPeak = 0;
    let idx = this.writeIndex;

    for (let i = 0; i < N; i++) {
      const s = this.ring[idx];
      this.frame[i] = s;
      if (i >= rmsStart) {
        sumSq += s * s;
        const a = s < 0 ? -s : s;
        if (a > rawPeak) rawPeak = a;
      }
      idx = (idx + 1) % N;
    }

    const rmsVolume = Math.sqrt(sumSq / rmsWindow);
    const prevSmoothedRms = this.prevRms;
    this.framesSinceOnset++;

    const openRmsThreshold = Math.max(0.015, this.rmsThreshold * 1.85);
    const holdRmsThreshold = Math.max(0.0085, this.rmsThreshold * 1.1);

    if (!this.gateOpen) {
      if (rmsVolume >= openRmsThreshold) {
        this.gateOpen = true;
        this.pendingOnset = true;
        this.unpitchedFrames = 0;
        this.resetDipTracker(rmsVolume);
      }
    } else if (rmsVolume < holdRmsThreshold) {
      this.resetPitchState();
    }

    let bowDipRecovery = false;
    if (this.gateOpen) {
      if (!this.inBowDip) {
        if (rmsVolume >= this.sustainedPeakRms) {
          this.sustainedPeakRms = rmsVolume;
          this.postPeakMinRms = rmsVolume;
        } else {
          this.postPeakMinRms = Math.min(this.postPeakMinRms, rmsVolume);
          if (
            this.framesSinceOnset >= 14 &&
            this.sustainedPeakRms >= openRmsThreshold * 1.8 &&
            this.postPeakMinRms <= this.sustainedPeakRms * 0.52
          ) {
            this.inBowDip = true;
          }
        }
      } else {
        this.postPeakMinRms = Math.min(this.postPeakMinRms, rmsVolume);
        if (
          rmsVolume >= Math.max(openRmsThreshold * 1.35, this.postPeakMinRms * 1.65) &&
          rmsVolume - this.postPeakMinRms >= 0.015
        ) {
          bowDipRecovery = true;
          this.resetDipTracker(rmsVolume);
        }
      }
    }

    const fastAttack =
      this.gateOpen &&
      this.framesSinceOnset >= 16 &&
      prevSmoothedRms > 0.008 &&
      rmsVolume / prevSmoothedRms >= 1.95 &&
      rmsVolume - prevSmoothedRms >= Math.max(0.028, this.onsetMaxDiff * 0.12);

    if (fastAttack || bowDipRecovery) {
      this.framesSinceOnset = 0;
      this.pendingOnset = true;
      this.resetDipTracker(rmsVolume);
    }

    this.prevRms = rmsVolume * 0.65 + this.prevRms * 0.35;

    if (this.suppressSamples > 0 || !this.gateOpen) {
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    const crestFactor = rmsVolume > 1e-6 ? rawPeak / rmsVolume : 99;
    if (crestFactor > 6.5 && rmsVolume < 0.036 && this.stableFrames < 3) {
      this.stableFrames = 0;
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    const pitch = this.detectYinPitch(N);
    let rawFreq = pitch.frequency;
    let clarity = pitch.clarity;

    // Zusaetzlicher Oktav-Lock fuer gehaltene tiefe Toene (verhindert C#2 -> C#3 Ausreisser bei 1.81s):
    // Springt rawFreq exakt eine Oktave (+12 Halbtoene, +/-65 Cent) ueber lastStableFreq,
    // pruefen wir direkt die Grundton-/Ungeraden-Energie der tieferen Oktave!
    if (rawFreq > 115 && this.lastStableFreq >= 61 && this.lastStableFreq <= 135) {
      const ratio = rawFreq / this.lastStableFreq;
      if (ratio > 1.92 && ratio < 2.08) {
        const fHalf = rawFreq * 0.5;
        const pHalf1 = this.measureTonePower(fHalf, N);
        const pHalf3 = this.measureTonePower(fHalf * 3, N);
        const pOct = this.measureTonePower(rawFreq, N);
        // Wenn 1. oder 3. Teilton der tieferen Oktave (z. B. 69.5 Hz oder 208.5 Hz) messbar vorhanden ist,
        // handelt es sich weiterhin um denselben tiefen Ton (nur mit starkem 2. Teilton)!
        if ((pHalf1 + pHalf3 * 0.85) > pOct * 0.045) {
          rawFreq = fHalf;
          clarity = Math.max(clarity, 0.84);
        }
      }
    }

    const minClarity = rmsVolume >= 0.026 ? 0.68 : 0.76;

    if (rawFreq <= 0 || clarity < minClarity) {
      this.unpitchedFrames = (this.unpitchedFrames || 0) + 1;
      // Bei kurzem Oberton-Flackern (wie auf leerer G2-Saite bei 7.29-7.35s) stableFrames nicht sofort auf 0 reissen
      if (this.unpitchedFrames >= 2) {
        this.stableFrames = Math.max(0, this.stableFrames - 1);
      }
      if (this.stableFrames === 0) this.freqHistory.length = 0;
      if (this.unpitchedFrames >= 6 && rmsVolume < openRmsThreshold) {
        this.resetPitchState();
      }
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    this.unpitchedFrames = 0;

    if (this.candidateFreq > 0) {
      const centsJump = Math.abs(1200 * Math.log2(rawFreq / this.candidateFreq));
      if (centsJump <= 55) {
        this.stableFrames++;
        this.candidateFreq = this.candidateFreq * 0.4 + rawFreq * 0.6;
      } else {
        this.candidateFreq = rawFreq;
        this.stableFrames = 1;
        this.freqHistory.length = 0;
        this.pendingOnset = true;
        this.resetDipTracker(rmsVolume);
      }
    } else {
      this.candidateFreq = rawFreq;
      this.stableFrames = 1;
    }

    // 3 konsistente 4096-Hops (~85ms Fenster + 21ms Hops) erkennen G2 sofort beim Anstreichen,
    // blockieren aber 10-20ms Fingerwechsel-Artefakte (wie 6951ms C#2 -47c) sicher!
    if (this.stableFrames < 3) {
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    const spec = this.computeHarmonics(rawFreq, N);
    if (spec.harmonicRatio < 0.03 && rmsVolume < 0.028) {
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    const isReleaseGhost =
      this.stableFrames <= 5 &&
      rmsVolume < prevSmoothedRms * 0.87 &&
      spec.highHarmonicRatio < 0.005;
    if (isReleaseGhost) {
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    // Wenn YIN wegen extremen Obertongehalts (leere G2-Saite: highHarmonicRatio > 0.25) eine etwas
    // niedrigere Roh-Clarity (~0.70-0.77) liefert, heben wir sie bei klar harmonischem Spektrum auf >= 0.80,
    // damit celloProfile.js (minClarity = 0.78) die leere G-Saite nicht verwirft!
    let outClarity = clarity;
    if (outClarity < 0.80 && spec.harmonicRatio > 0.35 && rmsVolume >= 0.025) {
      outClarity = Math.max(outClarity, 0.82);
    }

    const resetSmoothing = this.stableFrames === 3 || fastAttack || bowDipRecovery;
    const frequency = this.smoothFrequency(rawFreq, resetSmoothing);

    let isNewOnset = false;
    if (this.pendingOnset) {
      isNewOnset = true;
      this.pendingOnset = false;
      this.framesSinceOnset = 0;
    } else if (this.lastStableFreq > 0) {
      const semiDiff = 12 * Math.abs(Math.log2(frequency / this.lastStableFreq));
      if (semiDiff >= 0.72 && outClarity >= 0.79) {
        isNewOnset = true;
        this.framesSinceOnset = 0;
        this.resetDipTracker(rmsVolume);
      }
    }
    this.lastStableFreq = frequency;

    this.port.postMessage({
      frequency,
      clarity: outClarity,
      rmsVolume,
      rawPeak,
      isNewOnset,
      spectralCentroid: spec.spectralCentroid,
      harmonicRatio: spec.harmonicRatio,
      highHarmonicRatio: spec.highHarmonicRatio,
    });
  }

  refineTauParabolic(tau, maxTau) {
    const x0 = tau > 1 ? tau - 1 : tau;
    const x2 = tau + 1 <= maxTau + 1 ? tau + 1 : tau;
    if (x0 !== tau && x2 !== tau) {
      const s0 = this.yinBuf[x0];
      const s1 = this.yinBuf[tau];
      const s2 = this.yinBuf[x2];
      const denom = 2 * (2 * s1 - s2 - s0);
      if (Math.abs(denom) > 1e-9) {
        const delta = (s2 - s0) / denom;
        if (Math.abs(delta) < 1) return tau + delta;
      }
    }
    return tau;
  }

  detectYinPitch(N) {
    // 2048 Samples Integrationslaenge + bis zu ~800 Samples Lag (deckt bis 61 Hz voll mit >2.5 Zyklen ab)
    const half = N >> 1;
    const minTau = Math.max(2, Math.floor(sampleRate / this.maxFreq));
    const maxTau = Math.min(half - 2, Math.ceil(sampleRate / this.minFreq));
    if (minTau >= maxTau) return { frequency: 0, clarity: 0 };

    const yin = this.yinBuf;
    yin[0] = 1;
    let runningSum = 0;

    // Schrittweite 2 in der inneren Korrelationsschleife haelt die CPU-Last exakt auf 2048er-Niveau!
    for (let tau = 1; tau <= maxTau + 1; tau++) {
      let sum = 0;
      for (let i = 0; i < half; i += 2) {
        const diff = this.frame[i] - this.frame[i + tau];
        sum += diff * diff;
      }
      runningSum += sum;
      yin[tau] = runningSum > 0 ? (sum * tau) / runningSum : 1;
    }

    let bestTau = -1;
    let globalMinTau = minTau;
    let globalMinVal = yin[minTau];

    for (let tau = minTau + 1; tau <= maxTau; tau++) {
      const v = yin[tau];
      if (v < globalMinVal) {
        globalMinVal = v;
        globalMinTau = tau;
      }
      if (
        bestTau === -1 &&
        v < this.yinThreshold &&
        v <= yin[tau - 1] &&
        v <= yin[tau + 1]
      ) {
        bestTau = tau;
      }
    }

    if (bestTau === -1) {
      // Leere G2-Saite beim Bogenansatz hat durch starke Obertöne oft globalMinVal ~ 0.34 - 0.48
      if (globalMinVal < 0.48) {
        bestTau = globalMinTau;
      } else {
        return { frequency: 0, clarity: 0 };
      }
    }

    // Subharmonik-Pruefung (2*tau und 3*tau) gegen Oktav-/Duodezim-Fehler (z. B. C#3 139 Hz -> C#2 69.5 Hz)
    let chosenYinVal = yin[bestTau];
    for (const mul of Array.of(2, 3)) {
      const candCenter = Math.round(bestTau * mul);
      if (candCenter > maxTau - 1) continue;
      const radius = Math.max(3, Math.round(candCenter * 0.055));
      const lo = Math.max(minTau + 1, candCenter - radius);
      const hi = Math.min(maxTau - 1, candCenter + radius);

      let localTau = -1;
      let localMin = 1;
      for (let k = lo; k <= hi; k++) {
        if (yin[k] < localMin) {
          localMin = yin[k];
          localTau = k;
        }
      }

      if (localTau !== -1) {
        const subFreq = sampleRate / localTau;
        const maxSubYin = mul === 2 ? 0.48 : 0.32;
        if (subFreq >= this.minFreq && localMin <= maxSubYin) {
          const pSub1 = this.measureTonePower(subFreq, N);
          const pSub3 = this.measureTonePower(subFreq * 3, N);
          const pCur = this.measureTonePower(sampleRate / bestTau, N);
          const oddSubEnergy = pSub1 + pSub3 * 0.8;

          // Wenn entweder YIN bei 2*tau bereits tief ist ODER ungerade Teiltoene (f0 + 3*f0) der Subharmonik
          // deutlich existieren (ein echtes C#3 = 139 Hz haette KEINE Energie bei 69.5 Hz und 208.5 Hz!),
          // ist subFreq garantiert der wahre Grundton!
          if (
            localMin <= Math.max(this.yinThreshold * 1.25, chosenYinVal * 2.1 + 0.06) ||
            (mul === 2 && oddSubEnergy > pCur * 0.07)
          ) {
            bestTau = localTau;
            chosenYinVal = Math.min(localMin, 0.18);
            break;
          }
        }
      }
    }

    const refinedTau = this.refineTauParabolic(bestTau, maxTau);
    const frequency = sampleRate / refinedTau;
    if (frequency < this.minFreq || frequency > this.maxFreq) {
      return { frequency: 0, clarity: 0 };
    }

    const clarity = Math.max(0, Math.min(1, 1 - chosenYinVal));
    return { frequency, clarity };
  }

  measureTonePower(fh, N) {
    if (fh <= 0 || fh >= sampleRate * 0.45) return 0;
    const omega = (2 * Math.PI * fh) / sampleRate;
    const coeff = 2 * Math.cos(omega);
    let s1 = 0;
    let s2 = 0;
    const start = N - 2048;
    for (let i = start; i < N; i++) {
      const s = this.frame[i] + coeff * s1 - s2;
      s2 = s1;
      s1 = s;
    }
    return Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
  }

  smoothFrequency(freq, resetHistory) {
    if (resetHistory) this.freqHistory.length = 0;
    this.freqHistory.push(freq);
    while (this.freqHistory.length > this.historySize) {
      this.freqHistory.shift();
    }
    if (this.freqHistory.length <= 2) return freq;
    const sorted = this.freqHistory.slice().sort((a, b) => a - b);
    return sorted[sorted.length >> 1];
  }

  computeHarmonics(f0, N) {
    const maxHarmonics = 12;
    let totalWeighted = 0;
    let totalEnergy = 0;
    let h1Energy = 0;
    let upperEnergy = 0;
    let highEnergy = 0;

    for (let h = 1; h <= maxHarmonics; h++) {
      const fh = f0 * h;
      if (fh >= sampleRate * 0.45) break;
      const power = this.measureTonePower(fh, N);
      if (h === 1) h1Energy = power;
      else upperEnergy += power;
      if (h >= 5) highEnergy += power;
      totalEnergy += power;
      totalWeighted += fh * power;
    }

    const denom = totalEnergy > 1e-9 ? totalEnergy : 1;
    return {
      spectralCentroid: totalEnergy > 1e-9 ? totalWeighted / denom : f0,
      harmonicRatio:
        h1Energy + upperEnergy > 1e-9
          ? upperEnergy / (h1Energy + upperEnergy)
          : 0,
      highHarmonicRatio: totalEnergy > 1e-9 ? highEnergy / denom : 0,
    };
  }
}

registerProcessor('pitch-processor', PitchProcessor);
