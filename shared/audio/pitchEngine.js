import { appState, EVENTS } from '../../core/appState.js';

/** @typedef {import('../contracts.js').PitchFrame} PitchFrame */
/** @typedef {import('../contracts.js').AudioState} AudioState */

let ctx = null;
let stream = null;
let node = null;
let source = null;
let mockOsc = null;
let wavSource = null;
let gainNode = null;
let hpNode = null;
let shelfNode = null;
let lpNode = null;

const settings = {
  hpFreq: 54,
  shelfFreq: 135,
  shelfGain: 4.5,
  lpFreq: 4500,
  minFreq: 61,
  maxFreq: 3500,
  yinThreshold: 0.28,
  onsetMaxDiff: 0.2,
  historySize: 4,
  subharmonicTolerance: 1.5
};
let micGain = 3;
let rmsThreshold = 0.0075;

const recent = Array.of();
const RECENT_MAX = 150;
let noiseCapture = null;
let sampleCapture = null;
let signalWaiter = null;
let activeAbort = null;

export function getAudioTapNodes() {
  if (!ctx || !gainNode || ctx.state === 'closed') return null;
  return { audioContext: ctx, sourceNode: gainNode };
}

export function isWavEmulationActive() {
  return Boolean(wavSource);
}

function emitState(status, message, extra = null) {
  const state = { status, timestamp: performance.now(), ...(extra || {}) };
  if (message) state.message = message;
  appState.emit(EVENTS.AUDIO_STATE, state);
}

function finite(v) {
  return v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
}

function applyFilters() {
  if (!ctx || ctx.state === 'closed') return;
  const t = ctx.currentTime;
  if (hpNode) hpNode.frequency.setValueAtTime(settings.hpFreq, t);
  if (shelfNode) {
    shelfNode.frequency.setValueAtTime(settings.shelfFreq, t);
    shelfNode.gain.setValueAtTime(settings.shelfGain, t);
  }
  if (lpNode) lpNode.frequency.setValueAtTime(settings.lpFreq, t);
}

function pushWorkletConfig() {
  if (!node) return;
  node.port.postMessage({
    type: 'config',
    minFreq: settings.minFreq,
    maxFreq: settings.maxFreq,
    yinThreshold: settings.yinThreshold,
    onsetMaxDiff: settings.onsetMaxDiff,
    historySize: settings.historySize,
    subharmonicTolerance: settings.subharmonicTolerance,
    rmsThreshold
  });
}

export function configurePreFilters(opts = {}) {
  const o = opts || {};
  if (finite(o.hpFreq)) settings.hpFreq = Math.max(10, Math.min(500, Number(o.hpFreq)));
  if (finite(o.shelfFreq)) settings.shelfFreq = Math.max(20, Math.min(1000, Number(o.shelfFreq)));
  if (finite(o.shelfGain)) settings.shelfGain = Math.max(0, Math.min(12, Number(o.shelfGain)));
  if (finite(o.lpFreq)) settings.lpFreq = Math.max(500, Math.min(12000, Number(o.lpFreq)));
  if (finite(o.minFreq)) settings.minFreq = Math.max(25, Math.min(1000, Number(o.minFreq)));
  if (finite(o.maxFreq)) settings.maxFreq = Math.max(200, Math.min(4500, Number(o.maxFreq)));
  if (finite(o.yinThreshold)) settings.yinThreshold = Math.max(0.1, Math.min(0.5, Number(o.yinThreshold)));
  if (finite(o.onsetMaxDiff)) settings.onsetMaxDiff = Math.max(0.08, Math.min(0.4, Number(o.onsetMaxDiff)));
  if (finite(o.historySize)) settings.historySize = Math.max(1, Math.min(16, Math.round(Number(o.historySize))));
  if (finite(o.subharmonicTolerance)) settings.subharmonicTolerance = Math.max(1, Math.min(5, Number(o.subharmonicTolerance)));
  if (finite(o.rmsThreshold)) rmsThreshold = Math.max(0.002, Math.min(0.1, Number(o.rmsThreshold)));
  applyFilters();
  pushWorkletConfig();
}

