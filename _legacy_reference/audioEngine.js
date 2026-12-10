export class CelloAudioEngine {
    constructor(onPitchDetected, onLevelUpdate = null) {
        this.audioCtx = null;
        this.analyser = null;
        this.gainNode = null;
        this.inputMerger = null;
        this.mediaStream = null;
        this.isRunning = false;
        this.onPitchDetected = onPitchDetected;
        this.onLevelUpdate = onLevelUpdate;

        this.referenceA4 = 442;
        this.instrumentType = 'cello';
        this.inputProfile = 'acoustic';
        this.subharmonicTolerance = 2.5;
        this.highpassFilter = null;
        this.lowShelfFilter = null;
        this.lowpassFilter = null;
        this.yinDiffBuffer = new Float32Array(2049);
        this.allowedMidiNotes = new Array();
        this.targetMidiNote = null;
        this.mode = 'position';

        // Optimiert für akustisches Cello auf dem Notenständer (iPad/iPhone)
        this.micGain = 3;         // 3x Vorverstärkung für eingebaute Mikrofone
        this.baseRmsThreshold = 0.0075; // Stille-Schwelle gegen Raumrauschen / Brummen
        this.noiseGateScale = 1.0;
        this.rmsThreshold = this.baseRmsThreshold * this.noiseGateScale;
        this.yinThreshold = 0.28;  // Tolerant gegenüber Raumhall, blockt aber unharmonisches Rauschen
        this.maxCentDeviation = 125; // Verwirft unplausible Rausch-Ausreißer (> 1,25 Halbtöne neben Ziel/Lage)
        this.calibrationProfile = null;
        this.customOnsetMaxDiff = null;
        this.customLowShelfDelta = 0;

        this.pitchHistory = new Array();
        this.historySize = 4;
        this.lastDetectedFreq = 0;
        this.lastYinVal = 1;
        this.allowOctaveMatch = false;
        this.vibratoSmoothing = false;
        this.lastDisplayMidi = null;
        this.displayCentBuffer = new Array();
        this.isCalibratingNoise = false;
        this.calibrationRmsSamples = new Array();
        this.isCapturingGainSamples = false;
        this.gainSampleRecords = new Array();
        this.gainCaptureAbort = null;
        this.gainWaitHandler = null;
        this.gainWaitSkip = null;
        this.lastRawRms = 0;
        this.lastRawPeak = 0;
        this.lastLevelPercent = 0;
        this.gradualToneNodes = null;
        this.toneCtx = null;
        this.lastDetectRunMs = 0;
        this.detectIntervalMs = 32; // ~30 Hz verhindert Hauptthread-Überlastung auf 60/120-Hz-Displays
        this.isProcessingPaused = false;
        this.detectRafId = null;
        this.pitchSuppressUntilMs = 0;
        this.gameLatencyMode = false;
        this.onPreSteer = null;
    }

    setGameLatencyMode(enabled = false) {
        const next = Boolean(enabled);
        if (next === this.gameLatencyMode) return;
        this.gameLatencyMode = next;
        if (next) {
            this.detectIntervalMs = 18; // ~55 Hz schnelle Spiel-Reaktion auch für Cello
            this.historySize = 2;
        } else {
            this.setInstrumentType(this.instrumentType);
        }
    }

    suppressPitchForMs(ms = 380) {
        const dur = Math.max(0, Number(ms) || 0);
        if (!dur) return;
        const targetUntil = performance.now() + dur;
        if (targetUntil > this.pitchSuppressUntilMs) {
            this.pitchSuppressUntilMs = targetUntil;
        }
        this.pitchHistory = new Array();
    }

    setReferenceFrequency(freq) {
        this.referenceA4 = Number(freq);
    }

    setMicGain(gainValue) {
        this.micGain = Math.max(0.5, Math.min(15.0, Number(gainValue) || 1.0));
        if (this.gainNode && this.audioCtx) {
            this.gainNode.gain.setValueAtTime(this.micGain, this.audioCtx.currentTime);
        }
    }

    setBaseRmsThreshold(val) {
        const clean = Math.max(0.003, Math.min(0.1, Number(val) || 0.0075));
        this.baseRmsThreshold = clean;
        this.rmsThreshold = this.baseRmsThreshold * this.noiseGateScale;
    }

    abortGainSampleCapture() {
        if (this.gainCaptureAbort) {
            const abortFn = this.gainCaptureAbort;
            this.gainCaptureAbort = null;
            abortFn();
        }
        this.gainWaitHandler = null;
        this.gainWaitSkip = null;
        this.isCapturingGainSamples = false;
        this.gainSampleRecords = new Array();
    }

    skipGainSignalWait() {
        if (typeof this.gainWaitSkip === 'function') {
            this.gainWaitSkip();
        }
    }

    waitForAudioSignal({ settleMs = 350, timeoutMs = 45000, onTick = null } = {}) {
        this.abortGainSampleCapture();
        return new Promise((resolve) => {
            const started = performance.now();
            const settleRms = new Array();
            const settlePeaks = new Array();
            const seedBuffer = new Array();
            let baselineReady = false;
            let ambientRms = 0.0005;
            let ambientPeak = 0.002;
            let pitchStreak = 0;
            let rmsStreak = 0;
            let latestLevel = 0;
            let finished = false;
            let timeoutId = null;

            const finalize = ({ aborted = false, timedOut = false, detected = false, skipped = false } = {}) => {
                if (finished) return;
                finished = true;
                if (timeoutId) clearTimeout(timeoutId);
                if (tickId) clearInterval(tickId);
                if (this.gainCaptureAbort === abortHandler) this.gainCaptureAbort = null;
                this.gainWaitHandler = null;
                this.gainWaitSkip = null;
                const seeds = detected ? seedBuffer.slice(-5) : new Array();
                resolve({ aborted, timedOut, detected, skipped, seedRecords: seeds });
            };

            const abortHandler = () => finalize({ aborted: true });
            this.gainCaptureAbort = abortHandler;
            this.gainWaitSkip = () => finalize({ skipped: true });

            if (onTick) onTick({ elapsedMs: 0, timeoutMs, levelPercent: 0 });
            const tickId = onTick ? setInterval(() => {
                if (finished) return;
                onTick({
                    elapsedMs: performance.now() - started,
                    timeoutMs,
                    levelPercent: latestLevel
                });
            }, 150) : null;

            this.gainWaitHandler = ({ rawRms = 0, rawPeak = 0, freq = -1, yinVal = 1, levelPercent = 0 }) => {
                if (finished) return;
                latestLevel = levelPercent;
                const elapsed = performance.now() - started;

                if (elapsed < settleMs) {
                    settleRms.push(rawRms);
                    settlePeaks.push(rawPeak);
                    return;
                }

                if (!baselineReady) {
                    baselineReady = true;
                    const sortedRms = settleRms.slice().sort((a, b) => a - b);
                    const sortedPeaks = settlePeaks.slice().sort((a, b) => a - b);
                    if (sortedRms.length > 0) {
                        ambientRms = sortedRms[Math.floor(sortedRms.length * 0.70)] || 0.0005;
                    }
                    if (sortedPeaks.length > 0) {
                        ambientPeak = sortedPeaks[Math.floor(sortedPeaks.length * 0.80)] || 0.002;
                    }
                }

                const rmsJumpThresh = Math.max(0.0018, ambientRms * 2.35);
                const peakJumpThresh = Math.max(0.006, ambientPeak * 1.9);
                const hasTonalPitch = freq > 0 && yinVal <= 0.35;
                const hasSignalJump = rawRms >= rmsJumpThresh && rawPeak >= peakJumpThresh;

                if (hasTonalPitch) {
                    pitchStreak += 1;
                    seedBuffer.push({ rawRms, rawPeak });
                } else {
                    pitchStreak = Math.max(0, pitchStreak - 1);
                }

                if (hasSignalJump) {
                    rmsStreak += 1;
                    if (!hasTonalPitch) seedBuffer.push({ rawRms, rawPeak });
                } else {
                    rmsStreak = Math.max(0, rmsStreak - 1);
                }

                if (seedBuffer.length > 8) seedBuffer.shift();

                if (pitchStreak >= 2 || rmsStreak >= 4) {
                    finalize({ detected: true });
                }
            };

            timeoutId = setTimeout(() => finalize({ timedOut: true }), timeoutMs);
        });
    }

    captureAudioSampleWindow(durationMs = 2500, onTick = null, seedRecords = new Array()) {
        this.abortGainSampleCapture();
        return new Promise((resolve) => {
            this.gainSampleRecords = Array.isArray(seedRecords) ? seedRecords.slice() : new Array();
            this.isCapturingGainSamples = true;
            const started = performance.now();
            let finished = false;
            let timeoutId = null;
            if (onTick) onTick(0, durationMs);
            const tickId = onTick ? setInterval(() => {
                if (finished) return;
                const elapsed = Math.min(durationMs, performance.now() - started);
                onTick(elapsed, durationMs);
            }, 150) : null;

            const finalize = (aborted = false) => {
                if (finished) return;
                finished = true;
                if (timeoutId) clearTimeout(timeoutId);
                if (tickId) clearInterval(tickId);
                if (this.gainCaptureAbort === abortHandler) this.gainCaptureAbort = null;
                this.isCapturingGainSamples = false;
                const records = aborted ? new Array() : this.gainSampleRecords.slice();
                this.gainSampleRecords = new Array();
                if (!aborted && onTick) onTick(durationMs, durationMs);
                resolve(records);
            };
            const abortHandler = () => finalize(true);
            this.gainCaptureAbort = abortHandler;
            timeoutId = setTimeout(() => finalize(false), durationMs);
        });
    }

    computeOptimalGain(playRecords = new Array(), quietRecords = new Array()) {
        const playRms = playRecords.map(r => r.rawRms).filter(v => Number.isFinite(v)).sort((a, b) => a - b);
        const playPeaks = playRecords.map(r => r.rawPeak).filter(v => Number.isFinite(v)).sort((a, b) => a - b);
        const quietRms = quietRecords.map(r => r.rawRms).filter(v => Number.isFinite(v)).sort((a, b) => a - b);

        const activePlay = playRms.filter(v => v > 0.0003);
        const usedPlay = activePlay.length >= 4 ? activePlay : playRms;

        if (usedPlay.length === 0) {
            return { optimalGain: 5.0, recommendedThreshold: 0.0065, weakSignal: true, playPostRms: 0, noisePostRms: 0 };
        }

        const p90Play = usedPlay[Math.min(usedPlay.length - 1, Math.floor(usedPlay.length * 0.90))];
        const p95Peak = playPeaks.length > 0
            ? playPeaks[Math.min(playPeaks.length - 1, Math.floor(playPeaks.length * 0.95))]
            : (p90Play * 2.5);

        const weakSignal = p90Play < 0.0006;
        let idealGain = weakSignal ? 8.0 : (0.155 / p90Play);
        if (p95Peak > 0.002) {
            const peakCap = 0.78 / p95Peak;
            idealGain = Math.min(idealGain, Math.max(1.0, peakCap));
        }
        const optimalGain = Math.max(1.0, Math.min(12.0, Math.round(idealGain * 2) / 2));

        const p80QuietRaw = quietRms.length > 0
            ? quietRms[Math.min(quietRms.length - 1, Math.floor(quietRms.length * 0.80))]
            : (p90Play * 0.12);

        const playPostRms = p90Play * optimalGain;
        const noisePostRms = p80QuietRaw * optimalGain;
        const rawThresh = Math.max(0.0045, noisePostRms * 1.45);
        const maxSafeThresh = playPostRms > 0.02 ? playPostRms * 0.42 : 0.06;
        const recommendedThreshold = Math.max(0.0045, Math.min(0.06, Number(Math.min(rawThresh, maxSafeThresh).toFixed(4))));

        return {
            optimalGain,
            recommendedThreshold,
            weakSignal,
            playPostRms: Number(playPostRms.toFixed(4)),
            noisePostRms: Number(noisePostRms.toFixed(4))
        };
    }
    
    setNoiseGate(scale) {
        this.noiseGateScale = Math.max(0.4, Math.min(4.0, Number(scale) || 1.0));
        this.rmsThreshold = this.baseRmsThreshold * this.noiseGateScale;
    }

    getPreFilterSettings() {
        const hpFreq = this.instrumentType === 'guitar' ? 65 : 45;
        const lpFreq = this.instrumentType === 'piano'
            ? 3200
            : (this.instrumentType === 'guitar' ? 2200 : 1350);
        const shelfFreq = this.instrumentType === 'guitar' ? 140 : 135;
        const baseShelf = (this.inputProfile === 'ecello' || this.instrumentType === 'piano')
            ? 0
            : (this.instrumentType === 'guitar' ? 2.5 : 4.5);
        const shelfGain = Math.max(0, Math.min(8.0, baseShelf + (this.customLowShelfDelta || 0)));
        return { hpFreq, lpFreq, shelfFreq, shelfGain };
    }

    computeStringCalibration(stringSamplesMap = {}, { instrument = 'cello', nominalA4 = this.referenceA4 || 442 } = {}) {
        const entries = Object.values(stringSamplesMap || {}).filter(e => e && Number.isFinite(e.midi) && e.freqHz > 0);
        if (entries.length === 0) return null;

        const centsList = entries.map(e => Number(e.cents) || 0).sort((a, b) => a - b);
        const avgCentsOffset = Number((centsList.reduce((s, v) => s + v, 0) / centsList.length).toFixed(1));
        const medianCents = centsList[Math.floor(centsList.length / 2)] || 0;
        const rawA4 = nominalA4 * Math.pow(2, medianCents / 1200);
        const estimatedA4Hz = Math.max(430, Math.min(455, Math.round(rawA4 * 2) / 2));

        const rmsVals = entries.map(e => Number(e.rawRms) || 0).filter(v => v > 0);
        const minRawRms = rmsVals.length > 0 ? Math.min(...rmsVals) : 0.002;
        const g = Math.max(0.5, this.micGain || 3.0);
        const safeCeiling = minRawRms * g * 0.45;
        const recommendedBaseRms = Number(Math.max(0.0035, Math.min(0.015, safeCeiling)).toFixed(4));

        // Tiefen-zu-Höhen-Balance der leeren Saiten prüfen (für Low-Shelf-Boost)
        const sortedByMidi = entries.slice().sort((a, b) => a.midi - b.midi);
        const lowRms = sortedByMidi[0]?.rawRms || 0;
        const highRms = sortedByMidi[sortedByMidi.length - 1]?.rawRms || 0;
        let lowShelfBoostDelta = 0;
        if (lowRms > 0 && highRms > 0 && (lowRms / highRms) < 0.72) {
            lowShelfBoostDelta = Number(Math.min(2.8, ((0.72 - (lowRms / highRms)) * 6.5)).toFixed(1));
        }

        const yinVals = entries.map(e => Number(e.yinVal) || 0.05).sort((a, b) => a - b);
        const medYin = yinVals[Math.floor(yinVals.length / 2)] || 0.06;
        const yinThreshold = Number(Math.max(0.24, Math.min(0.35, medYin * 3.1 + 0.14)).toFixed(2));
        const onsetMaxDiff = Number(Math.max(0.15, Math.min(0.24, medYin * 2.4 + 0.09)).toFixed(2));

        const openStrings = {};
        for (const e of entries) {
            openStrings[e.midi] = {
                midi: e.midi,
                freqHz: Number(e.freqHz.toFixed(2)),
                cents: Math.round(e.cents),
                rawRms: Number((e.rawRms || 0).toFixed(5)),
                yinVal: Number((e.yinVal || 0).toFixed(3))
            };
        }

        return {
            instrument,
            stringsCount: entries.length,
            nominalA4,
            estimatedA4Hz,
            avgCentsOffset,
            recommendedBaseRms,
            lowShelfBoostDelta,
            yinThreshold,
            onsetMaxDiff,
            openStrings,
            calibratedAt: Date.now()
        };
    }

    applyInstrumentCalibration(cal = null) {
        this.calibrationProfile = cal || null;
        if (!cal) {
            this.yinThreshold = 0.28;
            this.customOnsetMaxDiff = null;
            this.customLowShelfDelta = 0;
            this.syncPreFilterChain();
            return;
        }
        if (Number.isFinite(cal.yinThreshold)) {
            this.yinThreshold = Math.max(0.22, Math.min(0.36, cal.yinThreshold));
        }
        if (Number.isFinite(cal.onsetMaxDiff)) {
            this.customOnsetMaxDiff = Math.max(0.14, Math.min(0.25, cal.onsetMaxDiff));
        }
        if (Number.isFinite(cal.lowShelfBoostDelta)) {
            this.customLowShelfDelta = Math.max(0, Math.min(3.0, cal.lowShelfBoostDelta));
        }
        if (Number.isFinite(cal.recommendedBaseRms) && cal.recommendedBaseRms > 0) {
            // Nur sanft nach unten absichern, damit leise Leersaiten nicht abgeschnitten werden
            if (this.baseRmsThreshold > cal.recommendedBaseRms) {
                this.setBaseRmsThreshold(cal.recommendedBaseRms);
            }
        }
        this.syncPreFilterChain();
    }

    syncPreFilterChain() {
        if (!this.audioCtx || this.audioCtx.state === 'closed') return;
        const { hpFreq, lpFreq, shelfFreq, shelfGain } = this.getPreFilterSettings();
        const now = this.audioCtx.currentTime;
        if (this.highpassFilter) {
            this.highpassFilter.frequency.setValueAtTime(hpFreq, now);
        }
        if (this.lowShelfFilter) {
            this.lowShelfFilter.frequency.setValueAtTime(shelfFreq, now);
            this.lowShelfFilter.gain.setValueAtTime(shelfGain, now);
        }
        if (this.lowpassFilter) {
            this.lowpassFilter.frequency.setValueAtTime(lpFreq, now);
        }
    }

    setInputProfile(profile) {
        this.inputProfile = profile === 'ecello' ? 'ecello' : 'acoustic';
        if (this.inputProfile === 'ecello') {
            this.baseRmsThreshold = 0.010;  // Filtert Kabel-/Bogen-Nebengeräusche sauber aus
            this.yinThreshold = 0.22;  // Strenge Tonreinheit für direktes Line-Signal
        } else {
            // Standard: 'acoustic' (eingebautes Mikrofon)
            this.baseRmsThreshold = 0.0075;
            this.yinThreshold = 0.28;
        }
        this.rmsThreshold = this.baseRmsThreshold * this.noiseGateScale;
        this.syncPreFilterChain();
    }

    setInstrumentType(instrument = 'cello') {
        this.instrumentType = instrument;
        if (instrument === 'guitar') {
            this.detectIntervalMs = 18; // ~55 Hz für schnelle Zupf-Ansprache
            this.yinThreshold = 0.30;
            this.historySize = 2;
            this.subharmonicTolerance = 2.2;
        } else if (instrument === 'piano') {
            this.detectIntervalMs = 18; // ~55 Hz für schnelle Tasten-Ansprache
            this.yinThreshold = 0.29;
            this.historySize = 2;
            this.subharmonicTolerance = 2.0;
        } else {
            this.detectIntervalMs = this.gameLatencyMode ? 18 : 32; // ~55 Hz im Spielmodus, ~31 Hz für ruhige Intonations-Analyse
            this.yinThreshold = this.inputProfile === 'ecello' ? 0.22 : 0.28;
            this.historySize = this.gameLatencyMode ? 2 : 4;
            this.subharmonicTolerance = 2.5;
        }
        this.syncPreFilterChain();
        this.pitchHistory = new Array();
        this.lastDetectedFreq = 0;
    }

    setStabilityLevel(level) {
        const val = Number(level);
        this.historySize = Math.max(2, Math.min(10, Math.round(val / 2)));
    }

    setOctaveMatch(enabled) {
        this.allowOctaveMatch = Boolean(enabled);
        this.pitchHistory = new Array();
    }

    resetPitchHistory() {
        this.pitchHistory = new Array();
        this.displayCentBuffer = new Array();
        this.lastDisplayMidi = null;
        this.lastDetectedFreq = 0;
        this.lastYinVal = 1;
    }

    setVibratoSmoothing(enabled) {
        this.vibratoSmoothing = Boolean(enabled);
        this.displayCentBuffer = new Array();
        this.lastDisplayMidi = null;
    }

    isStreamHealthy() {
        if (!this.isRunning || !this.mediaStream) return false;
        const tracks = this.mediaStream.getAudioTracks();
        return tracks.length > 0 && tracks.some(t => t.readyState === 'live');
    }

    async ensureResumed() {
        if (this.audioCtx && this.audioCtx.state === 'suspended') {
            try {
                await this.audioCtx.resume();
            } catch (_) {}
        }
    }

    calibrateNoiseFloor(durationMs = 2000) {
        return new Promise((resolve) => {
            this.calibrationRmsSamples = new Array();
            this.isCalibratingNoise = true;
            setTimeout(() => {
                this.isCalibratingNoise = false;
                const samples = this.calibrationRmsSamples.slice().sort((a, b) => a - b);
                this.calibrationRmsSamples = new Array();
                if (samples.length === 0) {
                    resolve({ threshold: this.rmsThreshold, noiseRms: 0 });
                    return;
                }
                const p95Idx = Math.min(samples.length - 1, Math.floor(samples.length * 0.95));
                const p95 = samples[p95Idx];
                this.baseRmsThreshold = Math.max(0.004, Math.min(0.08, Number((p95 * 1.45).toFixed(4))));
                this.noiseGateScale = 1.0;
                this.rmsThreshold = this.baseRmsThreshold;
                resolve({ threshold: this.rmsThreshold, noiseRms: p95 });
            }, durationMs);
        });
    }

    getOutputAudioContext() {
        if (this.audioCtx && this.audioCtx.state !== 'closed') {
            if (this.audioCtx.state === 'suspended') this.audioCtx.resume().catch(() => {});
            return this.audioCtx;
        }
        if (!this.toneCtx || this.toneCtx.state === 'closed') {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return null;
            this.toneCtx = new Ctx();
        }
        if (this.toneCtx.state === 'suspended') {
            this.toneCtx.resume().catch(() => {});
        }
        return this.toneCtx;
    }

    playReferenceTone(midi, durationSec = 0.9) {
        try {
            const ctx = this.getOutputAudioContext();
            if (!ctx) return;

            const now = ctx.currentTime;
            const freq = this.midiToFreq(midi);
            const osc = ctx.createOscillator();
            const sub = ctx.createOscillator();
            const filter = ctx.createBiquadFilter();
            const gain = ctx.createGain();

            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(freq, now);
            sub.type = 'triangle';
            sub.frequency.setValueAtTime(freq, now);

            filter.type = 'lowpass';
            filter.frequency.setValueAtTime(Math.min(3500, freq * 3.8), now);

            gain.gain.setValueAtTime(0.001, now);
            gain.gain.linearRampToValueAtTime(0.16, now + 0.04);
            gain.gain.setValueAtTime(0.15, Math.max(now + 0.05, now + durationSec - 0.12));
            gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

            osc.connect(filter);
            sub.connect(filter);
            filter.connect(gain);
            gain.connect(ctx.destination);

            osc.start(now);
            sub.start(now);
            osc.stop(now + durationSec + 0.02);
            sub.stop(now + durationSec + 0.02);
        } catch (e) {
            console.warn('Referenzton fehlgeschlagen:', e);
        }
    }

    startGradualReferenceTone(midi, { fadeInSec = 2.4, maxGain = 0.16, holdSec = 5.0 } = {}) {
        this.stopGradualReferenceTone();
        try {
            const ctx = this.getOutputAudioContext();
            if (!ctx) return;

            const now = ctx.currentTime;
            const freq = this.midiToFreq(midi);
            const osc = ctx.createOscillator();
            const sub = ctx.createOscillator();
            const filter = ctx.createBiquadFilter();
            const gain = ctx.createGain();

            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(freq, now);
            sub.type = 'triangle';
            sub.frequency.setValueAtTime(freq, now);

            filter.type = 'lowpass';
            filter.frequency.setValueAtTime(Math.min(3200, freq * 3.5), now);

            const totalDur = fadeInSec + holdSec;
            gain.gain.setValueAtTime(0.0005, now);
            gain.gain.linearRampToValueAtTime(maxGain * 0.25, now + fadeInSec * 0.45);
            gain.gain.linearRampToValueAtTime(maxGain, now + fadeInSec);
            gain.gain.setValueAtTime(maxGain, now + totalDur - 0.18);
            gain.gain.exponentialRampToValueAtTime(0.0005, now + totalDur);

            osc.connect(filter);
            sub.connect(filter);
            filter.connect(gain);
            gain.connect(ctx.destination);

            osc.start(now);
            sub.start(now);
            osc.stop(now + totalDur + 0.03);
            sub.stop(now + totalDur + 0.03);

            const cleanupTimer = setTimeout(() => {
                if (this.gradualToneNodes && this.gradualToneNodes.osc === osc) {
                    this.gradualToneNodes = null;
                }
            }, (totalDur + 0.1) * 1000);

            this.gradualToneNodes = { ctx, osc, sub, gain, cleanupTimer };
        } catch (e) {
            console.warn('Sanfter Referenzton fehlgeschlagen:', e);
        }
    }

    stopGradualReferenceTone() {
        const nodes = this.gradualToneNodes;
        if (!nodes) return;
        this.gradualToneNodes = null;
        if (nodes.cleanupTimer) clearTimeout(nodes.cleanupTimer);
        try {
            const { ctx, osc, sub, gain } = nodes;
            if (ctx && ctx.state !== 'closed') {
                const now = ctx.currentTime;
                gain.gain.cancelScheduledValues(now);
                gain.gain.setValueAtTime(Math.max(0.0005, gain.gain.value), now);
                gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.045);
                osc.stop(now + 0.055);
                sub.stop(now + 0.055);
            }
        } catch (_) {
            // Bereits gestoppt
        }
    }

    setFilterContext(mode, midiPool, singleTarget = null) {
        this.mode = mode;
        this.allowedMidiNotes = midiPool;
        this.targetMidiNote = singleTarget;
        this.pitchHistory = new Array();
    }

    midiToFreq(midi) {
        return this.referenceA4 * Math.pow(2, (midi - 69) / 12);
    }

    async getAudioInputDevices() {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
            return new Array();
        }
        if (!this.mediaStream && typeof navigator.mediaDevices.getUserMedia === 'function') {
            try {
                const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true });
                tempStream.getTracks().forEach(t => t.stop());
            } catch (_) {}
        }

        const devices = await navigator.mediaDevices.enumerateDevices();
        return devices.filter(d => d.kind === 'audioinput');
    }

    async requestMicrophoneStream(deviceId = '') {
        if (typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
            throw new Error('Mikrofon-API wird nicht unterstützt oder erfordert HTTPS / localhost (Chrome, Edge, Firefox, Safari).');
        }
        const rawConstraints = {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false
        };
        const candidates = new Array();
        if (deviceId) {
            candidates.push({ audio: Object.assign({ deviceId: { exact: deviceId } }, rawConstraints) });
        }
        candidates.push({ audio: rawConstraints });
        candidates.push({ audio: true });

        let lastErr = null;
        for (const constraint of candidates) {
            try {
                return await navigator.mediaDevices.getUserMedia(constraint);
            } catch (err) {
                lastErr = err;
                if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError' || err.name === 'SecurityError')) {
                    throw err;
                }
            }
        }
        throw lastErr || new Error('Kein nutzbares Mikrofon gefunden.');
    }

    async start(deviceId = '') {
        if (this.isRunning) {
            this.stop();
        }
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) {
            throw new Error('Web Audio API wird von diesem Browser nicht unterstützt.');
        }
        this.audioCtx = new Ctx();
        if (this.audioCtx.state === 'suspended') {
            await this.audioCtx.resume();
        }

        const mockFreqParam = typeof window !== 'undefined'
            ? Number(new URLSearchParams(window.location.search).get('mockAudio'))
            : NaN;
        if (Number.isFinite(mockFreqParam) && mockFreqParam > 0) {
            const dest = this.audioCtx.createMediaStreamDestination();
            const osc = this.audioCtx.createOscillator();
            const mockGain = this.audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(mockFreqParam, this.audioCtx.currentTime);
            mockGain.gain.setValueAtTime(0.25, this.audioCtx.currentTime);
            osc.connect(mockGain);
            mockGain.connect(dest);
            osc.start();
            this._mockOsc = osc;
            this.mediaStream = dest.stream;
        } else {
            this.mediaStream = await this.requestMicrophoneStream(deviceId);
        }

        const source = this.audioCtx.createMediaStreamSource(this.mediaStream);

        // Software-Vorverstärker für iPad/iPhone Mikrofone auf dem Notenständer
        this.gainNode = this.audioCtx.createGain();
        this.gainNode.gain.value = this.micGain;

        // Bandpass- & Tiefton-Filter dynamisch ans gewählte Instrument/Mikro-Profil anpassen
        const { hpFreq, lpFreq, shelfFreq, shelfGain } = this.getPreFilterSettings();

        const highpass = this.audioCtx.createBiquadFilter();
        highpass.type = 'highpass';
        highpass.frequency.value = hpFreq;
        this.highpassFilter = highpass;

        // Sanfter Low-Shelf-Boost hebt schwache C2/G2-Grundwellen kleiner iPad-/Handy-Mikros an
        const lowShelf = this.audioCtx.createBiquadFilter();
        lowShelf.type = 'lowshelf';
        lowShelf.frequency.value = shelfFreq;
        lowShelf.gain.value = shelfGain;
        this.lowShelfFilter = lowShelf;

        const lowpass = this.audioCtx.createBiquadFilter();
        lowpass.type = 'lowpass';
        lowpass.frequency.value = lpFreq;
        this.lowpassFilter = lowpass;

        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 4096;

        const merger = this.audioCtx.createChannelMerger(1);
        this.inputMerger = merger;
        source.connect(merger);
        merger.connect(this.gainNode);
        this.gainNode.connect(highpass);
        highpass.connect(lowShelf);
        lowShelf.connect(lowpass);
        lowpass.connect(this.analyser);

        this.isRunning = true;
        this.isProcessingPaused = false;
        this.lastDetectedFreq = 0;
        this.lastYinVal = 1;
        this.buffer = new Float32Array(this.analyser.fftSize);
        this.scheduleDetectLoop(true);
    }

    scheduleDetectLoop(immediate = false) {
        if (!this.isRunning || this.isProcessingPaused) return;
        if (this.detectRafId !== null) {
            cancelAnimationFrame(this.detectRafId);
            this.detectRafId = null;
        }
        if (immediate) {
            this.detectLoop();
        } else {
            this.detectRafId = requestAnimationFrame(() => {
                this.detectRafId = null;
                this.detectLoop();
            });
        }
    }

    setProcessingPaused(paused) {
        const next = Boolean(paused);
        if (this.isProcessingPaused === next) return;
        this.isProcessingPaused = next;
        if (next) {
            if (this.detectRafId !== null) {
                cancelAnimationFrame(this.detectRafId);
                this.detectRafId = null;
            }
            this.pitchHistory = new Array();
            this.lastDetectedFreq = 0;
            this.lastYinVal = 1;
            if (this.onLevelUpdate) this.onLevelUpdate(0);
        } else if (this.isRunning) {
            this.lastDetectRunMs = 0;
            this.scheduleDetectLoop(false);
        }
    }

    stop() {
        this.stopGradualReferenceTone();
        this.isRunning = false;
        this.isProcessingPaused = false;
        if (this.detectRafId !== null) {
            cancelAnimationFrame(this.detectRafId);
            this.detectRafId = null;
        }
        this.inputMerger = null;
        this.highpassFilter = null;
        this.lowShelfFilter = null;
        this.lowpassFilter = null;
        this.lastDetectedFreq = 0;
        this.lastYinVal = 1;
        if (this._mockOsc) {
            try { this._mockOsc.stop(); } catch (_) {}
            this._mockOsc = null;
        }
        if (this.mediaStream) {
            this.mediaStream.getTracks().forEach(t => t.stop());
            this.mediaStream = null;
        }
        if (this.audioCtx) {
            if (this.audioCtx.state !== 'closed') {
                this.audioCtx.close().catch(() => {});
            }
            this.audioCtx = null;
        }
        if (this.onLevelUpdate) this.onLevelUpdate(0);
    }

    playSuccessBeep() {
        try {
            const ctx = this.getOutputAudioContext();
            if (!ctx) return;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();

            // Hohe Kristall-Bestätigung (C7 -> E7, >= 2093 Hz), klar hörbar
            // aber oberhalb des Instrumenten-Tiefpasses & YIN-Suchfensters
            osc.type = 'sine';
            osc.frequency.setValueAtTime(2093.0, ctx.currentTime);
            osc.frequency.exponentialRampToValueAtTime(2637.0, ctx.currentTime + 0.055);

            gain.gain.setValueAtTime(0.075, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);

            osc.connect(gain);
            gain.connect(ctx.destination);

            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.15);
        } catch (e) {
            console.warn('Audio-Feedback konnte nicht abgespielt werden:', e);
        }
    }

    detectLoop() {
        if (!this.isRunning || this.isProcessingPaused) return;
        const now = performance.now();
        if ((now - this.lastDetectRunMs) < this.detectIntervalMs) {
            this.scheduleDetectLoop(false);
            return;
        }
        this.lastDetectRunMs = now;

        if (now < this.pitchSuppressUntilMs) {
            this.pitchHistory = new Array();
            this.displayCentBuffer = new Array();
            this.lastDetectedFreq = 0;
            this.onPitchDetected(null);
            if (this.isRunning && !this.isProcessingPaused) {
                this.scheduleDetectLoop(false);
            }
            return;
        }

        try {
            if (!this.analyser || !this.audioCtx) return;
            this.analyser.getFloatTimeDomainData(this.buffer);

            const freq = this.analyzePitch(this.buffer, this.audioCtx.sampleRate);

            if (this.gainWaitHandler) {
                this.gainWaitHandler({
                    rawRms: this.lastRawRms,
                    rawPeak: this.lastRawPeak,
                    freq,
                    yinVal: this.lastYinVal,
                    levelPercent: this.lastLevelPercent
                });
            }

            if (freq > 0) {
                // Pre-Steer für Spiele: Grober Sofort-Vergleich zum vorherigen Ton noch vor der Median-Glättung
                if (typeof this.onPreSteer === 'function' && this.lastYinVal <= 0.28) {
                    const rawEval = this.evaluateIntonation(freq);
                    if (rawEval && Number.isFinite(rawEval.midi)) {
                        const rawFloatMidi = rawEval.midi + (Number(rawEval.cents) || 0) / 100;
                        const prevFloatMidi = this.lastDetectedFreq > 0
                            ? (69 + 12 * Math.log2(this.lastDetectedFreq / (this.referenceA4 || 442)))
                            : null;
                        const delta = prevFloatMidi !== null ? (rawFloatMidi - prevFloatMidi) : 0;
                        this.onPreSteer({
                            rawMidi: rawEval.midi,
                            rawFloatMidi,
                            rawCents: rawEval.cents,
                            prevFloatMidi,
                            delta,
                            direction: delta > 0.75 ? 1 : (delta < -0.75 ? -1 : 0)
                        });
                    }
                }

                // Bei sauberem Tonwechsel (> 70 Cent) Puffer direkt leeren, damit Läufe nicht verschmieren
                if (this.pitchHistory.length > 0 && this.lastYinVal <= 0.18) {
                    const prevMed = this.getMedian(this.pitchHistory);
                    const jumpCents = Math.abs(1200 * Math.log2(freq / prevMed));
                    if (jumpCents > 70) {
                        this.pitchHistory = new Array();
                    }
                }
                this.pitchHistory.push(freq);
                if (this.pitchHistory.length > this.historySize) {
                    this.pitchHistory.shift();
                }
                const smoothedFreq = this.getMedian(this.pitchHistory);
                const result = this.evaluateIntonation(smoothedFreq);
                if (Math.abs(result.cents) > this.maxCentDeviation) {
                    this.pitchHistory = new Array();
                    this.lastDetectedFreq = 0;
                    this.onPitchDetected(null);
                } else {
                    this.lastDetectedFreq = smoothedFreq;
                    this.onPitchDetected(result);
                }
            } else {
                this.pitchHistory = new Array();
                this.displayCentBuffer = new Array();
                this.lastDisplayMidi = null;
                this.lastDetectedFreq = 0;
                this.lastYinVal = 1;
                this.onPitchDetected(null);
            }
        } catch (err) {
            console.warn('Audio detectLoop Fehler:', err);
        }

        if (this.isRunning && !this.isProcessingPaused) {
            this.scheduleDetectLoop(false);
        }
    }

    analyzePitch(buf, sampleRate) {
        const SIZE = buf.length;
        let rms = 0;
        let peak = 0;
        for (let i = 0; i < SIZE; i++) {
            const s = buf[i];
            rms += s * s;
            const abs = s < 0 ? -s : s;
            if (abs > peak) peak = abs;
        }
        rms = Math.sqrt(rms / SIZE);

        const g = Math.max(0.1, this.micGain || 1.0);
        this.lastRawRms = rms / g;
        this.lastRawPeak = peak / g;
        this.lastLevelPercent = Math.min(100, Math.round(rms * 350));

        if (this.isCalibratingNoise) {
            this.calibrationRmsSamples.push(rms);
        }
        if (this.isCapturingGainSamples) {
            this.gainSampleRecords.push({ rawRms: this.lastRawRms, rawPeak: this.lastRawPeak });
        }

        if (this.onLevelUpdate) {
            this.onLevelUpdate(this.lastLevelPercent);
        }

        if (rms < this.rmsThreshold) return -1;

        let candidates;
        if (this.mode === 'melody' && this.targetMidiNote !== null) {
            if (this.allowOctaveMatch) {
                candidates = Array.of(this.targetMidiNote - 12, this.targetMidiNote, this.targetMidiNote + 12)
                    .filter(m => m >= 28 && m <= 96);
            } else {
                candidates = Array.of(this.targetMidiNote);
            }
        } else {
            candidates = this.allowedMidiNotes;
        }

        let minFreq = 60;
        let maxFreq = 900;

        if (candidates && candidates.length > 0) {
            const lowestMidi = Math.min(...candidates);
            const highestMidi = Math.max(...candidates);
            // Schmaler Toleranzbereich nach unten verhindert 50-Hz-Netzbrummen (200-300 Cent zu tief)
            minFreq = Math.max(25, this.midiToFreq(lowestMidi - 1.5));
            maxFreq = Math.min(3600, this.midiToFreq(highestMidi + 2.0));
        }

        const isSpeedMode = (this.instrumentType === 'guitar' || this.instrumentType === 'piano') && this.mode === 'melody';
        const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
        const maxTau = Math.min(Math.floor(SIZE / 2), this.yinDiffBuffer.length - 1, Math.ceil(sampleRate / minFreq));
        const winSize = Math.min(isSpeedMode ? 1024 : 1536, SIZE - maxTau);
        const sampleStep = isSpeedMode
            ? (sampleRate >= 32000 ? 3 : 2)
            : (sampleRate >= 32000 ? 2 : 1);

        const diff = this.yinDiffBuffer;
        let runningSum = 0;
        diff[0] = 1;

        for (let tau = 1; tau <= maxTau; tau++) {
            let sum = 0;
            for (let i = 0; i < winSize; i += sampleStep) {
                const delta = buf[i] - buf[i + tau];
                sum += delta * delta;
            }
            runningSum += sum;
            diff[tau] = sum * tau / (runningSum || 1);
        }

        // Alle lokalen Minima unterhalb yinThreshold sammeln, statt blind beim ersten Oberton-Dip abzubrechen
        const dips = new Array();
        let globalMinVal = 1;

        for (let tau = minTau; tau <= maxTau; tau++) {
            if (diff[tau] < globalMinVal) globalMinVal = diff[tau];
            if (diff[tau] < this.yinThreshold && (tau === minTau || diff[tau] <= diff[tau - 1])) {
                while (tau + 1 <= maxTau && diff[tau + 1] < diff[tau]) {
                    tau++;
                    if (diff[tau] < globalMinVal) globalMinVal = diff[tau];
                }
                dips.push({ tau, val: diff[tau] });
            }
        }

        if (dips.length === 0) return -1;

        // Erstes Minimum wählen, das annähernd so tief ist wie das globale Minimum
        const acceptLimit = Math.max(0.003, globalMinVal * (this.subharmonicTolerance || 2.5));
        let chosenDip = dips[0];
        for (const dip of dips) {
            if (dip.val <= acceptLimit) {
                chosenDip = dip;
                break;
            }
        }

        const isFreshOnset = (this.pitchHistory.length === 0);

        // Oktavsprung-Schutz (Hysterese): Bei gehaltenem Ton bevorzugen wir einen Dip nahe der bisherigen Frequenz
        if (!isFreshOnset && this.lastDetectedFreq > 0) {
            const expectedTau = sampleRate / this.lastDetectedFreq;
            const hystMatch = dips.find(d =>
                Math.abs(d.tau - expectedTau) <= expectedTau * 0.08 &&
                d.val <= Math.max(globalMinVal * 3.0, this.yinThreshold * 0.85)
            );
            if (hystMatch) {
                chosenDip = hystMatch;
            }
        } else if (isFreshOnset && chosenDip.tau * 2 <= maxTau) {
            // Bei Erstansatz prüfen, ob bei 2*tau ein deutlich saubererer Grundton statt eines Obertons liegt
            const subTau = chosenDip.tau * 2;
            const subMatch = dips.find(d => Math.abs(d.tau - subTau) <= Math.max(2, subTau * 0.04));
            if (subMatch && subMatch.val < chosenDip.val * 0.72) {
                const subFreq = sampleRate / subMatch.tau;
                if (subFreq >= minFreq && subFreq <= maxFreq) {
                    chosenDip = subMatch;
                }
            }
        }

        // Kratziger / unharmonischer Bogenansatz (hoher diff-Wert beim Erstansatz) wird verworfen
        const onsetMaxDiff = this.customOnsetMaxDiff || (this.inputProfile === 'ecello' ? 0.14 : 0.18);
        if (isFreshOnset && chosenDip.val > onsetMaxDiff) {
            return -1;
        }

        let bestTau = chosenDip.tau;
        this.lastYinVal = chosenDip.val;

        // Feinauflösung mit sampleStep = 1 direkt um bestTau (±3 Samples) verhindert Aliasing bei >= 32 kHz
        let exactTau = bestTau;
        if (sampleStep > 1 && bestTau > 2 && bestTau < maxTau) {
            const tLo = Math.max(1, bestTau - 3);
            const tHi = Math.min(maxTau, bestTau + 3);
            const exactWin = Math.min(winSize, SIZE - tHi - 1);
            if (exactWin >= 64) {
                const localSums = new Float32Array(tHi - tLo + 1);
                let minIdx = bestTau - tLo;
                let minSum = Infinity;
                for (let t = tLo; t <= tHi; t++) {
                    let sum = 0;
                    for (let i = 0; i < exactWin; i++) {
                        const d = buf[i] - buf[i + t];
                        sum += d * d;
                    }
                    const k = t - tLo;
                    localSums[k] = sum;
                    if (t >= bestTau - 2 && t <= bestTau + 2 && sum < minSum) {
                        minSum = sum;
                        minIdx = k;
                    }
                }
                const refinedTau = tLo + minIdx;
                const s0 = minIdx > 0 ? localSums[minIdx - 1] : localSums[minIdx];
                const s1 = localSums[minIdx];
                const s2 = (minIdx + 1) < localSums.length ? localSums[minIdx + 1] : localSums[minIdx];
                const denom = 2 * (2 * s1 - s2 - s0);
                const adjustment = denom !== 0 ? (s2 - s0) / denom : 0;
                exactTau = refinedTau + (isFinite(adjustment) ? Math.max(-1, Math.min(1, adjustment)) : 0);
            }
        } else {
            const s0 = bestTau > 1 ? diff[bestTau - 1] : diff[bestTau];
            const s1 = diff[bestTau];
            const s2 = bestTau + 1 <= maxTau ? diff[bestTau + 1] : diff[bestTau];
            const denom = 2 * (2 * s1 - s2 - s0);
            const adjustment = denom !== 0 ? (s2 - s0) / denom : 0;
            exactTau = bestTau + (isFinite(adjustment) ? Math.max(-1, Math.min(1, adjustment)) : 0);
        }

        return sampleRate / exactTau;
    }

    evaluateIntonation(detectedFreq) {
        let candidates;
        const isMelodySingle = (this.mode === 'melody' && this.targetMidiNote !== null);
        if (isMelodySingle) {
            if (this.allowOctaveMatch) {
                candidates = Array.of(this.targetMidiNote - 12, this.targetMidiNote, this.targetMidiNote + 12)
                    .filter(m => m >= 28 && m <= 96);
            } else {
                candidates = Array.of(this.targetMidiNote);
            }
        } else {
            candidates = this.allowedMidiNotes;
        }

        let closestMidi = candidates[0] || 36;
        let smallestCentDiff = Infinity;

        for (const midi of candidates) {
            const targetFreq = this.midiToFreq(midi);
            const cents = 1200 * Math.log2(detectedFreq / targetFreq);
            if (Math.abs(cents) < Math.abs(smallestCentDiff)) {
                smallestCentDiff = cents;
                closestMidi = midi;
            }
        }

        const reportedMidi = isMelodySingle ? this.targetMidiNote : closestMidi;
        const rawCents = Math.round(smallestCentDiff);
        let displayCents = rawCents;

        if (this.vibratoSmoothing) {
            if (this.lastDisplayMidi !== reportedMidi) {
                this.lastDisplayMidi = reportedMidi;
                this.displayCentBuffer = new Array();
            }
            this.displayCentBuffer.push(rawCents);
            if (this.displayCentBuffer.length > 9) {
                this.displayCentBuffer.shift();
            }
            const sum = this.displayCentBuffer.reduce((a, b) => a + b, 0);
            displayCents = Math.round(sum / this.displayCentBuffer.length);
        }

        return {
            frequency: detectedFreq,
            midi: reportedMidi,
            cents: rawCents,
            displayCents,
            rawRms: this.lastRawRms || 0,
            yinVal: this.lastYinVal || 0,
            confidence: Number(Math.max(0, Math.min(1, 1 - (this.lastYinVal || 0))).toFixed(2))
        };
    }

    getMedian(arr) {
        const sorted = Array.from(arr).sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }
}
