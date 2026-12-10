import { h, s } from './dom.js';
import lang from '../../lang/de.js';
import { appState, EVENTS } from '../../core/appState.js';

const RANGE = 50; // ±Cent
const IN_TUNE = 5;

const STORAGE_KEY = 'cellocoach.bridgeControls.v1';
const MATCH_TOLERANCE_CENTS = 55;
const HOLD_FRAMES = 3;
const LEARN_FRAMES = 6;
const COOLDOWN_MS = 650;
const FLASH_MS = 450;

const BRIDGE_BUTTONS = [
  { id: 'play', string: 'C', label: 'Play', icon: '▶' },
  { id: 'record', string: 'G', label: 'Rec', icon: '●' },
  { id: 'stop', string: 'D', label: 'Stop', icon: '■' },
  { id: 'undo', string: 'A', label: 'Undo', icon: '↩' }
];

function loadLearnedFreqs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveLearnedFreqs(map) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

function injectBridgeStyles() {
  if (typeof document === 'undefined' || document.getElementById('tuner-bridge-style')) return;
  const style = document.createElement('style');
  style.id = 'tuner-bridge-style';
  style.textContent = `
    .tuner__bridge {
      margin-top: 1rem;
      padding-top: 0.75rem;
      border-top: 1px solid rgba(128, 128, 128, 0.25);
    }
    .tuner__bridge-hint {
      font-size: 0.78rem;
      opacity: 0.75;
      margin-bottom: 0.5rem;
      text-align: center;
      min-height: 1.1em;
    }
    .tuner__bridge-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 0.45rem;
    }
    .tuner__bridge-btn {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.15rem;
      padding: 0.5rem 0.25rem;
      border-radius: 8px;
      border: 1px solid rgba(128, 128, 128, 0.35);
      background: rgba(128, 128, 128, 0.08);
      color: inherit;
      cursor: pointer;
      font-size: 0.8rem;
      transition: transform 0.12s ease, background 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
    }
    .tuner__bridge-btn[data-learned="true"] {
      border-color: rgba(80, 180, 120, 0.55);
    }
    .tuner__bridge-btn[data-learning="true"] {
      border-color: #f59e0b;
      background: rgba(245, 158, 11, 0.18);
      box-shadow: 0 0 0 2px rgba(245, 158, 11, 0.35);
    }
    .tuner__bridge-btn[data-active="true"] {
      border-color: #22c55e;
      background: rgba(34, 197, 94, 0.32);
      box-shadow: 0 0 14px rgba(34, 197, 94, 0.7);
      transform: scale(1.05);
    }
    .tuner__bridge-icon {
      font-size: 1rem;
      line-height: 1;
    }
    .tuner__bridge-meta {
      font-size: 0.68rem;
      opacity: 0.7;
    }
  `;
  document.head.appendChild(style);
}

