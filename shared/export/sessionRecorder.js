/**
 * SessionRecorder fuer CelloCoach (shared/export/sessionRecorder.js).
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
    this.capacity = Math.max(1, Math.floor(this.sampleRate * maxSeconds));
    this.buffer = new Float32Array(this.capacity);
    this.writeIndex = 0;
    this.filled = false;

    this.preRollSize = Math.max(1, Math.floor((this.sampleRate * preRollMs) / 1000));
    this.preRoll = new Float32Array(this.preRollSize);
    this.preRollIndex = 0;
    this.preRollFilled = false;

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
  constructor(options = {}) {
    this.maxDurationSec = options.maxDurationSec ?? 300;
    this.audioRingSeconds = options.audioRingSeconds ?? 60;
    this.preRollMs = options.preRollMs ?? 150;
    this.hangoverMs = options.hangoverMs ?? 2000;
    this.keepTailMs = options.keepTailMs ?? 200;
    this.silenceRmsThreshold = options.silenceRmsThreshold ?? 0.008;

    this.minNoteDurationMs = options.minNoteDurationMs ?? 150;
    this.minBowStrokeMs = options.minBowStrokeMs ?? 260;
    // 85ms ueberbrueckt kurze 2-3 Frame Pitch-Dropouts mitten im selben Bogenstrich
    this.releaseGapMs = options.releaseGapMs ?? 85;
    this.a4Hz = options.a4Hz ?? 440;

    this.isRecording = false;
    this.startedAtIso = null;
    this.startPerfMs = 0;
    this.sampleRate = 48000;
    this.bpm = options.bpm ?? 90;

    this.frames = [];
    this.notes = [];

    this._audioRing = new SilenceAwareRingBuffer(
      this.sampleRate,
      this.audioRingSeconds,
      this.preRollMs,
      this.hangoverMs,
      this.keepTailMs
    );

    this._activeNote = null;
    this._pendingSwitchFrame = null;
    this._lastPitchPerfMs = 0;

    this._audioCtx = null;
    this._tapProcessor = null;
    this._silentGain = null;
    this._sourceNode = null;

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

  clear() {
    this.frames = [];
    this.notes = [];
    this._activeNote = null;
    this._pendingSwitchFrame = null;
    this.lastTake = null;
    this._lastPitchPerfMs = 0;
    if (this._audioRing) {
      this._audioRing.clear();
    }
  }

  start(audioTap = null) {
    this.frames = [];
    this.notes = [];
    this._activeNote = null;
    this._pendingSwitchFrame = null;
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
   * Ergaenzt Saite & Timbre im juengsten Frame, falls INSTRUMENT_NOTE im selben Tick
   * direkt nach PITCH_FRAME emittiert wurde.
   */
  enrichLatestFrame({ midi, stringName, timbreClass } = {}) {
    if (!this.isRecording || !this.frames.length) return;
    const last = this.frames[this.frames.length - 1];
    if (!last.hasPitch || last.midi !== midi) return;

    if (!last.stringName && stringName) {
      last.stringName = stringName;
      if (this._activeNote && this._activeNote.midi === midi) {
        this._activeNote.stringVotes[stringName] =
          (this._activeNote.stringVotes[stringName] || 0) + 1;
      }
    }
    if (!last.timbreClass && timbreClass) {
      last.timbreClass = timbreClass;
      if (this._activeNote && this._activeNote.midi === midi) {
        this._activeNote.timbreVotes[timbreClass] =
          (this._activeNote.timbreVotes[timbreClass] || 0) + 1;
      }
    }
  }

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
      isNewOnset: Boolean(frame.isNewOnset),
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
      this._pendingSwitchFrame = null;
      if (this._activeNote) {
        // Auch unpitched Bogenwechsel-Frames senken das RMS-Tal!
        if (cleanFrame.rms > 0 && cleanFrame.rms < this._activeNote.valleyRms) {
          this._activeNote.valleyRms = cleanFrame.rms;
        }
        if ((nowPerfMs - this._lastPitchPerfMs) >= this.releaseGapMs) {
          this._finalizeActiveNote();
        }
      }
      return;
    }

    const pitchGapMs = this._lastPitchPerfMs > 0 ? (nowPerfMs - this._lastPitchPerfMs) : 0;
    this._lastPitchPerfMs = nowPerfMs;

    if (!this._activeNote) {
      this._pendingSwitchFrame = null;
      this._startNewActiveNote(cleanFrame);
      return;
    }

    if (cleanFrame.midi === this._activeNote.midi) {
      this._pendingSwitchFrame = null;
      const a = this._activeNote;
      const noteAgeMs = cleanFrame.tMs - a.startMs;

      // Echte Bogenwechsel-Erkennung auf demselben Ton:
      // Ein laufender Ton wird NUR getrennt, wenn NACH einem Peak ein echtes RMS-Tal
      // (< 48% des bisherigen Strich-Peaks) durchlaufen wurde ODER ein harter Akzent-Sprung vorliegt!
      const hadRealBowDip =
        a.rmsPeak >= 0.030 &&
        a.valleyRms <= a.rmsPeak * 0.48;
      const recoveredFromDip =
        hadRealBowDip &&
        cleanFrame.rms >= Math.max(0.024, a.valleyRms * 1.55) &&
        (cleanFrame.rms - a.valleyRms) >= 0.014;

      const sharpReattackAccent =
        cleanFrame.isNewOnset &&
        ((a.valleyRms <= a.rmsPeak * 0.60 && cleanFrame.rms >= a.valleyRms * 1.35) ||
          (cleanFrame.rms >= a.lastRms * 1.55 && (cleanFrame.rms - a.lastRms) >= 0.030));

      const gapReattack =
        pitchGapMs >= 50 &&
        a.rmsPeak >= 0.028 &&
        a.valleyRms <= a.rmsPeak * 0.55 &&
        cleanFrame.rms >= a.valleyRms * 1.40;

      const isBowChange =
        noteAgeMs >= this.minBowStrokeMs &&
        (recoveredFromDip || sharpReattackAccent || gapReattack);

      if (isBowChange) {
        this._finalizeActiveNote(a.endMs);
        this._startNewActiveNote(cleanFrame);
        return;
      }

      this._appendFrameToActiveNote(a, cleanFrame);
    } else {
      // 2-Frame-Bestaetigung fuer neuen MIDI-Ton:
      // Verhindert, dass ein einzelner 10ms-Uebergangs-Frame beim Fingerwechsel (z. B. D2 -> 1x D#2 -> E2)
      // die laufende Note zerreisst oder als Geister-Onset startet.
      if (
        this._pendingSwitchFrame &&
        this._pendingSwitchFrame.midi === cleanFrame.midi
      ) {
        const firstSwitchFrame = this._pendingSwitchFrame;
        this._pendingSwitchFrame = null;
        this._finalizeActiveNote(firstSwitchFrame.tMs);
        this._startNewActiveNote(firstSwitchFrame);
        this._appendFrameToActiveNote(this._activeNote, cleanFrame);
      } else {
        this._pendingSwitchFrame = cleanFrame;
      }
    }
  }

  _appendFrameToActiveNote(a, cleanFrame) {
    a.endMs = cleanFrame.tMs;
    a.frameCount += 1;
    a.centsSum += cleanFrame.cents;
    a.centsMin = Math.min(a.centsMin, cleanFrame.cents);
    a.centsMax = Math.max(a.centsMax, cleanFrame.cents);
    if (cleanFrame.rms > a.rmsPeak) {
      a.rmsPeak = cleanFrame.rms;
      // Neues Hoch im Crescendo zieht das nachfolgende Tal mit nach oben!
      a.valleyRms = cleanFrame.rms;
    } else if (cleanFrame.rms < a.valleyRms) {
      a.valleyRms = cleanFrame.rms;
    }
    a.lastRms = cleanFrame.rms;
    a.rmsSum += cleanFrame.rms;
    a.freqSum += cleanFrame.frequency;

    const voteWeight = a.frameCount >= 2 && a.frameCount <= 16 ? 2 : 1;
    if (cleanFrame.stringName) {
      a.stringVotes[cleanFrame.stringName] =
        (a.stringVotes[cleanFrame.stringName] || 0) + voteWeight;
    }
    if (cleanFrame.timbreClass) {
      a.timbreVotes[cleanFrame.timbreClass] =
        (a.timbreVotes[cleanFrame.timbreClass] || 0) + voteWeight;
    }
    a.pitchCurve.push({
      dtMs: cleanFrame.tMs - a.startMs,
      cents: cleanFrame.cents,
      freq: cleanFrame.frequency,
      rms: cleanFrame.rms,
    });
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
      valleyRms: cleanFrame.rms,
      lastRms: cleanFrame.rms,
      firstRms: cleanFrame.rms,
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

    if (durationMs < this.minNoteDurationMs || a.frameCount < 5) return;

    const meanRms = Number((a.rmsSum / a.frameCount).toFixed(5));
    const meanCents = Number((a.centsSum / a.frameCount).toFixed(2));
    const centsSpread = a.centsMax - a.centsMin;

    // 1) Leise Griff-/Saitenberuehrungsgeraeusche aussortieren
    if (a.rmsPeak < 0.022 || meanRms < 0.013) return;

    // 2) Perkussive Klopf-Impulse (Fingerklopfen auf dem Griffbrett ohne Bogen-Sustain)
    const isPercussiveTap =
      durationMs < 340 &&
      a.rmsPeak < 0.045 &&
      a.lastRms <= a.rmsPeak * 0.45 &&
      meanRms < 0.022;
    if (isPercussiveTap) return;

    // 3) Kurze Absetz-/Nachschwing-Artefakte mit rein fallendem RMS
    const isShortDecayArtifact =
      durationMs < 230 &&
      a.rmsPeak < 0.034 &&
      a.lastRms <= a.firstRms * 0.72;
    if (isShortDecayArtifact) return;

    // 4) Kurze Rutscher / Kratzer mit stark schwankender Tonhoehe (> 45 Cents Streuung)
    if (durationMs < 320 && centsSpread > 45 && meanRms < 0.030) return;

    const meanFreq = Number((a.freqSum / a.frameCount).toFixed(3));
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

  stop(meta = {}) {
    this._pendingSwitchFrame = null;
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
