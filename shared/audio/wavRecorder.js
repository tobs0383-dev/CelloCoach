import { getAudioTapNodes } from './pitchEngine.js';

let recCtx = null;
let recSource = null;
let recProcessor = null;
let recSilentGain = null;
let recChunks = Array.of();
let recTotalSamples = 0;
let recSampleRate = 44100;
let recStartedAt = 0;
let isRecording = false;

export function isWavRecording() {
  return isRecording;
}

export function getWavRecordingDurationSec() {
  if (!isRecording || !recSampleRate) return 0;
  return recTotalSamples / recSampleRate;
}

export function startWavRecording({ maxDurationSec = 180, onMaxReached = null } = {}) {
  if (isRecording) stopWavRecording();

  const tap = getAudioTapNodes();
  if (!tap || !tap.audioContext || !tap.sourceNode) {
    throw new Error('Pitch-Engine muss aktiv sein, bevor eine WAV-Aufnahme gestartet werden kann.');
  }

  recCtx = tap.audioContext;
  recSource = tap.sourceNode;
  recSampleRate = recCtx.sampleRate || 44100;
  recChunks = Array.of();
  recTotalSamples = 0;
  recStartedAt = performance.now();
  isRecording = true;

  const maxSamples = Math.max(1, Math.round(maxDurationSec * recSampleRate));

  // ScriptProcessor als leichtgewichtiger Tap parallel zum AudioWorklet
  recProcessor = recCtx.createScriptProcessor(4096, 1, 1);
  recSilentGain = recCtx.createGain();
  recSilentGain.gain.value = 0;

  recProcessor.onaudioprocess = (event) => {
    if (!isRecording) return;
    const input = event.inputBuffer.getChannelData(0);
    const copy = new Float32Array(input.length);
    copy.set(input);
    recChunks.push(copy);
    recTotalSamples += copy.length;

    if (recTotalSamples >= maxSamples) {
      const result = stopWavRecording();
      if (typeof onMaxReached === 'function') {
        onMaxReached(result);
      }
    }
  };

  recSource.connect(recProcessor);
  recProcessor.connect(recSilentGain);
  recSilentGain.connect(recCtx.destination);
}

export function cancelWavRecording() {
  disconnectTap();
  recChunks = Array.of();
  recTotalSamples = 0;
  isRecording = false;
}

export function stopWavRecording() {
  if (!isRecording) return null;
  isRecording = false;
  disconnectTap();

  const merged = mergeFloat32Chunks(recChunks, recTotalSamples);
  const durationSec = recSampleRate > 0 ? merged.length / recSampleRate : 0;
  const elapsedMs = performance.now() - recStartedAt;

  recChunks = Array.of();
  recTotalSamples = 0;

  const wavBuffer = encodeMonoPcm16Wav(merged, recSampleRate);
  const blob = new Blob(Array.of(wavBuffer), { type: 'audio/wav' });

  return {
    blob,
    arrayBuffer: wavBuffer,
    sampleRate: recSampleRate,
    sampleCount: merged.length,
    durationSec,
    elapsedMs
  };
}

export function triggerWavDownload(blob, filename = '') {
  if (!blob || typeof document === 'undefined') return;
  const safeName = filename || buildTimestampedWavName();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function buildTimestampedWavName() {
  const iso = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `pitch-capture-${iso}.wav`;
}

function disconnectTap() {
  try {
    if (recSource && recProcessor) recSource.disconnect(recProcessor);
  } catch {}
  try {
    if (recProcessor) {
      recProcessor.onaudioprocess = null;
      recProcessor.disconnect();
    }
  } catch {}
  try {
    if (recSilentGain) recSilentGain.disconnect();
  } catch {}
  recProcessor = null;
  recSilentGain = null;
  recSource = null;
  recCtx = null;
}

function mergeFloat32Chunks(chunks, totalLength) {
  const out = new Float32Array(totalLength);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks.at(i);
    if (!chunk) continue;
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function encodeMonoPcm16Wav(samples, sampleRate) {
  const numChannels = 1;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);          // Subchunk1Size (PCM)
  view.setUint16(20, 1, true);           // AudioFormat = 1 (Linear PCM)
  view.setUint16(22, numChannels, true); // NumChannels = 1
  view.setUint32(24, sampleRate, true);  // SampleRate
  view.setUint32(28, byteRate, true);    // ByteRate
  view.setUint16(32, blockAlign, true);  // BlockAlign
  view.setUint16(34, 16, true);          // BitsPerSample = 16
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let byteOffset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7FFF);
    view.setInt16(byteOffset, int16, true);
    byteOffset += 2;
  }

  return buffer;
}

function writeAscii(view, offset, text) {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}