export function setMicGain(v) {
  micGain = Math.max(0.5, Math.min(15, Number(v) || 1));
  if (gainNode && ctx && !wavSource) {
    gainNode.gain.setValueAtTime(micGain, ctx.currentTime);
  }
}

export function getMicGain() {
  return micGain;
}

export function setRmsThreshold(v) {
  rmsThreshold = Math.max(0.002, Math.min(0.1, Number(v) || 0.0075));
  pushWorkletConfig();
}

export function getRmsThreshold() {
  return rmsThreshold;
}

export function suppressPitchForMs(ms = 380) {
  const dur = Math.max(0, Number(ms) || 0);
  if (!dur || !node) return;
  node.port.postMessage({ type: 'suppress', ms: dur });
}

export function setMicMuted(muted) {
  if (muted) {
    suppressPitchForMs(8000);
  } else {
    suppressPitchForMs(80);
  }
}

export function abortCalibrationCapture() {
  if (activeAbort) {
    const fn = activeAbort;
    activeAbort = null;
    fn();
  }
  signalWaiter = null;
  sampleCapture = null;
  noiseCapture = null;
}

export async function listAudioInputDevices() {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return Array.of();
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'audioinput');
  } catch {
    return Array.of();
  }
}

export function calibrateNoiseFloor(durationMs = 2000) {
  abortCalibrationCapture();
  return new Promise((resolve) => {
    noiseCapture = Array.of();
    let done = false;
    const finish = (aborted) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (activeAbort === abortFn) activeAbort = null;
      const s = aborted ? Array.of() : (noiseCapture || Array.of()).slice().sort((a, b) => a - b);
      noiseCapture = null;
      if (s.length === 0) { resolve(0); return; }
      const p95 = s.at(Math.min(s.length - 1, Math.floor(s.length * 0.95)));
      rmsThreshold = Math.max(0.004, Math.min(0.08, Number((p95 * 1.45).toFixed(4))));
      pushWorkletConfig();
      resolve(p95);
    };
    const abortFn = () => finish(true);
    activeAbort = abortFn;
    const timer = setTimeout(() => finish(false), Math.max(100, Number(durationMs) || 2000));
  });
}

export function waitForAudioSignal({ settleMs = 350, timeoutMs = 45000, onTick = null } = {}) {
  abortCalibrationCapture();
  return new Promise((resolve) => {
    const started = performance.now();
    const settleRms = Array.of();
    const settlePeaks = Array.of();
    const seedBuffer = Array.of();
    let baselineReady = false;
    let ambientRms = 0.0005;
    let ambientPeak = 0.002;
    let pitchStreak = 0;
    let rmsStreak = 0;
    let latestLevel = 0;
    let finished = false;

    const finalize = (res) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutId);
      if (tickId) clearInterval(tickId);
      if (activeAbort === abortFn) activeAbort = null;
      signalWaiter = null;
      resolve({ aborted: false, timedOut: false, detected: false, seedRecords: Array.of(), ...res });
    };

    const abortFn = () => finalize({ aborted: true });
    activeAbort = abortFn;

    const tickId = onTick ? setInterval(() => {
      if (!finished) onTick({ elapsedMs: performance.now() - started, timeoutMs, levelPercent: latestLevel });
    }, 150) : null;

    signalWaiter = ({ rawRms, rawPeak, frequency, clarity, rmsVolume }) => {
      if (finished) return;
      latestLevel = Math.min(100, Math.round(rmsVolume * 350));
      const elapsed = performance.now() - started;
      if (elapsed < settleMs) {
        settleRms.push(rawRms);
        settlePeaks.push(rawPeak);
        return;
      }
      if (!baselineReady) {
        baselineReady = true;
        const sr = settleRms.slice().sort((a, b) => a - b);
        const sp = settlePeaks.slice().sort((a, b) => a - b);
        if (sr.length) ambientRms = sr.at(Math.floor(sr.length * 0.7)) || 0.0005;
        if (sp.length) ambientPeak = sp.at(Math.floor(sp.length * 0.8)) || 0.002;
      }
      const hasTonal = frequency > 0 && clarity >= 0.65;
      const hasJump = rawRms >= Math.max(0.0018, ambientRms * 2.35) && rawPeak >= Math.max(0.006, ambientPeak * 1.9);

      if (hasTonal) {
        pitchStreak++;
        seedBuffer.push({ rawRms, rawPeak });
      } else {
        pitchStreak = Math.max(0, pitchStreak - 1);
      }

      if (hasJump) {
        rmsStreak++;
        if (!hasTonal) seedBuffer.push({ rawRms, rawPeak });
      } else {
        rmsStreak = Math.max(0, rmsStreak - 1);
      }

      if (seedBuffer.length > 8) seedBuffer.shift();
      if (pitchStreak >= 2 || rmsStreak >= 4) {
        finalize({ detected: true, seedRecords: seedBuffer.slice(-5) });
      }
    };

    const timeoutId = setTimeout(() => finalize({ timedOut: true }), timeoutMs);
  });
}

