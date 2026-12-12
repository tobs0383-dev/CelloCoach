/**
 * Vollautomatische Verdrahtung zwischen Event-Bus (appState), PitchEngine,
 * SessionRecorder und dem kleinen "Export"-Knopf im "Zuletzt gespielt"-Fenster
 * (shared/export/initLastPlayedExport.js).
 */

import { appState, EVENTS } from '../../core/appState.js';
import { getAudioTapNodes } from '../audio/pitchEngine.js';
import { SessionRecorder, freqToMidiFloat, midiToNoteName } from './sessionRecorder.js';
import { transferTakeToEditor } from './lastPlayedExporter.js';
import { mountLastPlayedExportButton } from './lastPlayedExportButton.js';

// Cello-Konvention aus fingerboard.js: 1 = A3, 2 = D3, 3 = G2, 4 = C2
const CELLO_STRING_BY_INDEX = {
  1: 'A3',
  2: 'D3',
  3: 'G2',
  4: 'C2',
};

function resolveStringName(note) {
  if (!note) return null;
  if (note.stringName) return note.stringName;
  if (Number.isFinite(note.stringIndex)) {
    return CELLO_STRING_BY_INDEX[note.stringIndex] || `S${note.stringIndex}`;
  }
  return null;
}

export function initLastPlayedExport(options = {}) {
  const a4Hz = options.a4Hz ?? 440;
  const recorder = new SessionRecorder({
    maxDurationSec: options.maxDurationSec ?? 300,
    a4Hz,
  });

  let latestNote = null;
  let latestTargetMidi = null;
  const offs = [];

  if (EVENTS.LESSON_TARGET) {
    offs.push(
      appState.on(EVENTS.LESSON_TARGET, (target) => {
        latestTargetMidi = Number.isFinite(target?.midi) ? target.midi : null;
        if (Number.isFinite(target?.bpm) && target.bpm > 0) {
          recorder.setBpm(target.bpm);
        }
      })
    );
  }

  if (EVENTS.INSTRUMENT_NOTE) {
    offs.push(
      appState.on(EVENTS.INSTRUMENT_NOTE, (note) => {
        latestNote = note;
        // Falls PITCH_FRAME im selben Tick vor INSTRUMENT_NOTE lief, letzten Frame nachreichern
        recorder.enrichLatestFrame({
          midi: note.midi,
          stringName: resolveStringName(note),
          timbreClass: note.isOpenString ? 'open' : 'stopped',
        });
      })
    );
  }

  if (EVENTS.PITCH_FRAME) {
    offs.push(
      appState.on(EVENTS.PITCH_FRAME, (frame) => {
        if (!recorder.isRecording) {
          const tap = getAudioTapNodes();
          if (tap) recorder.start(tap);
        }
        if (!recorder.isRecording) return;

        const hasPitch = Boolean(frame.frequency > 0 && frame.clarity >= 0.75);
        let midi = null;
        let cents = 0;
        let noteName = null;

        if (hasPitch) {
          const midiFloat = freqToMidiFloat(frame.frequency, recorder.a4Hz);
          midi = Math.round(midiFloat);
          cents = (midiFloat - midi) * 100;
          noteName = midiToNoteName(midi);
        }

        const matchNote =
          hasPitch &&
          latestNote &&
          Math.abs(frame.timestamp - latestNote.timestamp) < 120 &&
          latestNote.midi === midi
            ? latestNote
            : null;

        recorder.pushPitchFrame({
          hasPitch,
          isNewOnset: Boolean(frame.isNewOnset),
          frequency: frame.frequency,
          midi,
          noteName,
          cents,
          rms: frame.rmsVolume,
          confidence: frame.clarity,
          stringName: resolveStringName(matchNote),
          timbre: matchNote
            ? { classification: matchNote.isOpenString ? 'open' : 'stopped' }
            : null,
          highHarmonicRatio: frame.highHarmonicRatio,
          targetMidi: latestTargetMidi,
        });
      })
    );
  }

  if (EVENTS.AUDIO_STATE) {
    offs.push(
      appState.on(EVENTS.AUDIO_STATE, (state) => {
        if (state?.status === 'on') {
          const tap = getAudioTapNodes();
          recorder.start(tap);
          uiButton.refresh();
        } else if (state?.status === 'off' && recorder.isRecording) {
          recorder.stop({ title: 'Zuletzt gespielt' });
          uiButton.refresh();
        }
      })
    );
  }

  const uiButton = mountLastPlayedExportButton({
    target: options.buttonTarget || null,
    getTake: () => recorder.getSnapshot({ title: 'Zuletzt gespielt' }),
    onOpenInEditor: (take) => {
      transferTakeToEditor({ recorder, take, appState });
    },
  });

  if (typeof window !== 'undefined') {
    window.celloCoachRecorder = recorder;
  }

  return {
    recorder,
    refreshButton: () => uiButton.refresh(),
    dispose: () => {
      offs.forEach((off) => off());
      uiButton.destroy();
    },
  };
}

export default initLastPlayedExport;