/** Stimmgerät-Anzeige (Nadel, Notenname, Cent) + Hinter-dem-Steg-Steuerung. */
export function createTunerGauge({ onBridgeCommand = null } = {}) {
  injectBridgeStyles();

  const note = h('div', { class: 'tuner__note' }, '–');
  const status = h('div', { class: 'tuner__status' }, lang.tunerNoSignal);
  const detail = h('div', { class: 'tuner__detail' });
  const needle = s('line', { x1: 100, y1: 100, x2: 100, y2: 25, class: 'tuner__needle' });
  const ticks = [];
  for (let c = -RANGE; c <= RANGE; c += 10) {
    const a = (c / RANGE) * 60 * Math.PI / 180;
    const r1 = c === 0 ? 70 : 76, r2 = 88;
    ticks.push(s('line', {
      x1: 100 + r1 * Math.sin(a), y1: 100 - r1 * Math.cos(a),
      x2: 100 + r2 * Math.sin(a), y2: 100 - r2 * Math.cos(a),
      class: c === 0 ? 'tuner__tick tuner__tick--center' : 'tuner__tick'
    }));
  }
  const svg = s('svg', { viewBox: '0 0 200 110', class: 'tuner__svg', 'aria-hidden': 'true' },
    ...ticks, needle, s('circle', { cx: 100, cy: 100, r: 5, class: 'tuner__hub' }));

  // --- Hinter-dem-Steg-Buttons (C=Play, G=Rec, D=Stop, A=Undo) ---
  const learnedFreqs = loadLearnedFreqs();
  let learningId = null;
  let learnSamples = [];
  let matchId = null;
  let matchCount = 0;
  let lastTriggerAt = 0;

  const bridgeHint = h('div', { class: 'tuner__bridge-hint' }, 'Hinter dem Steg: Taste antippen zum Anlernen');
  const btnMap = new Map();

  function updateButtonUi(cfg) {
    const refs = btnMap.get(cfg.id);
    if (!refs) return;
    const freq = learnedFreqs[cfg.id];
    refs.btn.dataset.learned = freq ? 'true' : 'false';
    refs.btn.dataset.learning = learningId === cfg.id ? 'true' : 'false';
    refs.meta.textContent = freq ? `${cfg.string} · ${Math.round(freq)} Hz` : `${cfg.string}-Saite`;
  }

  function flashButton(id) {
    const refs = btnMap.get(id);
    if (!refs) return;
    refs.btn.dataset.active = 'true';
    clearTimeout(refs.timer);
    refs.timer = setTimeout(() => {
      refs.btn.dataset.active = 'false';
    }, FLASH_MS);
  }

  const bridgeButtons = BRIDGE_BUTTONS.map((cfg) => {
    const meta = h('span', { class: 'tuner__bridge-meta' }, `${cfg.string}-Saite`);
    const btn = h('button', {
      type: 'button',
      class: 'tuner__bridge-btn',
      'data-cmd': cfg.id,
      'data-learned': 'false',
      'data-learning': 'false',
      'data-active': 'false'
    },
      h('span', { class: 'tuner__bridge-icon', 'aria-hidden': 'true' }, cfg.icon),
      h('span', { class: 'tuner__bridge-label' }, cfg.label),
      meta
    );

    btn.addEventListener('click', () => {
      if (learningId === cfg.id) {
        learningId = null;
        learnSamples = [];
        bridgeHint.textContent = 'Anlernen abgebrochen';
      } else {
        learningId = cfg.id;
        learnSamples = [];
        bridgeHint.textContent = `${cfg.string}-Saite hinter dem Steg streichen (${cfg.label})…`;
      }
      BRIDGE_BUTTONS.forEach(updateButtonUi);
    });

    btnMap.set(cfg.id, { btn, meta, timer: null });
    updateButtonUi(cfg);
    return btn;
  });

  const bridgeBar = h('div', { class: 'tuner__bridge' },
    bridgeHint,
    h('div', { class: 'tuner__bridge-grid' }, ...bridgeButtons)
  );

  const offPitch = appState.on(EVENTS.PITCH_FRAME, (frame) => {
    if (!frame || !(frame.frequency > 0) || frame.clarity < 0.7) {
      matchId = null;
      matchCount = 0;
      return;
    }

    const f = frame.frequency;

    // 1. Anlern-Modus: sammelt stabile Frequenz-Samples für die gewählte Taste
    if (learningId) {
      if (f < 250) return; // normale tiefe Töne ignorieren
      if (learnSamples.length > 0) {
        const ref = learnSamples[0];
        if (Math.abs(1200 * Math.log2(f / ref)) > 60) {
          learnSamples = [f];
          return;
        }
      }
      learnSamples.push(f);
      if (learnSamples.length >= LEARN_FRAMES) {
        const sorted = learnSamples.slice().sort((a, b) => a - b);
        const med = sorted[Math.floor(sorted.length / 2)];
        const savedId = learningId;
        learnedFreqs[savedId] = Number(med.toFixed(1));
        saveLearnedFreqs(learnedFreqs);
        learningId = null;
        learnSamples = [];
        BRIDGE_BUTTONS.forEach(updateButtonUi);
        flashButton(savedId);
        const cfg = BRIDGE_BUTTONS.find((b) => b.id === savedId);
        bridgeHint.textContent = `${cfg.label} gespeichert (${cfg.string}-Saite: ${Math.round(med)} Hz)`;
      }
      return;
    }

    // 2. Erkennungs-Modus: prüft gegen alle angelernten Hinter-dem-Steg-Töne
    const now = performance.now();
    if (now - lastTriggerAt < COOLDOWN_MS) return;

    let bestId = null;
    let bestCents = Infinity;
    for (const cfg of BRIDGE_BUTTONS) {
      const targetHz = learnedFreqs[cfg.id];
      if (!targetHz) continue;
      const cents = Math.abs(1200 * Math.log2(f / targetHz));
      if (cents <= MATCH_TOLERANCE_CENTS && cents < bestCents) {
        bestCents = cents;
        bestId = cfg.id;
      }
    }

    if (bestId && bestId === matchId) {
      matchCount++;
      if (matchCount >= HOLD_FRAMES) {
        lastTriggerAt = now;
        matchId = null;
        matchCount = 0;
        flashButton(bestId);
        const cfg = BRIDGE_BUTTONS.find((b) => b.id === bestId);
        bridgeHint.textContent = `Erkannt: ${cfg.label} (${cfg.string}-Saite)`;
        if (typeof onBridgeCommand === 'function') onBridgeCommand(bestId, cfg);
      }
    } else if (bestId) {
      matchId = bestId;
      matchCount = 1;
    } else {
      matchId = null;
      matchCount = 0;
    }
  });

  const el = h('section', { class: 'card tuner', 'data-state': 'idle' },
    h('h2', { class: 'card__title' }, lang.tunerTitle), svg, note, status, detail, bridgeBar);

  function setNeedle(cents) {
    const c = Math.max(-RANGE, Math.min(RANGE, cents));
    needle.style.transform = `rotate(${(c / RANGE) * 60}deg)`;
    needle.style.transformOrigin = '100px 100px';
  }
  setNeedle(0);

  return {
    el,
    /** @param {import('../../shared/contracts.js').InstrumentNote} n */
    setNote(n) {
      const c = Math.round(n.centsDeviation);
      note.textContent = `${n.noteName}${n.octave}`;
      const ok = Math.abs(c) <= IN_TUNE;
      el.dataset.state = ok ? 'ok' : c < 0 ? 'low' : 'high';
      status.textContent = ok ? lang.tunerInTune : c < 0 ? lang.tunerTooLow : lang.tunerTooHigh;
      detail.textContent = `${c > 0 ? '+' : ''}${c} ${lang.unitCents} · ${n.frequency.toFixed(1)} ${lang.unitHz}`;
      setNeedle(n.centsDeviation);
    },
    setSilent() {
      el.dataset.state = 'idle';
      note.textContent = '–';
      status.textContent = lang.tunerNoSignal;
      detail.textContent = '';
      setNeedle(0);
    },
    dispose() {
      if (typeof offPitch === 'function') offPitch();
    }
  };
}
