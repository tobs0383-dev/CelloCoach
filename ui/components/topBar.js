import { h } from './dom.js';
import lang from '../../lang/de.js';

const BPM_KEY = 'cellocoach:metronomeBpm';
const SIG_KEY = 'cellocoach:metronomeSig';
const REF_KEY = 'cellocoach:referencePitch';

const TIME_SIGNATURES = ['4/4', '3/4', '2/4', '6/8'];

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function createWebAudioMetronome({ onBeat = null } = {}) {
  let ctx = null;
  let running = false;
  let bpm = 90;
  let beatsPerBar = 4;
  let currentBeat = 0;
  let nextNoteTime = 0;
  let timerId = null;
  const LOOKAHEAD_MS = 25;
  const SCHEDULE_AHEAD_SEC = 0.1;

  function ensureContext() {
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) ctx = new AudioCtx();
    }
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function scheduleClick(beatIndex, time) {
    if (!ctx) return;
    const isAccent = beatIndex === 0;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isAccent ? 1080 : 760, time);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(isAccent ? 0.28 : 0.16, time + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(time);
    osc.stop(time + 0.06);

    const delayMs = Math.max(0, (time - ctx.currentTime) * 1000);
    setTimeout(() => {
      if (running && typeof onBeat === 'function') {
        onBeat(beatIndex, isAccent);
      }
    }, delayMs);
  }

  function scheduler() {
    if (!running || !ctx) return;
    while (nextNoteTime < ctx.currentTime + SCHEDULE_AHEAD_SEC) {
      scheduleClick(currentBeat, nextNoteTime);
      const secondsPerBeat = 60 / Math.max(30, bpm);
      nextNoteTime += secondsPerBeat;
      currentBeat = (currentBeat + 1) % Math.max(1, beatsPerBar);
    }
  }

  function start() {
    if (running) return true;
    const audioCtx = ensureContext();
    if (!audioCtx) return false;
    running = true;
    currentBeat = 0;
    nextNoteTime = audioCtx.currentTime + 0.03;
    scheduler();
    timerId = window.setInterval(scheduler, LOOKAHEAD_MS);
    return true;
  }

  function stop() {
    running = false;
    if (timerId != null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  return {
    start,
    stop,
    toggle() {
      if (running) {
        stop();
        return false;
      }
      return start();
    },
    isRunning: () => running,
    setBpm(nextBpm) {
      bpm = clamp(Math.round(nextBpm), 30, 240);
    },
    getBpm: () => bpm,
    setSignature(sig) {
      const num = parseInt(String(sig).split('/')[0], 10);
      beatsPerBar = Number.isFinite(num) && num > 0 ? num : 4;
      currentBeat = 0;
    },
    dispose() {
      stop();
      if (ctx && typeof ctx.close === 'function') {
        ctx.close().catch(() => {});
        ctx = null;
      }
    }
  };
}

/**
 * Strikt einzeilige Kopfzeile (~40px) für iPhone (ab 320px), iPad & Desktop:
 * 1. ☰ Menü-Popover (Theme, Instrument, Layout-Reset, Paket-I/O öffnen)
 * 2. Kompakter Mikrofon-Toggle-Button
 * 3. Kompakte Lektions-Transport-Gruppe (◀ / ▶ / ■ / ⏭ + Kurz-Fortschritt)
 * 4. BPM-/Metronom-Button + Popover (Metronom An/Aus, BPM-Slider & -/+, Taktart, Stimmton A4)
 */
export function createTopBar({
  controls = {},
  theme = 'dark',
  onToggleTheme = null,
  onResetLayout = null,
  onOpenPackageWindow = null
} = {}) {
  const lesson = controls.lesson || {};

  // Persistierte Werte laden
  let currentBpm = clamp(Number(localStorage.getItem(BPM_KEY)) || 90, 30, 240);
  let currentSig = TIME_SIGNATURES.includes(localStorage.getItem(SIG_KEY))
    ? localStorage.getItem(SIG_KEY)
    : '4/4';
  let currentA4 = clamp(Number(localStorage.getItem(REF_KEY)) || 440, 410, 470);
  let currentTheme = theme;

  // Initial Referenzton an Engine melden (falls unterstützt)
  try { controls.setReferencePitch?.(currentA4); } catch {}

  let openPopover = null; // 'menu' | 'bpm' | null

  // =========================================================================
  // 1. ☰ MENÜ-BUTTON & POPOVER
  // =========================================================================
  const menuBtn = h('button', {
    type: 'button',
    class: 'tbar__btn tbar__btn--icon',
    'aria-label': lang.menuTitle || 'Menü',
    'aria-expanded': 'false',
    title: lang.menuTitle || 'Menü'
  }, '☰');

  const themeActionBtn = h('button', {
    type: 'button',
    class: 'tpop__btn'
  });
  const updateThemeBtnLabel = () => {
    const label = currentTheme === 'dark'
      ? (lang.themeLight || 'Helles Design')
      : (lang.themeDark || 'Dunkles Design');
    themeActionBtn.textContent = `☀/☾ ${label}`;
  };
  updateThemeBtnLabel();
  themeActionBtn.addEventListener('click', () => {
    currentTheme = onToggleTheme ? onToggleTheme() : (currentTheme === 'dark' ? 'light' : 'dark');
    updateThemeBtnLabel();
  });

  // Instrument-Auswahl im Menü
  const instrumentIds = controls.listInstruments?.() ?? ['cello'];
  const instrumentSelect = h('select', {
    class: 'tpop__select',
    'aria-label': lang.instrument || 'Instrument'
  }, instrumentIds.map((id) =>
    h('option', { value: id }, lang.instrumentNames?.[id] ?? id)
  ));
  instrumentSelect.value = controls.getActiveInstrument?.()?.id ?? instrumentIds[0] ?? 'cello';
  instrumentSelect.addEventListener('change', () => {
    controls.setActiveInstrument?.(instrumentSelect.value);
  });

  const pkgOpenBtn = h('button', {
    type: 'button',
    class: 'tpop__btn',
    onclick: () => {
      closePopovers();
      onOpenPackageWindow?.();
    }
  }, `📦 ${lang.zipTitle || 'Übungspaket (ZIP)'}`);

  const resetLayoutBtn = h('button', {
    type: 'button',
    class: 'tpop__btn',
    onclick: () => {
      closePopovers();
      onResetLayout?.();
    }
  }, '⊞ Fenster-Layout zurücksetzen');

  const menuPopover = h('div', {
    class: 'tpop tpop--menu',
    role: 'dialog',
    'aria-label': lang.menuTitle || 'Menü',
    hidden: true
  },
    h('div', { class: 'tpop__brand' }, lang.appTitle || 'CelloCoach'),
    h('label', { class: 'tpop__field' },
      h('span', { class: 'tpop__label' }, lang.instrument || 'Instrument'),
      instrumentSelect
    ),
    themeActionBtn,
    pkgOpenBtn,
    resetLayoutBtn
  );

  // =========================================================================
  // 2. KOMPAKTER MIKROFON-TOGGLE
  // =========================================================================
  let micBusy = false;
  let micStatus = 'off';

  const micDot = h('span', { class: 'tbar__mic-dot', 'aria-hidden': 'true' });
  const micLabel = h('span', { class: 'tbar__mic-text' }, 'Mikro');
  const micBtn = h('button', {
    type: 'button',
    class: 'tbar__btn tbar__mic',
    'data-state': 'off',
    'aria-pressed': 'false',
    title: lang.startMic || 'Mikrofon starten'
  }, micDot, micLabel);

  function renderAudio(status = 'off') {
    micStatus = status;
    const isOn = status === 'on';
    micBtn.dataset.state = status;
    micBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    micBtn.title = isOn
      ? (lang.stopMic || 'Mikrofon stoppen')
      : status === 'error'
        ? (lang.audioError || 'Mikrofon-Fehler')
        : (lang.startMic || 'Mikrofon starten');
    micLabel.textContent = isOn ? 'Aktiv' : status === 'error' ? 'Fehler' : 'Mikro';
  }

  micBtn.addEventListener('click', async () => {
    if (micBusy) return;
    micBusy = true;
    micBtn.disabled = true;
    try {
      if (micStatus === 'on') {
        await controls.stopAudioSession?.();
      } else {
        micLabel.textContent = '…';
        await controls.startAudioSession?.();
      }
    } catch {
      renderAudio('error');
    } finally {
      micBusy = false;
      micBtn.disabled = false;
    }
  });

  // =========================================================================
  // 3. LEKTIONS-TRANSPORT (◀ ▶ ■ ⏭ + kompakter Fortschritt)
  // =========================================================================
  const progressBadge = h('span', { class: 'tbar__prog', hidden: true });

  function refreshProgress() {
    try {
      const p = lesson?.getProgress?.();
      if (p == null) {
        progressBadge.hidden = true;
        progressBadge.textContent = '';
        return;
      }
      const txt = typeof p === 'object'
        ? `${p.current ?? p.index ?? 0}/${p.total ?? p.count ?? '?'}`
        : String(p);
      progressBadge.textContent = txt;
      progressBadge.hidden = !txt;
    } catch {
      progressBadge.hidden = true;
      progressBadge.textContent = '';
    }
  }

  const makeTransportBtn = (icon, titleText, fn, extraClass = '') => {
    const b = h('button', {
      type: 'button',
      class: `tbar__tbtn ${extraClass}`.trim(),
      title: titleText,
      'aria-label': titleText,
      disabled: typeof fn !== 'function',
      onclick: async () => {
        if (typeof fn !== 'function') return;
        await fn();
        refreshProgress();
      }
    }, icon);
    return b;
  };

  const prevFn = lesson.prev || lesson.previous || (lesson.start ? () => lesson.start() : null);
  const playFn = lesson.start ? () => lesson.start() : null;
  const stopFn = lesson.stop ? () => lesson.stop() : null;
  const nextFn = lesson.next ? () => lesson.next() : null;

  const btnPrev = makeTransportBtn('◀', 'Zurück / Neustart', prevFn);
  const btnPlay = makeTransportBtn('▶', lang.lessonStart || 'Übung starten', playFn, 'tbar__tbtn--play');
  const btnStop = makeTransportBtn('■', lang.lessonStop || 'Übung beenden', stopFn);
  const btnNext = makeTransportBtn('⏭', lang.lessonNext || 'Weiter', nextFn);

  const transportGroup = h('div', {
    class: 'tbar__transport',
    role: 'group',
    'aria-label': lang.transportTitle || 'Lektionssteuerung'
  }, btnPrev, btnPlay, btnStop, btnNext, progressBadge);

  refreshProgress();

  // =========================================================================
  // 4. BPM / METRONOM-BUTTON & POPOVER (inkl. Taktart & Stimmton A4)
  // =========================================================================
  const bpmPulseDot = h('span', { class: 'tbar__bpm-pulse', 'aria-hidden': 'true' }, '♩');
  const bpmValueText = h('span', { class: 'tbar__bpm-val' }, String(currentBpm));
  const bpmUnitText = h('span', { class: 'tbar__bpm-unit' }, 'BPM');

  const bpmBtn = h('button', {
    type: 'button',
    class: 'tbar__btn tbar__bpm',
    'data-running': 'false',
    'aria-expanded': 'false',
    title: 'Metronom & Stimmton (BPM / A4)'
  }, bpmPulseDot, bpmValueText, bpmUnitText);

  let pulseTimer = null;
  const metronome = createWebAudioMetronome({
    onBeat(_beatIdx, isAccent) {
      bpmBtn.dataset.beat = isAccent ? 'accent' : 'tick';
      clearTimeout(pulseTimer);
      pulseTimer = setTimeout(() => {
        bpmBtn.dataset.beat = 'idle';
      }, 110);
    }
  });
  metronome.setBpm(currentBpm);
  metronome.setSignature(currentSig);

  const metroToggleBtn = h('button', {
    type: 'button',
    class: 'tpop__metro-toggle',
    'data-running': 'false'
  }, '▶ Metronom starten');

  const bpmReadout = h('strong', { class: 'tpop__bpm-readout' }, `${currentBpm} BPM`);
  const bpmSlider = h('input', {
    type: 'range',
    class: 'tpop__slider',
    min: '30',
    max: '240',
    step: '1',
    value: String(currentBpm),
    'aria-label': 'Tempo in BPM'
  });

  function applyBpm(val) {
    currentBpm = clamp(Math.round(Number(val) || 90), 30, 240);
    metronome.setBpm(currentBpm);
    bpmValueText.textContent = String(currentBpm);
    bpmReadout.textContent = `${currentBpm} BPM`;
    bpmSlider.value = String(currentBpm);
    try { localStorage.setItem(BPM_KEY, String(currentBpm)); } catch {}
  }

  metroToggleBtn.addEventListener('click', () => {
    const running = metronome.toggle();
    bpmBtn.dataset.running = running ? 'true' : 'false';
    metroToggleBtn.dataset.running = running ? 'true' : 'false';
    metroToggleBtn.textContent = running ? '■ Metronom stoppen' : '▶ Metronom starten';
  });

  bpmSlider.addEventListener('input', () => applyBpm(bpmSlider.value));

  const bpmMinus5 = h('button', { type: 'button', class: 'tpop__step', onclick: () => applyBpm(currentBpm - 5) }, '−5');
  const bpmMinus1 = h('button', { type: 'button', class: 'tpop__step', onclick: () => applyBpm(currentBpm - 1) }, '−');
  const bpmPlus1 = h('button', { type: 'button', class: 'tpop__step', onclick: () => applyBpm(currentBpm + 1) }, '+');
  const bpmPlus5 = h('button', { type: 'button', class: 'tpop__step', onclick: () => applyBpm(currentBpm + 5) }, '+5');

  // Taktart-Buttons
  const sigButtons = TIME_SIGNATURES.map((sig) => {
    const b = h('button', {
      type: 'button',
      class: `tpop__chip${sig === currentSig ? ' is-active' : ''}`,
      onclick: () => {
        currentSig = sig;
        metronome.setSignature(sig);
        sigButtons.forEach((btn) => btn.classList.toggle('is-active', btn.textContent === sig));
        try { localStorage.setItem(SIG_KEY, sig); } catch {}
      }
    }, sig);
    return b;
  });

  // Stimmton A4 (440–443 Hz Schnellwahl + +/-)
  const a4Readout = h('strong', { class: 'tpop__a4-val' }, `${currentA4} ${lang.unitHz || 'Hz'}`);
  function applyA4(nextHz) {
    currentA4 = clamp(Math.round(Number(nextHz) || 440), 410, 470);
    a4Readout.textContent = `${currentA4} ${lang.unitHz || 'Hz'}`;
    controls.setReferencePitch?.(currentA4);
    try { localStorage.setItem(REF_KEY, String(currentA4)); } catch {}
  }

  const a4Minus = h('button', { type: 'button', class: 'tpop__step', onclick: () => applyA4(currentA4 - 1) }, '−');
  const a4Plus = h('button', { type: 'button', class: 'tpop__step', onclick: () => applyA4(currentA4 + 1) }, '+');

  const bpmPopover = h('div', {
    class: 'tpop tpop--bpm',
    role: 'dialog',
    'aria-label': 'Metronom & Stimmton',
    hidden: true
  },
    metroToggleBtn,
    h('div', { class: 'tpop__row tpop__row--between' },
      h('span', { class: 'tpop__label' }, 'Tempo'),
      bpmReadout
    ),
    bpmSlider,
    h('div', { class: 'tpop__stepper-row' }, bpmMinus5, bpmMinus1, bpmPlus1, bpmPlus5),
    h('div', { class: 'tpop__section' },
      h('span', { class: 'tpop__label' }, 'Taktart'),
      h('div', { class: 'tpop__chips' }, ...sigButtons)
    ),
    h('div', { class: 'tpop__section' },
      h('div', { class: 'tpop__row tpop__row--between' },
        h('span', { class: 'tpop__label' }, lang.referencePitch || 'Kammerton A4'),
        h('div', { class: 'tpop__a4-controls' }, a4Minus, a4Readout, a4Plus)
      )
    )
  );

  // =========================================================================
  // POPOVER-MANAGEMENT (Außenklick & Escape schließt)
  // =========================================================================
  function setPopover(which) {
    openPopover = openPopover === which ? null : which;
    menuPopover.hidden = openPopover !== 'menu';
    bpmPopover.hidden = openPopover !== 'bpm';
    menuBtn.setAttribute('aria-expanded', openPopover === 'menu' ? 'true' : 'false');
    bpmBtn.setAttribute('aria-expanded', openPopover === 'bpm' ? 'true' : 'false');
  }

  function closePopovers() {
    if (!openPopover) return;
    openPopover = null;
    menuPopover.hidden = true;
    bpmPopover.hidden = true;
    menuBtn.setAttribute('aria-expanded', 'false');
    bpmBtn.setAttribute('aria-expanded', 'false');
  }

  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setPopover('menu');
  });

  bpmBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setPopover('bpm');
  });

  const onDocPointerDown = (e) => {
    if (!openPopover) return;
    if (
      menuPopover.contains(e.target) ||
      bpmPopover.contains(e.target) ||
      menuBtn.contains(e.target) ||
      bpmBtn.contains(e.target)
    ) {
      return;
    }
    closePopovers();
  };

  const onDocKeyDown = (e) => {
    if (e.key === 'Escape') closePopovers();
  };

  document.addEventListener('pointerdown', onDocPointerDown);
  document.addEventListener('keydown', onDocKeyDown);

  const el = h('header', { class: 'tbar' },
    h('div', { class: 'tbar__left' }, menuBtn, micBtn),
    transportGroup,
    h('div', { class: 'tbar__right' }, bpmBtn),
    menuPopover,
    bpmPopover
  );

  return {
    el,
    renderAudio,
    refreshProgress,
    setThemeState(nextTheme) {
      currentTheme = nextTheme;
      updateThemeBtnLabel();
    },
    dispose() {
      clearTimeout(pulseTimer);
      metronome.dispose();
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('keydown', onDocKeyDown);
    }
  };
}

export default createTopBar;