export function captureAudioSampleWindow(durationMs = 2500, onTick = null, seedRecords = Array.of()) {
  abortCalibrationCapture();
  return new Promise((resolve) => {
    sampleCapture = Array.isArray(seedRecords) ? seedRecords.slice() : Array.of();
    const started = performance.now();
    let done = false;
    const tickId = onTick ? setInterval(() => {
      if (!done) onTick(Math.min(durationMs, performance.now() - started), durationMs);
    }, 150) : null;

    const finish = (aborted) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (tickId) clearInterval(tickId);
      if (activeAbort === abortFn) activeAbort = null;
      const out = aborted ? Array.of() : (sampleCapture || Array.of()).slice();
      sampleCapture = null;
      if (!aborted && onTick) onTick(durationMs, durationMs);
      resolve(out);
    };

    const abortFn = () => finish(true);
    activeAbort = abortFn;
    const timer = setTimeout(() => finish(false), durationMs);
  });
}

export function computeOptimalGain(opts = {}) {
  const src = Array.isArray(opts?.records) && opts.records.length ? opts.records : recent;
  const rec = src.filter((r) => r.rawRms > 0.0003);
  const used = rec.length >= 4 ? rec : src;
  const rms = used.map((r) => r.rawRms).filter(Number.isFinite).sort((a, b) => a - b);
  const peaks = src.map((r) => r.rawPeak).filter(Number.isFinite).sort((a, b) => a - b);
  let gain = 5;
  let recommendedThresh = rmsThreshold;

  if (rms.length > 0) {
    const p90 = rms.at(Math.min(rms.length - 1, Math.floor(rms.length * 0.9)));
    const weak = p90 < 0.0006;
    let ideal = weak ? 8 : 0.155 / p90;
    const p95Peak = peaks.length ? peaks.at(Math.min(peaks.length - 1, Math.floor(peaks.length * 0.95))) : p90 * 2.5;
    if (p95Peak > 0.002) ideal = Math.min(ideal, Math.max(1, 0.78 / p95Peak));
    gain = Math.max(1, Math.min(12, Math.round(ideal * 2) / 2));

    if (Array.isArray(opts?.quietRecords) && opts.quietRecords.length) {
      const q = opts.quietRecords.map((r) => r.rawRms).filter(Number.isFinite).sort((a, b) => a - b);
      if (q.length) {
        const p80Quiet = q.at(Math.min(q.length - 1, Math.floor(q.length * 0.8)));
        const playPost = p90 * gain;
        const noisePost = p80Quiet * gain;
        const maxSafe = playPost > 0.02 ? playPost * 0.42 : 0.06;
        recommendedThresh = Math.max(0.0045, Math.min(0.06, Number(Math.min(Math.max(0.0045, noisePost * 1.45), maxSafe).toFixed(4))));
      }
    }
  }
  if (opts && opts.apply) {
    setMicGain(gain);
    if (opts.quietRecords?.length) setRmsThreshold(recommendedThresh);
  }
  return gain;
}

