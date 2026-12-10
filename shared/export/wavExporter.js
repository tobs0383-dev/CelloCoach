/**
 * 16-Bit PCM WAV-Encoder fuer CelloCoach (shared/export/wavExporter.js).
 * Wandelt den Float32-Mitschnitt aus dem SessionRecorder ohne externe Libraries
 * direkt im Browser in eine standardkonforme `.wav`-Datei um (kompatibel mit jeder DAW,
 * Audacity und dem spaeteren CelloCoach-Editor).
 */

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i += 1) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Kodiert mono Float32-Samples (-1..+1) in einen 16-Bit PCM WAV ArrayBuffer.
 * @param {Float32Array} samples
 * @param {number} [sampleRate=48000]
 * @param {{normalize?:boolean}} [options]
 * @returns {ArrayBuffer}
 */
export function encodeFloat32ToWavBuffer(samples, sampleRate = 48000, options = {}) {
  const normalize = options.normalize ?? false;
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const safeSamples = samples instanceof Float32Array ? samples : new Float32Array(0);
  const dataByteLength = safeSamples.length * numChannels * bytesPerSample;

  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  let gain = 1.0;
  if (normalize && safeSamples.length > 0) {
    let peak = 0;
    for (let i = 0; i < safeSamples.length; i += 1) {
      const abs = Math.abs(safeSamples[i]);
      if (abs > peak) peak = abs;
    }
    if (peak > 0.001) {
      gain = 0.92 / peak;
    }
  }

  // RIFF Header
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, 'WAVE');

  // fmt Subchunk
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM Subchunk1Size
  view.setUint16(20, 1, true);  // AudioFormat 1 = Linear PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true); // ByteRate
  view.setUint16(32, numChannels * bytesPerSample, true); // BlockAlign
  view.setUint16(34, bitsPerSample, true);

  // data Subchunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < safeSamples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, safeSamples[i] * gain));
    const int16 = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return buffer;
}

/**
 * Erzeugt ein fertiges WAV-Blob (`audio/wav`) aus einem SessionRecorder-Take.
 * @param {object} take
 * @param {{normalize?:boolean}} [options]
 * @returns {Blob}
 */
export function createWavBlobFromTake(take, options = {}) {
  const samples = take?.audio?.samples || new Float32Array(0);
  const sampleRate = take?.audio?.sampleRate || 48000;
  const arrayBuffer = encodeFloat32ToWavBuffer(samples, sampleRate, options);
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

export default {
  encodeFloat32ToWavBuffer,
  createWavBlobFromTake,
};
