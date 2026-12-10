// AudioWorklet: YIN-Pitch, RMS, Onset, Spectral Centroid, Harmonic Ratio, Vibrato-Glättung.
// Instrumentneutral & Zero-Allocation im Echtzeit-Pfad (keine GC-Pausen).

const WIN = 2048;
const HOP = 1024;
const MAX_DIPS = 64;
const MAX_HIST = 16;

class PitchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(WIN);
    this.fill = 0;
    this.diff = new Float32Array(WIN / 2 + 2);
    this.rawDiff = new Float32Array(WIN / 2 + 2);
    this.re = new Float32Array(WIN);
    this.im = new Float32Array(WIN);
    this.hann = new Float32Array(WIN);
    for (let i = 0; i < WIN; i++) {
      this.hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1));
    }

    // Vorallozierte Puffer (verhindert Array-Allokationen pro Frame)
    this.dipTaus = new Int32Array(MAX_DIPS);
    this.dipVals = new Float32Array(MAX_DIPS);
    this.dipCount = 0;
    this.localSums = new Float32Array(9);

    this.histBuf = new Float32Array(MAX_HIST);
    this.sortBuf = new Float32Array(MAX_HIST);
    this.histLen = 0;
    this.histWrite = 0;

    // Konfiguration
    this.minFreq = 61;
    this.maxFreq = 2000;
    this.yinThreshold = 0.28;
    this.onsetMaxDiff = 0.18;
    this.historySize = 4;
    this.subharmonicTolerance = 1.5;
    this.rmsThreshold = 0.0075;

    // Zustand
    this.prevRms = 0;
    this.avgRms = 0;
    this.lastOnsetTime = -1;
    this.lastDetectedFreq = 0;
    this.lastYinVal = 1;
    this.suppressUntil = 0;

    this.port.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'suppress') {
        const until = currentTime * 1000 + Math.max(0, Number(m.ms) || 0);
        if (until > this.suppressUntil) this.suppressUntil = until;
        this.resetPitch();
        return;
      }
      if (m.type !== 'config') return;
      const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null);
      if (num(m.minFreq) !== null) this.minFreq = Math.max(25, Math.min(1000, Number(m.minFreq)));
      if (num(m.maxFreq) !== null) this.maxFreq = Math.max(200, Math.min(4500, Number(m.maxFreq)));
      if (num(m.yinThreshold) !== null) this.yinThreshold = Math.max(0.05, Math.min(0.6, Number(m.yinThreshold)));
      if (num(m.onsetMaxDiff) !== null) this.onsetMaxDiff = Math.max(0.05, Math.min(0.5, Number(m.onsetMaxDiff)));
      if (num(m.historySize) !== null) {
        const nextSize = Math.max(1, Math.min(MAX_HIST, Math.round(Number(m.historySize))));
        if (nextSize !== this.historySize) {
          this.historySize = nextSize;
          this.histLen = 0;
          this.histWrite = 0;
        }
      }
      if (num(m.subharmonicTolerance) !== null) this.subharmonicTolerance = Math.max(1, Number(m.subharmonicTolerance));
      if (num(m.rmsThreshold) !== null) this.rmsThreshold = Math.max(0.0005, Number(m.rmsThreshold));
    };
  }

  resetPitch() {
    this.histLen = 0;
    this.histWrite = 0;
    this.lastDetectedFreq = 0;
    this.lastYinVal = 1;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.fill++] = ch[i];
      if (this.fill === WIN) {
        this.analyze();
        this.buf.copyWithin(0, HOP);
        this.fill = WIN - HOP;
      }
    }
    return true;
  }

  analyze() {
    const x = this.buf;
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < WIN; i++) {
      const s = x[i];
      sum += s * s;
      const a = s < 0 ? -s : s;
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sum / WIN);

    // Anschlagserkennung: Pegelsprung gegenüber gleitendem Mittel
    let isNewOnset = false;
    const now = currentTime;
    const refractoryOk = this.lastOnsetTime < 0 || now - this.lastOnsetTime > 0.11;
    if (rms > this.rmsThreshold && refractoryOk && rms > this.avgRms * 1.75 + 0.0018 && rms > this.prevRms * 1.22) {
      isNewOnset = true;
      this.lastOnsetTime = now;
    }
    this.avgRms = this.avgRms * 0.72 + rms * 0.28;
    this.prevRms = rms;

    if (now * 1000 < this.suppressUntil || rms < this.rmsThreshold) {
      this.resetPitch();
      this.port.postMessage({
        frequency: 0,
        clarity: 0,
        rmsVolume: rms,
        rawPeak: peak,
        isNewOnset: false,
        spectralCentroid: 0,
        harmonicRatio: 0,
        highHarmonicRatio: 0
      });
      return;
    }

    const { freq, clarity } = this.yin(x);
    let frequency = 0;
    if (freq > 0) {
      frequency = this.smooth(freq);
      this.lastDetectedFreq = frequency;
    } else {
      this.resetPitch();
    }

    const spec = this.spectrum(x, frequency);
    this.port.postMessage({
      frequency,
      clarity,
      rmsVolume: rms,
      rawPeak: peak,
      isNewOnset: isNewOnset && frequency > 0,
      spectralCentroid: spec.centroid,
      harmonicRatio: spec.harmonic,
      highHarmonicRatio: spec.highHarmonic
    });
  }

  yin(buf) {
    const sr = sampleRate;
    const minFreq = this.minFreq;
    const maxFreq = Math.max(minFreq + 50, this.maxFreq);
    const minTau = Math.max(2, Math.floor(sr / maxFreq));
    const maxTau = Math.min(WIN / 2, Math.ceil(sr / minFreq));
    const winSize = WIN - maxTau;
    const sampleStep = sr >= 32000 ? 2 : 1;

    const diff = this.diff;
    const rawDiff = this.rawDiff;
    let runningSum = 0;
    diff[0] = 1;
    rawDiff[0] = 0;

    for (let tau = 1; tau <= maxTau; tau++) {
      let s = 0;
      for (let i = 0; i < winSize; i += sampleStep) {
        const d = buf[i] - buf[i + tau];
        s += d * d;
      }
      rawDiff[tau] = s;
      runningSum += s;
      diff[tau] = runningSum > 0 ? (s * tau) / runningSum : 1;
    }

    // Lokale Minima unterhalb yinThreshold ohne Heap-Allokation sammeln
    const thr = this.yinThreshold;
    const dipTaus = this.dipTaus;
    const dipVals = this.dipVals;
    let dipCount = 0;
    let globalMin = 1;

    for (let tau = minTau; tau <= maxTau; tau++) {
      const v = diff[tau];
      if (v < globalMin) globalMin = v;
      if (v < thr && (tau === minTau || v <= diff[tau - 1])) {
        while (tau + 1 <= maxTau && diff[tau + 1] < diff[tau]) {
          tau++;
          if (diff[tau] < globalMin) globalMin = diff[tau];
        }
        if (dipCount < MAX_DIPS) {
          dipTaus[dipCount] = tau;
          dipVals[dipCount] = diff[tau];
          dipCount++;
        }
      }
    }
    this.dipCount = dipCount;

    if (dipCount === 0) {
      this.lastYinVal = 1;
      return { freq: 0, clarity: Math.max(0, Math.min(1, 1 - globalMin)) };
    }

    // Erstes Minimum wählen, das annähernd so tief ist wie das globale Minimum
    const acceptLimit = Math.max(0.003, globalMin * this.subharmonicTolerance);
    let chosenIdx = 0;
    for (let i = 0; i < dipCount; i++) {
      if (dipVals[i] <= acceptLimit) {
        chosenIdx = i;
        break;
      }
    }

    const isFresh = this.histLen === 0;
    if (!isFresh && this.lastDetectedFreq > 0) {
      // Oktavsprung-Hysterese bei gehaltenem Ton
      const expected = sr / this.lastDetectedFreq;
      const maxVal = Math.max(globalMin * 3.0, thr * 0.85);
      for (let i = 0; i < dipCount; i++) {
        if (Math.abs(dipTaus[i] - expected) <= expected * 0.08 && dipVals[i] <= maxVal) {
          chosenIdx = i;
          break;
        }
      }
    } else if (isFresh) {
      // Erstansatz: Prüfe 4*tau, 3*tau und 2*tau auf echten Grundton statt Oberton
      const baseTau = dipTaus[chosenIdx];
      const baseVal = dipVals[chosenIdx];
      for (let mult = 4; mult >= 2; mult--) {
        const subTau = baseTau * mult;
        if (subTau > maxTau) continue;
        const tol = Math.max(2, subTau * 0.04);
        let found = false;
        for (let i = 0; i < dipCount; i++) {
          if (Math.abs(dipTaus[i] - subTau) <= tol && dipVals[i] <= baseVal * 1.15) {
            const f = sr / dipTaus[i];
            if (f >= minFreq && f <= maxFreq) {
              chosenIdx = i;
              found = true;
              break;
            }
          }
        }
        if (found) break;
      }
    }

    const chosenTau = dipTaus[chosenIdx];
    const chosenVal = dipVals[chosenIdx];

    // Kratz-Filter beim Erstansatz
    if (isFresh && chosenVal > this.onsetMaxDiff) {
      this.lastYinVal = 1;
      return { freq: 0, clarity: Math.max(0, Math.min(1, 1 - chosenVal)) };
    }

    this.lastYinVal = chosenVal;
    let exactTau = chosenTau;

    // Feinauflösung IMMER auf unverzerrter Roh-Energiesumme (vermeidet CMNDF-Parabel-Bias)
    if (chosenTau > 2 && chosenTau < maxTau) {
      if (sampleStep > 1) {
        const tLo = Math.max(1, chosenTau - 3);
        const tHi = Math.min(maxTau, chosenTau + 3);
        const exactWin = Math.min(winSize, WIN - tHi - 1);
        if (exactWin >= 64) {
          const sums = this.localSums;
          let minIdx = chosenTau - tLo;
          let minSum = Infinity;
          for (let t = tLo; t <= tHi; t++) {
            let s = 0;
            for (let i = 0; i < exactWin; i++) {
              const d = buf[i] - buf[i + t];
              s += d * d;
            }
            const k = t - tLo;
            sums[k] = s;
            if (t >= chosenTau - 2 && t <= chosenTau + 2 && s < minSum) {
              minSum = s;
              minIdx = k;
            }
          }
          const count = tHi - tLo + 1;
          const s0 = minIdx > 0 ? sums[minIdx - 1] : sums[minIdx];
          const s1 = sums[minIdx];
          const s2 = minIdx + 1 < count ? sums[minIdx + 1] : sums[minIdx];
          const den = 2 * (2 * s1 - s2 - s0);
          const adj = den !== 0 ? (s2 - s0) / den : 0;
          exactTau = tLo + minIdx + (Number.isFinite(adj) ? Math.max(-1, Math.min(1, adj)) : 0);
        }
      } else {
        const s0 = rawDiff[chosenTau - 1];
        const s1 = rawDiff[chosenTau];
        const s2 = rawDiff[chosenTau + 1];
        const den = 2 * (2 * s1 - s2 - s0);
        const adj = den !== 0 ? (s2 - s0) / den : 0;
        exactTau = chosenTau + (Number.isFinite(adj) ? Math.max(-1, Math.min(1, adj)) : 0);
      }
    }

    return { freq: sr / exactTau, clarity: Math.max(0, Math.min(1, 1 - chosenVal)) };
  }

  // Allokationsfreie Median-Glättung mit Sofort-Reset bei sauberem Tonsprung > 70 Cent
  smooth(freq) {
    if (this.histLen > 0 && this.lastYinVal <= 0.18) {
      const prev = this.computeHistoryMedian();
      if (prev > 0 && Math.abs(1200 * Math.log2(freq / prev)) > 70) {
        this.histLen = 0;
        this.histWrite = 0;
      }
    }
    this.histBuf[this.histWrite] = freq;
    this.histWrite = (this.histWrite + 1) % this.historySize;
    if (this.histLen < this.historySize) this.histLen++;
    return this.computeHistoryMedian();
  }

  computeHistoryMedian() {
    const n = this.histLen;
    if (n === 0) return 0;
    if (n === 1) return this.histBuf[0];
    const s = this.sortBuf;
    for (let i = 0; i < n; i++) s[i] = this.histBuf[i];
    // Insertion-Sort für n <= 16 (schneller als Array.sort und ohne Heap)
    for (let i = 1; i < n; i++) {
      const key = s[i];
      let j = i - 1;
      while (j >= 0 && s[j] > key) {
        s[j + 1] = s[j];
        j--;
      }
      s[j + 1] = key;
    }
    const m = n >> 1;
    return n & 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
  }

  spectrum(x, f0) {
    const re = this.re;
    const im = this.im;
    for (let i = 0; i < WIN; i++) {
      re[i] = x[i] * this.hann[i];
      im[i] = 0;
    }
    fft(re, im);

    const bins = WIN >> 1;
    const binHz = sampleRate / WIN;
    // Rumpeln unterhalb 40 Hz ausblenden, damit Bogen-Aufsetzer das Spektrum nicht verzerren
    const minBin = Math.max(1, Math.floor(40 / binHz));
    let tot = 0;
    let weighted = 0;
    for (let k = minBin; k < bins; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      tot += p;
      weighted += p * k * binHz;
    }
    const centroid = tot > 0 ? weighted / tot : 0;

    let harmonic = 0;
    let highHarmonic = 0;
    if (f0 > 0 && tot > 0) {
      let hs = 0;
      let highHs = 0;
      const nyq = sampleRate * 0.5;
      for (let h = 1; h <= 20 && f0 * h < nyq - binHz * 2; h++) {
        const exactBin = (f0 * h) / binHz;
        const kLow = Math.max(minBin, Math.floor(exactBin) - 1);
        const kHigh = Math.min(bins - 1, Math.ceil(exactBin) + 1);
        let partialEnergy = 0;
        for (let j = kLow; j <= kHigh; j++) {
          partialEnergy += re[j] * re[j] + im[j] * im[j];
        }
        hs += partialEnergy;
        if (h >= 5) highHs += partialEnergy;
      }
      harmonic = Math.max(0, Math.min(1, hs / tot));
      highHarmonic = hs > 0 ? Math.max(0, Math.min(1, highHs / hs)) : 0;
    }
    return { centroid, harmonic, highHarmonic };
  }
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

registerProcessor('pitch-processor', PitchProcessor);