async function requestMicStream(deviceId = '') {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Mikrofon-API erfordert HTTPS oder localhost.');
  }
  const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  const candidates = Array.of();
  if (deviceId) {
    candidates.push({ audio: { deviceId: { exact: deviceId }, ...raw, channelCount: 1 } });
    candidates.push({ audio: { deviceId: { exact: deviceId }, ...raw } });
  }
  candidates.push({ audio: { ...raw, channelCount: 1 } });
  candidates.push({ audio: raw });
  candidates.push({ audio: true });

  let lastErr = null;
  for (const c of candidates) {
    try {
      return await navigator.mediaDevices.getUserMedia(c);
    } catch (err) {
      lastErr = err;
      if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError' || err.name === 'SecurityError')) {
        throw err;
      }
    }
  }
  throw lastErr || new Error('Kein nutzbares Mikrofon gefunden.');
}

async function createInput(deviceId = '') {
  let mockHz = NaN;
  try {
    if (typeof location !== 'undefined') {
      const p = new URLSearchParams(location.search).get('mockAudio');
      if (p !== null && p !== '') mockHz = Number(p);
    }
  } catch {}
  if (Number.isFinite(mockHz) && mockHz > 0) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(mockHz, ctx.currentTime);
    amp.gain.setValueAtTime(0.25, ctx.currentTime);
    osc.connect(amp);
    osc.start();
    mockOsc = osc;
    return amp;
  }
  stream = await requestMicStream(deviceId);
  return ctx.createMediaStreamSource(stream);
}

function setupGraphAndWorklet(initialGain, customWorkletConfig = null) {
  gainNode = ctx.createGain();
  gainNode.gain.value = initialGain;
  hpNode = ctx.createBiquadFilter();
  hpNode.type = 'highpass';
  shelfNode = ctx.createBiquadFilter();
  shelfNode.type = 'lowshelf';
  lpNode = ctx.createBiquadFilter();
  lpNode.type = 'lowpass';
  hpNode.frequency.value = settings.hpFreq;
  shelfNode.frequency.value = settings.shelfFreq;
  shelfNode.gain.value = settings.shelfGain;
  lpNode.frequency.value = settings.lpFreq;

  node = new AudioWorkletNode(ctx, 'pitch-processor', { numberOfInputs: 1, numberOfOutputs: 0 });
  recent.length = 0;
  node.port.onmessage = (e) => {
    const d = e.data;
    const effectiveGain = Math.max(0.1, gainNode ? gainNode.gain.value : micGain);
    const rawRms = d.rmsVolume / effectiveGain;
    const rawPeak = (d.rawPeak || 0) / effectiveGain;
    recent.push({ rawRms, rawPeak });
    if (recent.length > RECENT_MAX) recent.shift();
    if (noiseCapture) noiseCapture.push(d.rmsVolume);
    if (sampleCapture) sampleCapture.push({ rawRms, rawPeak });
    if (signalWaiter) {
      signalWaiter({ rawRms, rawPeak, frequency: d.frequency, clarity: d.clarity, rmsVolume: d.rmsVolume });
    }
    const frame = {
      timestamp: performance.now(),
      frequency: d.frequency,
      clarity: d.clarity,
      rmsVolume: d.rmsVolume,
      isNewOnset: d.isNewOnset,
      spectralCentroid: d.spectralCentroid,
      harmonicRatio: d.harmonicRatio,
      highHarmonicRatio: d.highHarmonicRatio ?? 0
    };
    appState.emit(EVENTS.PITCH_FRAME, frame);
  };
  pushWorkletConfig();
  if (customWorkletConfig && node) {
    node.port.postMessage({ type: 'config', ...customWorkletConfig });
  }
  source.connect(gainNode);
  gainNode.connect(hpNode);
  hpNode.connect(shelfNode);
  shelfNode.connect(lpNode);
  lpNode.connect(node);
}

function computeWavAnalysisGain(audioBuffer) {
  let peak = 0;
  const numCh = audioBuffer.numberOfChannels || 1;
  for (let ch = 0; ch < numCh; ch++) {
    const data = audioBuffer.getChannelData(ch);
    const step = Math.max(1, Math.floor(data.length / 24000));
    for (let i = 0; i < data.length; i += step) {
      const a = Math.abs(data.at(i) || 0);
      if (a > peak) peak = a;
    }
  }
  if (peak < 0.0005) return 1.0;
  // Ziel-Spitzenpegel ~0.45 garantiert saubere Überschreitung von rmsThreshold ohne Clipping
  return Math.max(1.0, Math.min(12.0, 0.45 / peak));
}

