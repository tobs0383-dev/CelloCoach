import { appState, EVENTS } from '../core/appState.js';
import lang from '../lang/de.js';
import { h } from './components/dom.js';
import { createTunerGauge } from './components/tunerGauge.js';
import { createFretboardView } from './components/fretboardView.js';
import { createTransportBar } from './components/transportBar.js';
import { createNoteHistory } from './components/noteHistory.js';
import { createPackageIo } from './components/packageIo.js';

const SILENCE_MS = 600;
const THEME_KEY = 'cellocoach:theme';

/**
 * Mountet die CelloCoach-Oberfläche.
 * @param {HTMLElement} rootElement
 * @param {{
 *   startAudioSession: () => Promise<boolean>,
 *   stopAudioSession: () => Promise<void>,
 *   setReferencePitch: (a4: number) => void,
 *   setActiveInstrument: (id: string) => boolean,
 *   getActiveInstrument: () => {id: string, profile: object},
 *   listInstruments: () => string[],
 *   lesson?: { start?: Function, stop?: Function, next?: Function, getProgress?: Function }
 * }} [controls]
 * @returns {() => void} dispose
 */
export function initAppView(rootElement, controls = {}) {
  const tuner = createTunerGauge();
  const fretboard = createFretboardView();
  const transport = createTransportBar(controls);
  const pkgIo = createPackageIo(controls);
  const history = createNoteHistory();
  const refreshAll = () => { transport.refreshProgress(); pkgIo.refreshTitle(); };

  // Theme
  const applyTheme = (t) => { document.documentElement.dataset.theme = t; };
  let theme = localStorage.getItem(THEME_KEY)
    ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  applyTheme(theme);
  const themeBtn = h('button', { type: 'button', class: 'btn btn--ghost', 'aria-label': lang.themeToggle, title: lang.themeToggle });
  const themeLabel = () => { themeBtn.textContent = theme === 'dark' ? lang.themeLight : lang.themeDark; };
  themeLabel();
  themeBtn.addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(THEME_KEY, theme);
    applyTheme(theme);
    themeLabel();
  });

  // Mikrofon-Button
  let busy = false, micOn = false;
  const micBtn = h('button', { type: 'button', class: 'btn btn--primary btn--hero' }, lang.startMic);
  const micHint = h('p', { class: 'hero__hint' }, lang.startHint);
  const audioBadge = h('span', { class: 'badge', 'data-state': 'off' }, lang.audioOff);
  const hero = h('section', { class: 'hero' }, micBtn, micHint);

  function renderAudio(status) {
    micOn = status === 'on';
    audioBadge.dataset.state = status;
    audioBadge.textContent = status === 'on' ? lang.audioOn : status === 'error' ? lang.audioError : lang.audioOff;
    micBtn.textContent = micOn ? lang.stopMic : lang.startMic;
    micBtn.classList.toggle('btn--primary', !micOn);
    micBtn.classList.toggle('btn--secondary', micOn);
    hero.classList.toggle('hero--compact', micOn);
    micHint.textContent = status === 'error' ? lang.audioErrorHint : lang.startHint;
    micHint.hidden = micOn;
    document.body.classList.toggle('is-listening', micOn);
    if (!micOn) { tuner.setSilent(); fretboard.clearNote(); }
  }

  micBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true; micBtn.disabled = true;
    try {
      if (micOn) await controls.stopAudioSession?.();
      else {
        micBtn.textContent = lang.audioStarting;
        await controls.startAudioSession?.();
      }
    } catch { renderAudio('error'); }
    finally { busy = false; micBtn.disabled = false; renderAudio(micOn ? 'on' : audioBadge.dataset.state === 'error' ? 'error' : 'off'); }
  });

  // Lektion
  const targetNote = h('div', { class: 'lesson__note' }, '–');
  const targetMeta = h('div', { class: 'lesson__meta' });
  const feedback = h('div', { class: 'lesson__feedback', 'data-state': 'idle', 'aria-live': 'polite' }, lang.lessonNoTarget);
  const lessonCard = h('section', { class: 'card lesson' },
    h('h2', { class: 'card__title' }, lang.lessonTitle), targetNote, targetMeta, feedback);

  // Events
  let silenceTimer = null;
  const armSilence = () => {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(() => { tuner.setSilent(); fretboard.clearNote(); }, SILENCE_MS);
  };
  const offs = [
    appState.on(EVENTS.PITCH_FRAME, (f) => {
      history.onPitchFrame(f);
      if (!f || !f.frequency || f.clarity < 0.5) armSilence();
    }),
    appState.on(EVENTS.INSTRUMENT_NOTE, (n) => {
      if (!n) return;
      tuner.setNote(n);
      history.onNote(n);
      if (n.stringIndex != null) fretboard.setNote(n);
      armSilence();
    }),
    appState.on(EVENTS.AUDIO_STATE, (a) => renderAudio(a?.status ?? 'off')),
    appState.on(EVENTS.LESSON_TARGET, (t) => {
      if (!t) return;
      targetNote.textContent = t.targetNote;
      targetMeta.textContent = `${lang.lessonTolerance}: ±${t.toleranceCents} ${lang.unitCents} · ${t.frequency.toFixed(1)} ${lang.unitHz}`;
      feedback.dataset.state = 'waiting';
      feedback.textContent = lang.lessonWaiting;
      fretboard.setTarget(t);
      refreshAll();
    }),
    appState.on(EVENTS.LESSON_FEEDBACK, (f) => {
      if (!f) return;
      feedback.dataset.state = f.isCorrect ? 'ok' : 'bad';
      const c = Math.round(f.centsDeviation);
      feedback.textContent = `${f.isCorrect ? lang.lessonCorrect : lang.lessonIncorrect} (${c > 0 ? '+' : ''}${c} ${lang.unitCents})`;
      refreshAll();
    })
  ];

  const header = h('header', { class: 'app__header' },
    h('div', { class: 'app__brand' },
      h('h1', { class: 'app__title' }, lang.appTitle),
      h('p', { class: 'app__subtitle' }, lang.appSubtitle)),
    h('div', { class: 'app__tools' }, audioBadge, themeBtn));

  rootElement.replaceChildren(h('div', { class: 'app' },
    header, hero,
    h('main', { class: 'grid' }, tuner.el, fretboard.el, history.el, lessonCard, pkgIo.el, transport.el)));
  renderAudio('off');

  return () => { offs.forEach((o) => o()); clearTimeout(silenceTimer); rootElement.replaceChildren(); };
}

export default initAppView;
