/**
 * SessionRecorder fuer CelloCoach (shared/export/sessionRecorder.js).
 * Zeichnet waehrend des Spielens parallel auf:
 * 1. Kontinuierliche Intonations-Frames (Zeitverlauf, Frequenz, Cents, RMS, Saite, Timbre)
 * 2. Segmentierte Noten-Events (Start/Ende, MIDI-Note, mittlere Cents-Abweichung, Saite, Leersaite/Gegriffen)
 *    -> Direkt als kanonisches Datenmodell fuer den spaeteren Editor-Modus nutzbar!
 * 3. Stille-pausierender Audio-Ringpuffer (Float32 PCM) fuer kompakten WAV-Export:
 *    - Pausiert nach 2 Sekunden Stille, damit der Puffer nicht mit Stille ueberschrieben wird.
 *    - Haelt 150 ms Pre-Roll fuer saubere Bogenansaetze bereit.
 *    - Schneidet stille Enden beim Export automatisch bis auf 200 ms Ausklingzeit ab.
 */

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToNoteName(midi) {
  if (!Number.isFinite(midi)) return '–';
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

export function freqToMidiFloat(freqHz, a4Hz = 440) {
  if (!Number.isFinite(freqHz) || freqHz <= 0) return null;
  return 69 + 12 * Math.log2(freqHz / a4Hz);
}

export class SilenceAwareRingBuffer {
  constructor(
    sampleRate,
    maxSeconds = 60,
    preRollMs = 150,
    hangoverMs = 2000,
    keepTailMs = 200
  ) {
    this.sampleRate = sampleRate || 48000;

    // Haupt-Ringpuffer (z. B. 60 Sekunden)
    this.capacity = Math.max(1, Math.floor(this.sampleRate * maxSeconds));
    this.buffer = new Float32Array(this.capacity);
    this.writeIndex = 0;
    this.filled = false;

    // Pre-Roll-Puffer (fuer den Bogenansatz)
    this.preRollSize = Math.max(1, Math.floor((this.sampleRate * preRollMs) / 1000));
    this.preRoll = new Float32Array(this.preRollSize);
    this.preRollIndex = 0;
    this.preRollFilled = false;

    // Nachlauf (2 Sekunden) & Auskling-Rest beim Export
    this.hangoverSamples = Math.floor((this.sampleRate * hangoverMs) / 1000);
    this.keepTailSamples = Math.floor((this.sampleRate * keepTailMs) / 1000);
    this.hangoverLeft = 0;
    this.trailingSilenceSamples = 0;
    this.isRecording = false;
  }

  push(chunk, isSoundDetected) {
    if (!chunk || !chunk.length) return;

    if (isSoundDetected) {
      if (!this.isRecording) {
        this._flushPreRoll();
        this.isRecording = true;
      }
      this.hangoverLeft = this.hangoverSamples;
      this.trailingSilenceSamples = 0;
      this._writeMain(chunk);
    } else if (this.isRecording) {
      this._writeMain(chunk);
      this.hangoverLeft -= chunk.length;
      this.trailingSilenceSamples += chunk.length;

      if (this.hangoverLeft <= 0) {
        this.isRecording = false;
        this._resetPreRoll();
      }
    } else {
      this._writePreRoll(chunk);
    }
  }

  _writeMain(samples) {
    for (let i = 0; i < samples.length; i += 1) {
      this.buffer[this.writeIndex] = samples[i];
      this.writeIndex += 1;
      if (this.writeIndex >= this.capacity) {
        this.writeIndex = 0;
        this.filled = true;
      }
    }
  }

  _writePreRoll(samples) {
    for (let i = 0; i < samples.length; i += 1) {
      this.preRoll[this.preRollIndex] = samples[i];
      this.preRollIndex += 1;
      if (this.preRollIndex >= this.preRollSize) {
        this.preRollIndex = 0;
        this.preRollFilled = true;
      }
    }
  }

  _flushPreRoll() {
    if (!this.preRollFilled) {
      this._writeMain(this.preRoll.subarray(0, this.preRollIndex));
    } else {
      this._writeMain(this.preRoll.subarray(this.preRollIndex));
      this._writeMain(this.preRoll.subarray(0, this.preRollIndex));
    }
    this._resetPreRoll();
  }

  _resetPreRoll() {
    this.preRollIndex = 0;
    this.preRollFilled = false;
  }

  /**
   * Gibt das Audio chronologisch zurueck und schneidet Stille am Ende ab.
   * @returns {Float32Array}
   */
  getAudio() {
    let raw;
    if (!this.filled) {
      raw = this.buffer.slice(0, this.writeIndex);
    } else {
      raw = new Float32Array(this.capacity);
      const tailLength = this.capacity - this.writeIndex;
      raw.set(this.buffer.subarray(this.writeIndex), 0);
      raw.set(this.buffer.subarray(0, this.writeIndex), tailLength);
    }

    const trimSamples = Math.max(
      0,
      this.trailingSilenceSamples - this.keepTailSamples
    );
    const finalLength = Math.max(0, raw.length - trimSamples);
    return raw.slice(0, finalLength);
  }

  getSampleCount() {
    const rawLen = this.filled ? this.capacity : this.writeIndex;
    const trimSamples = Math.max(
      0,
      this.trailingSilenceSamples - this.keepTailSamples
    );
    return Math.max(0, rawLen - trimSamples);
  }

  clear() {
    this.writeIndex = 0;
    this.filled = false;
    this.isRecording = false;
    this.hangoverLeft = 0;
    this.trailingSilenceSamples = 0;
    this._resetPreRoll();
  }
}

function computeChunkRms(samples) {
  if (!samples || !samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    sum += s * s;
  }
  return Math.sqrt(sum / samples.length);
}

export class SessionRecorder {
  /**
   * @param {object} [options]
   * @param {number} [options.maxDurationSec=300] Maximale Aufnahmedauer fuer Frames/Noten (Default 5 Min)
   * @param {number} [options.audioRingSeconds=60] Groesse des Audio-Ringpuffers in Sekunden (Default 60 s)
   * @param {number} [options.preRollMs=150] Pre-Roll fuer den Bogenansatz in ms
   * @param {number} [options.hangoverMs=2000] Stille-Nachlauf vor Pause in ms
   * @param {number} [options.keepTailMs=200] Auskling-Rest beim Abschneiden der End-Stille in ms
   * @param {number} [options.silenceRmsThreshold=0.008] RMS-Schwelle fuer Stille-Erkennung im Audio-Tap
   * @param {number} [options.minNoteDurationMs=75] Minimale Dauer einer erkannten Note (filtert kurze Glitches)
   * @param {number} [options.releaseGapMs=65] Toleranzluecke bei kurzem Pitch-Aussetzer innerhalb derselben Note
   * @param {number} [options.a4Hz=440] Kammerton
   */
  constructor(options = {}) {
    this.maxDurationSec = options.maxDurationSec ?? 300;
    this.audioRingSeconds = options.audioRingSeconds ?? 60;
    this.preRollMs = options.preRollMs ?? 150;
    this.hangoverMs = options.hangoverMs ?? 2000;
    this.keepTailMs = options.keepTailMs ?? 200;
    this.silenceRmsThreshold = options.silenceRmsThreshold ?? 0.008;

    this.minNoteDurationMs = options.minNoteDurationMs ?? 75;
    this.releaseGapMs = options.releaseGapMs ?? 65;
    this.a4Hz = options.a4Hz ?? 440;

    this.isRecording = false;
    this.startedAtIso = null;
    this.startPerfMs = 0;
    this.sampleRate = 48000;
    this.bpm = options.bpm ?? 90;

    /** @type {Array<object>} */
    this.frames = [];
    /** @type {Array<object>} */
    this.notes = [];

    this._audioRing = new SilenceAwareRingBuffer(
      this.sampleRate,
      this.audioRingSeconds,
      this.preRollMs,
      this.hangoverMs,
      this.keepTailMs
    );

    this._activeNote = null;
    this._lastPitchPerfMs = 0;

    // WebAudio Tap-Nodes fuer Live-Audio-Mitschnitt
    this._audioCtx = null;
    this._tapProcessor = null;
    this._silentGain = null;
    this._sourceNode = null;

    /** Letzte abgeschlossene Session ("Zuletzt gespielt") */
    this.lastTake = null;
  }

  setA4(a4Hz) {
    if (Number.isFinite(a4Hz) && a4Hz >= 400 && a4Hz <= 460) {
      this.a4Hz = a4Hz;
    }
  }

  setBpm(bpm) {
    if (Number.isFinite(bpm) && bpm >= 20 && bpm <= 300) {
      this.bpm = bpm;
    }
  }

  _ensureAudioRing(sampleRate) {
    const sr = sampleRate || this.sampleRate || 48000;
    if (!this._audioRing || this._audioRing.sampleRate !== sr) {
      this.sampleRate = sr;
      this._audioRing = new SilenceAwareRingBuffer(
        sr,
        this.audioRingSeconds,
        this.preRollMs,
        this.hangoverMs,
        this.keepTailMs
      );
    }
  }

  _isSoundPresent(chunk) {
    const pitchRecentlyActive =
      this._lastPitchPerfMs > 0 && performance.now() - this._lastPitchPerfMs < 150;
    if (pitchRecentlyActive) return true;
    return computeChunkRms(chunk) >= this.silenceRmsThreshold;
  }

  /**
   * Leert Noten, Frames und den Audio-Ringpuffer (z. B. fuer den "Leeren"-Button).
   */
  clear() {
    this.frames = [];
    this.notes = [];
    this._activeNote = null;
    this.lastTake = null;
    this._lastPitchPerfMs = 0;
    if (this._audioRing) {
      this._audioRing.clear();
    }
  }

  /**
   * Startet eine neue Session-Aufnahme.
   * @param {object} [audioTap] Optional: { audioContext: AudioContext, sourceNode: AudioNode }
   */
  start(audioTap = null) {
    this.frames = [];
    this.notes = [];
    this._activeNote = null;
    this._lastPitchPerfMs = 0;

    if (audioTap?.audioContext?.sampleRate) {
      this._ensureAudioRing(audioTap.audioContext.sampleRate);
    }
    this._audioRing.clear();

    this.startedAtIso = new Date().toISOString();
    this.startPerfMs = performance.now();
    this.isRecording = true;

    if (audioTap && audioTap.audioContext && audioTap.sourceNode) {
      this.attachAudioTap(audioTap.audioContext, audioTap.sourceNode);
    }
  }

  /**
   * Haengt einen PCM-Mitschnitt mit Stille-pausierendem Ringpuffer an einen WebAudio-Knoten.
   * @param {AudioContext} audioContext
   * @param {AudioNode} sourceNode
   */
  attachAudioTap(audioContext, sourceNode) {
    this.detachAudioTap();
    if (!audioContext || !sourceNode) return;

    this._audioCtx = audioContext;
    this._sourceNode = sourceNode;
    this._ensureAudioRing(audioContext.sampleRate || 48000);

    const bufferSize = 4096;
    const proc = audioContext.createScriptProcessor(bufferSize, 1, 1);
    const silent = audioContext.createGain();
    silent.gain.value = 0;

    proc.onaudioprocess = (event) => {
      if (!this.isRecording) return;
      const input = event.inputBuffer.getChannelData(0);
      const isSound = this._isSoundPresent(input);
      this._audioRing.push(input, isSound);
    };

    sourceNode.connect(proc);
    proc.connect(silent);
    silent.connect(audioContext.destination);

    this._tapProcessor = proc;
    this._silentGain = silent;
  }

  /**
   * Alternative fuer Worklet-Direkt-Chunks: Falls das AudioWorklet PCM-Bloecke per Port sendet.
   * @param {Float32Array} pcmChunk
   * @param {number} [sampleRate]
   */
  pushAudioChunk(pcmChunk, sampleRate) {
    if (!this.isRecording || !pcmChunk || !pcmChunk.length) return;
    if (sampleRate) this._ensureAudioRing(sampleRate);
    const isSound = this._isSoundPresent(pcmChunk);
    this._audioRing.push(pcmChunk, isSound);
  }

  detachAudioTap() {
    try {
      if (this._sourceNode && this._tapProcessor) {
        this._sourceNode.disconnect(this._tapProcessor);
      }
    } catch (_) {}
    try {
      if (this._tapProcessor) {
        this._tapProcessor.disconnect();
        this._tapProcessor.onaudioprocess = null;
      }
    } catch (_) {}
    try {
      if (this._silentGain) {
        this._silentGain.disconnect();
      }
    } catch (_) {}

    this._tapProcessor = null;
    this._silentGain = null;
    this._sourceNode = null;
  }

  /**
   * Nimmt einen analysierten Pitch-Frame (aus celloProfile.analyzeFrame) entgegen.
   * @param {object} frame
   */
  pushPitchFrame(frame) {
    if (!this.isRecording || !frame) return;

    const nowMs = performance.now();
    const tMs = Math.max(0, Math.round(nowMs - this.startPerfMs));
    if (tMs > this.maxDurationSec * 1000) {
      this.stop();
      return;
    }

    const hasPitch = Boolean(frame.hasPitch && Number.isFinite(frame.frequency) && frame.frequency > 20);
    let midi = Number.isFinite(frame.midi) ? frame.midi : null;
    let cents = Number.isFinite(frame.cents) ? frame.cents : 0;

    if (hasPitch && midi === null) {
      const mf = freqToMidiFloat(frame.frequency, this.a4Hz);
      midi = Math.round(mf);
      cents = (mf - midi) * 100;
    }

    const cleanFrame = {
      tMs,
      hasPitch,
      frequency: hasPitch ? Number(frame.frequency.toFixed(3)) : 0,
      midi: hasPitch ? midi : null,
      noteName: hasPitch ? (frame.noteName || midiToNoteName(midi)) : null,
      cents: hasPitch ? Number(cents.toFixed(2)) : 0,
      rms: Number.isFinite(frame.rms) ? Number(frame.rms.toFixed(5)) : 0,
      confidence: Number.isFinite(frame.confidence) ? Number(frame.confidence.toFixed(3)) : 0,
      stringName: frame.stringName || null,
      timbreClass: frame.timbre?.classification || null,
      highHarmonicRatio: Number.isFinite(frame.highHarmonicRatio)
        ? Number(frame.highHarmonicRatio.toFixed(4))
        : (Number.isFinite(frame.timbre?.highHarmonicRatio) ? Number(frame.timbre.highHarmonicRatio.toFixed(4)) : null),
      targetMidi: Number.isFinite(frame.targetMidi) ? frame.targetMidi : null,
    };

    this.frames.push(cleanFrame);
    this._segmentNote(cleanFrame, nowMs);
  }

  _segmentNote(cleanFrame, nowPerfMs) {
    if (!cleanFrame.hasPitch || cleanFrame.midi === null) {
      if (this._activeNote && (nowPerfMs - this._lastPitchPerfMs) >= this.releaseGapMs) {
        this._finalizeActiveNote();
      }
      return;
    }

    this._lastPitchPerfMs = nowPerfMs;

    if (!this._activeNote) {
      this._startNewActiveNote(cleanFrame);
      return;
    }

    if (cleanFrame.midi === this._activeNote.midi) {
      const a = this._activeNote;
      a.endMs = cleanFrame.tMs;
      a.frameCount += 1;
      a.centsSum += cleanFrame.cents;
      a.centsMin = Math.min(a.centsMin, cleanFrame.cents);
      a.centsMax = Math.max(a.centsMax, cleanFrame.cents);
      a.rmsPeak = Math.max(a.rmsPeak, cleanFrame.rms);
      a.rmsSum += cleanFrame.rms;
      a.freqSum += cleanFrame.frequency;
      if (cleanFrame.stringName) {
        a.stringVotes[cleanFrame.stringName] = (a.stringVotes[cleanFrame.stringName] || 0) + 1;
      }
      if (cleanFrame.timbreClass) {
        a.timbreVotes[cleanFrame.timbreClass] = (a.timbreVotes[cleanFrame.timbreClass] || 0) + 1;
      }
      a.pitchCurve.push({
        dtMs: cleanFrame.tMs - a.startMs,
        cents: cleanFrame.cents,
        freq: cleanFrame.frequency,
        rms: cleanFrame.rms,
      });
    } else {
      this._finalizeActiveNote(cleanFrame.tMs);
      this._startNewActiveNote(cleanFrame);
    }
  }

  _startNewActiveNote(cleanFrame) {
    const stringVotes = {};
    if (cleanFrame.stringName) stringVotes[cleanFrame.stringName] = 1;
    const timbreVotes = {};
    if (cleanFrame.timbreClass) timbreVotes[cleanFrame.timbreClass] = 1;

    this._activeNote = {
      midi: cleanFrame.midi,
      noteName: cleanFrame.noteName || midiToNoteName(cleanFrame.midi),
      startMs: cleanFrame.tMs,
      endMs: cleanFrame.tMs,
      frameCount: 1,
      centsSum: cleanFrame.cents,
      centsMin: cleanFrame.cents,
      centsMax: cleanFrame.cents,
      rmsPeak: cleanFrame.rms,
      rmsSum: cleanFrame.rms,
      freqSum: cleanFrame.frequency,
      targetMidi: cleanFrame.targetMidi,
      stringVotes,
      timbreVotes,
      pitchCurve: [
        { dtMs: 0, cents: cleanFrame.cents, freq: cleanFrame.frequency, rms: cleanFrame.rms },
      ],
    };
  }

  _finalizeActiveNote(forcedEndMs = null) {
    const a = this._activeNote;
    this._activeNote = null;
    if (!a) return;

    const endMs = forcedEndMs !== null ? Math.max(a.endMs, forcedEndMs) : a.endMs;
    const durationMs = Math.max(20, endMs - a.startMs);
    if (durationMs < this.minNoteDurationMs) return;

    const meanCents = Number((a.centsSum / a.frameCount).toFixed(2));
    const meanFreq = Number((a.freqSum / a.frameCount).toFixed(3));
    const meanRms = Number((a.rmsSum / a.frameCount).toFixed(5));

    const normVel = Math.min(1, Math.sqrt(a.rmsPeak) * 2.8);
    const velocity = Math.max(25, Math.min(127, Math.round(25 + normVel * 102)));

    const dominantKey = (votes) => {
      let best = null;
      let bestCount = 0;
      for (const [k, v] of Object.entries(votes)) {
        if (v > bestCount) {
          best = k;
          bestCount = v;
        }
      }
      return best;
    };

    this.notes.push({
      id: `note_${this.notes.length + 1}`,
      midi: a.midi,
      noteName: a.noteName,
      startMs: a.startMs,
      endMs,
      durationMs,
      velocity,
      meanFreqHz: meanFreq,
      meanCents,
      minCents: Number(a.centsMin.toFixed(2)),
      maxCents: Number(a.centsMax.toFixed(2)),
      meanRms,
      peakRms: Number(a.rmsPeak.toFixed(5)),
      stringName: dominantKey(a.stringVotes),
      fingeringType: dominantKey(a.timbreVotes),
      targetMidi: a.targetMidi,
      pitchCurve: a.pitchCurve,
    });
  }

  /**
   * Beendet die Aufnahme, liest den Audio-Ringpuffer aus und speichert das Take-Objekt
   * als `lastTake` (direkt bereit fuer Export UND Editor-Uebernahme).
   * @param {object} [meta]
   * @returns {object}
   */
  stop(meta = {}) {
    if (this._activeNote) {
      const lastT = this.frames.length ? this.frames[this.frames.length - 1].tMs : 0;
      this._finalizeActiveNote(lastT);
    }
    this.isRecording = false;
    this.detachAudioTap();

    const pcm = this._audioRing ? this._audioRing.getAudio() : new Float32Array(0);
    const durationMs = this.frames.length
      ? this.frames[this.frames.length - 1].tMs
      : Math.round((pcm.length / (this.sampleRate || 48000)) * 1000);

    this.lastTake = this._buildTakeSnapshot(pcm, durationMs, meta);
    return this.lastTake;
  }

  /**
   * Liefert einen aktuellen Snapshot (auch bei laufender Aufnahme oder von `lastTake`).
   */
  getSnapshot(meta = {}) {
    if (!this.isRecording && this.lastTake) {
      return this.lastTake;
    }
    const pcm = this._audioRing ? this._audioRing.getAudio() : new Float32Array(0);
    const durationMs = this.frames.length
      ? this.frames[this.frames.length - 1].tMs
      : Math.round((pcm.length / (this.sampleRate || 48000)) * 1000);
    return this._buildTakeSnapshot(pcm, durationMs, meta);
  }

  _buildTakeSnapshot(pcmFloat32, durationMs, meta = {}) {
    const pitchedFrames = this.frames.filter((f) => f.hasPitch);
    const absCentsAvg = pitchedFrames.length
      ? Number(
          (
            pitchedFrames.reduce((acc, f) => acc + Math.abs(f.cents), 0) /
            pitchedFrames.length
          ).toFixed(2)
        )
      : 0;

    const inTuneCount = pitchedFrames.filter((f) => Math.abs(f.cents) <= 15).length;
    const inTuneRatio = pitchedFrames.length
      ? Number((inTuneCount / pitchedFrames.length).toFixed(3))
      : 0;

    return {
      schemaVersion: 'cellocoach.take.v1',
      id: meta.id || `take_${Date.now()}`,
      title: meta.title || 'Zuletzt gespielt',
      instrument: 'cello',
      createdAt: this.startedAtIso || new Date().toISOString(),
      a4Hz: this.a4Hz,
      bpm: meta.bpm || this.bpm,
      timeSignature: meta.timeSignature || [4, 4],
      durationMs,
      summary: {
        noteCount: this.notes.length,
        frameCount: this.frames.length,
        pitchedFrameCount: pitchedFrames.length,
        meanAbsCents: absCentsAvg,
        inTuneRatio15Cents: inTuneRatio,
        hasAudio: pcmFloat32.length > 0,
        audioDurationSec: Number((pcmFloat32.length / (this.sampleRate || 48000)).toFixed(2)),
      },
      notes: this.notes.map((n) => ({ ...n })),
      frames: this.frames.map((f) => ({ ...f })),
      audio: {
        sampleRate: this.sampleRate,
        channels: 1,
        samples: pcmFloat32,
      },
    };
  }

  /**
   * Konvertiert das letzte Take direkt in ein Editor-Projekt-Objekt.
   * @param {object} [take]
   */
  toEditorProject(take = null) {
    const src = take || this.getSnapshot();
    if (!src) return null;

    const msPerBeat = 60000 / (src.bpm || 90);

    return {
      schemaVersion: 'cellocoach.editorProject.v1',
      sourceTakeId: src.id,
      title: src.title || 'Import aus Zuletzt gespielt',
      createdAt: src.createdAt,
      a4Hz: src.a4Hz,
      bpm: src.bpm,
      timeSignature: src.timeSignature,
      tracks: [
        {
          id: 'cello_main',
          name: 'Cello (Aufnahme)',
          instrument: 'cello',
          notes: src.notes.map((n) => ({
            id: n.id,
            midi: n.midi,
            noteName: n.noteName,
            startMs: n.startMs,
            durationMs: n.durationMs,
            startBeat: Number((n.startMs / msPerBeat).toFixed(4)),
            durationBeats: Number((n.durationMs / msPerBeat).toFixed(4)),
            velocity: n.velocity,
            meanCents: n.meanCents,
            stringName: n.stringName,
            fingeringType: n.fingeringType,
            pitchCurve: n.pitchCurve,
          })),
        },
      ],
      intonationFrames: src.frames,
      audioRef: src.audio?.samples?.length
        ? {
            sampleRate: src.audio.sampleRate,
            samples: src.audio.samples,
          }
        : null,
    };
  }
}

export default SessionRecorder;