export async function startPitchEngine(deviceId = '') {
  if (ctx && wavSource) {
    await cleanup();
  }
  if (ctx) return;
  try {
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    ctx = new Ctor({ latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule(new URL('./pitchProcessor.worklet.js', import.meta.url));
    source = await createInput(deviceId);
    setupGraphAndWorklet(micGain);
    if (ctx.state === 'suspended') await ctx.resume();
    emitState('on', undefined, { mode: 'mic' });
  } catch (err) {
    await cleanup();
    emitState('error', err && err.name ? `${err.name}: ${err.message}` : String(err));
  }
}

export async function startWavFileEmulation(fileOrBuffer, opts = {}) {
  if (!fileOrBuffer) throw new Error('Keine Audiodatei uebergeben.');
  // Wichtig: Kein emitState('off') senden, damit Views/Tuner aktiv auf Empfang bleiben!
  if (ctx) {
    await cleanup();
  }
  try {
    const rawBuf = fileOrBuffer instanceof ArrayBuffer
      ? fileOrBuffer.slice(0)
      : await fileOrBuffer.arrayBuffer();

    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    ctx = new Ctor({ latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule(new URL('./pitchProcessor.worklet.js', import.meta.url));

    const audioBuffer = await ctx.decodeAudioData(rawBuf);
    const bufSrc = ctx.createBufferSource();
    bufSrc.buffer = audioBuffer;
    wavSource = bufSrc;
    source = bufSrc;

    // Analyse-Pfad automatisch auf optimalen Arbeitspegel heben + sanftere Rauschschwelle fuer saubere WAVs
    const analysisGain = computeWavAnalysisGain(audioBuffer);
    const wavThresh = Math.min(rmsThreshold, 0.004);
    setupGraphAndWorklet(analysisGain, { rmsThreshold: wavThresh });

    // Lautsprecher-Ausgabe direkt von bufSrc (unverstaerkt, damit nichts uebersteuert)
    const monitorGain = ctx.createGain();
    monitorGain.gain.value = Number.isFinite(opts.monitorVolume) ? opts.monitorVolume : 1.0;
    bufSrc.connect(monitorGain);
    monitorGain.connect(ctx.destination);

    bufSrc.onended = () => {
      if (wavSource === bufSrc) {
        cleanup().then(() => emitState('off', undefined, { mode: 'wav-ended' }));
      }
    };

    if (ctx.state === 'suspended') await ctx.resume();
    // Zuerst 'on' emittieren, damit alle Note-Pipelines garantiert aktiv sind, bevor der erste Frame kommt
    emitState('on', 'WAV-Emulation aktiv', { mode: 'wav', durationSec: audioBuffer.duration });
    bufSrc.start(0);
    return { durationSec: audioBuffer.duration };
  } catch (err) {
    await cleanup();
    const msg = err && err.message ? err.message : String(err);
    emitState('error', `WAV-Import fehlgeschlagen: ${msg}`);
    throw err;
  }
}

export async function stopPitchEngine() {
  await cleanup();
  emitState('off');
}

export function isPitchEngineRunning() {
  return Boolean(ctx && ctx.state !== 'closed');
}

async function cleanup() {
  abortCalibrationCapture();
  if (wavSource) {
    const ws = wavSource;
    wavSource = null;
    ws.onended = null;
    try { ws.stop(); } catch {}
    try { ws.disconnect(); } catch {}
  }
  try { source && source.disconnect(); } catch {}
  if (mockOsc) { try { mockOsc.stop(); } catch {} }
  if (node) node.port.onmessage = null;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  if (ctx) { try { await ctx.close(); } catch {} }
  ctx = stream = node = source = mockOsc = wavSource = gainNode = hpNode = shelfNode = lpNode = null;
}
