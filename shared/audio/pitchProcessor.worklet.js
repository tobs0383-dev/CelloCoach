const WORKLET_WINDOW_SIZE = 2048;
const WORKLET_HOP_SIZE = 512;

class PitchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.minFreq = 61;
    this.maxFreq = 3500;
    this.yinThreshold = 0.22;
    this.onsetMaxDiff = 0.2;
    this.historySize = 5;
    this.subharmonicTolerance = 1.5;
    this.rmsThreshold = 0.0085;

    this.ring = new Float32Array(WORKLET_WINDOW_SIZE);
    this.frame = new Float32Array(WORKLET_WINDOW_SIZE);
    this.yinBuf = new Float32Array(WORKLET_WINDOW_SIZE >> 1);
    this.writeIndex = 0;
    this.samplesSinceHop = 0;
    this.filled = false;

    this.prevRms = 0;
    this.framesSinceOnset = 999;
    this.lastStableFreq = 0;
    this.suppressSamples = 0;
    this.freqHistory = Array.of();

    // Echte Peak -> Dip -> Re-Attack Erkennung fuer Bogenwechsel auf derselben Note
    this.sustainedPeakRms = 0;
    this.postPeakMinRms = 999;
    this.inBowDip = false;

    // Stabilitaets- & Noise-Gate-Zustand gegen Griff-/Klopfgeraeusche
    this.gateOpen = false;
    this.candidateFreq = 0;
    this.stableFrames = 0;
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
      if (this.writeIndex === 0) this.filled = true;
      this.samplesSinceHop++;

      if (this.filled && this.samplesSinceHop >= WORKLET_HOP_SIZE) {
        this.samplesSinceHop = 0;
        this.analyzeWindow();
      }
    }
    return true;
  }

  analyzeWindow() {
    const N = WORKLET_WINDOW_SIZE;
    let sumSq = 0;
    let rawPeak = 0;
    let idx = this.writeIndex;

    for (let i = 0; i < N; i++) {
      const s = this.ring[idx];
      this.frame[i] = s;
      sumSq += s * s;
      const a = s < 0 ? -s : s;
      if (a > rawPeak) rawPeak = a;
      idx = (idx + 1) % N;
    }

    const rmsVolume = Math.sqrt(sumSq / N);
    const prevSmoothedRms = this.prevRms;
    this.framesSinceOnset++;

    const openRmsThreshold = Math.max(0.018, this.rmsThreshold * 2.0);
    const holdRmsThreshold = Math.max(0.010, this.rmsThreshold * 1.15);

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
    if (crestFactor > 6.0 && rmsVolume < 0.04 && this.stableFrames < 5) {
      this.stableFrames = 0;
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    const pitch = this.detectYinPitch(N);
    const rawFreq = pitch.frequency;
    const clarity = pitch.clarity;

    if (rawFreq <= 0 || clarity < 0.80) {
      this.unpitchedFrames = (this.unpitchedFrames || 0) + 1;
      this.stableFrames = Math.max(0, this.stableFrames - 1);
      if (this.stableFrames === 0) this.freqHistory.length = 0;
      // Schliesst das Gate nach ~45ms ohne stabilen Pitch, damit leiser Nachhall (wie C2 bei 10.64s)
      // nicht auf der niedrigen holdRmsThreshold durchrutscht!
      if (this.unpitchedFrames >= 4 && rmsVolume < openRmsThreshold) {
        this.resetPitchState();
      }
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    this.unpitchedFrames = 0;

    if (this.candidateFreq > 0) {
      const centsJump = Math.abs(1200 * Math.log2(rawFreq / this.candidateFreq));
      if (centsJump <= 48) {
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

    // 5 konsistente Hops (~53 ms bei 48 kHz) fuer einen neuen Ton verlangen:
    // Blockiert 10-40ms Fingerwechsel-Gleiter (wie D#2 bei 5.41s und C#2 bei 7.56s) komplett!
    if (this.stableFrames < 5) {
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    const spec = this.computeHarmonics(rawFreq, N);
    if (spec.harmonicRatio < 0.04 && rmsVolume < 0.032) {
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    // Blockiert neuen Ton-Start mitten im steilen Ausklingen / Fingerabheben
    // (wenn der Bogen die Saite bereits verlassen hat: kaum hohe Obertoene + fallender Pegel)
    const isReleaseGhost =
      this.stableFrames <= 7 &&
      rmsVolume < prevSmoothedRms * 0.90 &&
      spec.highHarmonicRatio < 0.006;
    if (isReleaseGhost) {
      this.emitSilentFrame(rmsVolume, rawPeak);
      return;
    }

    const resetSmoothing = this.stableFrames === 5 || fastAttack || bowDipRecovery;
    const frequency = this.smoothFrequency(rawFreq, resetSmoothing);

    let isNewOnset = false;
    if (this.pendingOnset) {
      isNewOnset = true;
      this.pendingOnset = false;
      this.framesSinceOnset = 0;
    } else if (this.lastStableFreq > 0) {
      const semiDiff = 12 * Math.abs(Math.log2(frequency / this.lastStableFreq));
      if (semiDiff >= 0.75 && clarity >= 0.84) {
        isNewOnset = true;
        this.framesSinceOnset = 0;
        this.resetDipTracker(rmsVolume);
      }
    }
    this.lastStableFreq = frequency;

    this.port.postMessage({
      frequency,
      clarity,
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
    const half = N >> 1;
    const minTau = Math.max(2, Math.floor(sampleRate / this.maxFreq));
    const maxTau = Math.min(half - 2, Math.ceil(sampleRate / this.minFreq));
    if (minTau >= maxTau) return { frequency: 0, clarity: 0 };

    const yin = this.yinBuf;
    yin[0] = 1;
    let runningSum = 0;

    for (let tau = 1; tau <= maxTau + 1; tau++) {
      let sum = 0;
      for (let i = 0; i < half; i++) {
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
      if (globalMinVal < Math.min(0.34, this.yinThreshold * 1.25)) {
        bestTau = globalMinTau;
      } else {
        return { frequency: 0, clarity: 0 };
      }
    }

    for (const div of Array.of(3, 2)) {
      const candCenter = Math.round(bestTau / div);
      if (candCenter < minTau + 1) continue;
      const radius = Math.max(2, Math.round(candCenter * 0.06));
      const lo = Math.max(minTau + 1, candCenter - radius);
      const hi = Math.min(maxTau - 1, candCenter + radius);

      let localTau = -1;
      let localMin = 1;
      for (let k = lo; k <= hi; k++) {
        if (yin[k] <= yin[k - 1] && yin[k] <= yin[k + 1] && yin[k] < localMin) {
          localMin = yin[k];
          localTau = k;
        }
      }

      if (localTau !== -1) {
        const maxAllowed = div === 2 ? 0.38 : 0.25;
        const absLimit = Math.min(
          maxAllowed,
          this.yinThreshold * (div === 2 ? 1.35 : 0.88)
        );
        const relLimit =
          yin[bestTau] * Math.max(2.8, this.subharmonicTolerance) + 0.12;
        if (localMin <= Math.max(absLimit, Math.min(maxAllowed, relLimit))) {
          bestTau = localTau;
          break;
        }
      }
    }

    const refinedTau = this.refineTauParabolic(bestTau, maxTau);
    let frequency = sampleRate / refinedTau;
    if (frequency < this.minFreq || frequency > this.maxFreq) {
      return { frequency: 0, clarity: 0 };
    }
    let clarity = Math.max(0, Math.min(1, 1 - yin[bestTau]));

    if (frequency >= 68 && frequency <= 165 && bestTau >= minTau * 2 + 2) {
      const halfCenter = Math.round(bestTau * 0.5);
      const rad = Math.max(2, Math.round(halfCenter * 0.06));
      const lo = Math.max(minTau + 1, halfCenter - rad);
      const hi = Math.min(maxTau - 1, halfCenter + rad);
      let halfTau = halfCenter;
      let halfYin = yin[halfCenter];
      for (let k = lo; k <= hi; k++) {
        if (yin[k] < halfYin) {
          halfYin = yin[k];
          halfTau = k;
        }
      }

      if (halfYin < 0.52) {
        const p1 = this.measureTonePower(frequency, N);
        const p2 = this.measureTonePower(frequency * 2, N);
        const p3 = this.measureTonePower(frequency * 3, N);
        const p4 = this.measureTonePower(frequency * 4, N);
        const oddPower = p1 + p3 * 0.75;
        const evenPower = p2 + p4 * 0.75;

        if (evenPower > oddPower * 3.2 && p2 > p1 * 2.6) {
          const refinedHalf = this.refineTauParabolic(halfTau, maxTau);
          const candidateFreq = sampleRate / refinedHalf;
          if (candidateFreq >= this.minFreq && candidateFreq <= this.maxFreq) {
            frequency = candidateFreq;
            clarity = Math.max(clarity * 0.92, Math.min(1, 1 - halfYin));
          }
        }
      }
    }

    return { frequency, clarity };
  }

  measureTonePower(fh, N) {
    if (fh <= 0 || fh >= sampleRate * 0.45) return 0;
    const omega = (2 * Math.PI * fh) / sampleRate;
    const coeff = 2 * Math.cos(omega);
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < N; i++) {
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
