import { h } from './dom.js';
import lang from '../../lang/de.js';
import { appState, EVENTS } from '../../core/appState.js';

const THEME_KEY = 'cellocoach:theme';
const METRO_KEY = 'cellocoach:metronome.v1';
const MODE_KEY = 'cellocoach:mode.v1';

const APP_MODES = [
  { id: 'intonation', label: 'Intonation', isPlaceholder: false },
  { id: 'learn', label: 'Lernmodus', isPlaceholder: true },
  { id: 'editor', label: 'Editor', isPlaceholder: false }
];

function loadMetroPrefs() {
  try {
    const raw = localStorage.getItem(METRO_KEY);
    const p = raw ? JSON.parse(raw) : {};
    return {
      bpm: Math.max(30, Math.min(240, Number(p.bpm) || 90)),
      meter: ['4/4', '3/4', '2/4', '6/8'].includes(p.meter) ? p.meter : '4/4',
      a4: Math.max(410, Math.min(470, Number(p.a4) || 440))
    };
  } catch {
    return { bpm: 90, meter: '4/4', a4: 440 };
  }
}

function saveMetroPrefs(prefs) {
  try {
    localStorage.setItem(METRO_KEY, JSON.stringify(prefs));
  } catch {}
}

function injectTopBarPopoverStyles() {
  if (typeof document === 'undefined') return;
  let style = document.getElementById('tbar-mode-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'tbar-mode-style';
    document.head.appendChild(style);
  }
  style.textContent = `
    .tbar { position: relative; overflow: visible !important; z-index: 60; }
    .tbar__pop-anchor { position: relative; display: inline-flex; align-items: center; flex: 0 0 auto; }
    .tbar__pop {
      position: absolute !important; top: calc(100% + 6px) !important; z-index: 500 !important;
      display: flex; flex-direction: column; gap: 10px;
      background: var(--surface, #181d27) !important; border: 1px solid var(--border, #2c3547) !important;
      border-radius: 12px !important; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5) !important;
      padding: 12px; color: var(--text, #e8ecf4);
    }
    .tbar__pop[hidden] { display: none !important; }
    .tbar__pop--menu { left: 0 !important; right: auto !important; min-width: 220px; }
    .tbar__pop--mode, .tbar__pop--file { left: 0 !important; right: auto !important; min-width: 215px; padding: 8px !important; gap: 6px; }
    .tbar__pop--bpm { right: 0 !important; left: auto !important; min-width: 250px; }
    .tbar__btn--mic { cursor: pointer; position: relative; z-index: 2; pointer-events: auto !important; }
    .tbar__btn--mode, .tbar__btn--file { gap: 5px; padding: 0 9px; font-weight: 600; max-width: 132px; }
    .tbar__mode-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tbar__mode-caret { font-size: 0.68rem; opacity: 0.72; line-height: 1; }
    .tbar__mode-list { display: flex; flex-direction: column; gap: 3px; }
    .tbar__mode-item {
      display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%;
      padding: 7px 10px; border-radius: 8px; border: 1px solid transparent; background: transparent;
      color: var(--text); font: inherit; font-size: 0.84rem; text-align: left; cursor: pointer;
    }
    .tbar__mode-item:hover { background: var(--surface-2); }
    .tbar__mode-item.is-active {
      background: color-mix(in srgb, var(--accent) 18%, var(--surface-2));
      border-color: var(--accent); font-weight: 700;
    }
    .tbar__menu-sep { height: 1px; background: var(--border, #2c3547); margin: 3px 4px; }
    .tbar__mode-tag {
      font-size: 0.68rem; padding: 1px 6px; border-radius: 999px;
      background: var(--surface-2); color: var(--muted); border: 1px solid var(--border); font-weight: 500;
    }
    @media (max-width: 480px) { .tbar__btn--mode, .tbar__btn--file { padding: 0 6px; max-width: 96px; } }
  `;
}

export function createTopBar(controls = {}, options = {}) {
  injectTopBarPopoverStyles();

  const {
    onOpenWindow = null,
    onResetLayout = null,
    onModeChange = null,
    onFileAction = null
  } = options;

  const lesson = controls.lesson || {};
  const prefs = loadMetroPrefs();
  controls.setReferencePitch?.(prefs.a4);

  const applyTheme = (t) => { document.documentElement.dataset.theme = t; };
  let theme = localStorage.getItem(THEME_KEY)
    ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  applyTheme(theme);

  let openPopoverName = null;

  // 1. ☰ MENÜ + POPOVER
  const menuBtn = h('button', {
    type: 'button',
    class: 'tbar__btn tbar__btn--menu',
    'aria-expanded': 'false',
    'aria-label': lang.menuTitle || 'Menü',
    title: lang.menuTitle || 'Menü'
  }, '☰');

  const ids = controls.listInstruments?.() ?? ['cello'];
  const instSelect = h('select', { class: 'input input--sm', id: 'tbar-instrument' },
    ids.map((id) => h('option', { value: id }, lang.instrumentNames?.[id] ?? id))
  );
  instSelect.value = controls.getActiveInstrument?.()?.id ?? ids[0] ?? 'cello';
  instSelect.addEventListener('change', () => controls.setActiveInstrument?.(instSelect.value));

  const themeToggleBtn = h('button', { type: 'button', class: 'btn btn--secondary btn--sm tbar__fullbtn' });
  const syncThemeLabel = () => {
    themeToggleBtn.textContent = theme === 'dark' ? (lang.themeLight || '☀ Hell') : (lang.themeDark || '☾ Dunkel');
  };
  syncThemeLabel();
  themeToggleBtn.addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(THEME_KEY, theme);
    applyTheme(theme);
    syncThemeLabel();
  });

  const openPkgBtn = h('button', {
    type: 'button',
    class: 'btn btn--secondary btn--sm tbar__fullbtn',
    onclick: () => { closePopovers(); onOpenWindow?.('package'); }
  }, `📦 ${lang.zipTitle || 'Paket-I/O'}`);

  const resetGridBtn = h('button', {
    type: 'button',
    class: 'btn btn--ghost btn--sm tbar__fullbtn',
    onclick: () => { closePopovers(); onResetLayout?.(); }
  }, '↺ Layout zurücksetzen');

  const menuPopover = h('div', { class: 'tbar__pop tbar__pop--menu', hidden: true },
    h('div', { class: 'tbar__pop-title' }, lang.appTitle || 'CelloCoach'),
    h('label', { class: 'tbar__field', for: 'tbar-instrument' }, h('span', {}, lang.instrument || 'Instrument'), instSelect),
    h('div', { class: 'tbar__pop-actions' }, themeToggleBtn, openPkgBtn, resetGridBtn)
  );

  // 2. MIKROFON-TOGGLE
  let micBusy = false;
  let micOn = false;
  let audioStatus = 'off';
  let lastErrorMsg = '';

  const micDot = h('span', { class: 'tbar__mic-dot', 'aria-hidden': 'true' });
  const micLabel = h('span', { class: 'tbar__mic-label' }, 'Mikro');
  const micBtn = h('button', {
    type: 'button',
    class: 'tbar__btn tbar__btn--mic',
    'data-state': 'off',
    'aria-pressed': 'false',
    title: lang.startMic || 'Mikrofon starten'
  }, micDot, micLabel);

  function renderAudio(status, detailMsg = '') {
    audioStatus = status || 'off';
    micOn = audioStatus === 'on';
    if (detailMsg) lastErrorMsg = detailMsg;
    if (audioStatus !== 'error') lastErrorMsg = '';
    micBtn.dataset.state = audioStatus;
    micBtn.setAttribute('aria-pressed', micOn ? 'true' : 'false');
    micBtn.title = micOn
      ? (lang.stopMic || 'Mikrofon stoppen')
      : audioStatus === 'error'
        ? (lastErrorMsg || lang.audioErrorHint || 'Mikrofon-Fehler')
        : (lang.startMic || 'Mikrofon starten');
    micLabel.textContent = micOn ? 'Aktiv' : audioStatus === 'error' ? 'Fehler' : 'Mikro';
  }

  const offAudioDiag = appState.on(EVENTS.AUDIO_STATE, (s) => {
    if (s?.status === 'error' && s?.message) {
      console.error('[CelloCoach AudioError]', s.message);
      renderAudio('error', s.message);
    }
  });

  micBtn.addEventListener('click', async () => {
    if (micBusy) return;
    closePopovers();
    if (typeof controls.startAudioSession !== 'function') {
      renderAudio('error', 'startAudioSession nicht verbunden');
      return;
    }
    micBusy = true;
    micBtn.disabled = true;
    try {
      if (micOn) {
        await controls.stopAudioSession?.();
      } else {
        micLabel.textContent = '…';
        await controls.startAudioSession();
      }
    } catch (err) {
      renderAudio('error', err?.message || String(err));
    } finally {
      micBusy = false;
      micBtn.disabled = false;
      renderAudio(audioStatus, lastErrorMsg);
    }
  });
  // 2b. MODUS-BUTTON + DROPDOWN
  const savedMode = localStorage.getItem(MODE_KEY);
  let activeModeId = APP_MODES.some((m) => m.id === savedMode) ? savedMode : 'intonation';
  const getActiveMode = () => APP_MODES.find((m) => m.id === activeModeId) || APP_MODES[0];

  const modeLabelEl = h('span', { class: 'tbar__mode-label' }, getActiveMode().label);
  const modeCaretEl = h('span', { class: 'tbar__mode-caret', 'aria-hidden': 'true' }, '▾');
  const modeBtn = h('button', {
    type: 'button',
    class: 'tbar__btn tbar__btn--mode',
    'aria-expanded': 'false',
    'aria-haspopup': 'menu',
    title: `Modus: ${getActiveMode().label}`
  }, modeLabelEl, modeCaretEl);

  const modeItemBtns = new Map();

  // 2c. DATEI-BUTTON + KONTEXTSENSITIVES DROPDOWN (für ALLE Modi nutzbar)
  const fileBtn = h('button', {
    type: 'button',
    class: 'tbar__btn tbar__btn--file',
    'aria-expanded': 'false',
    'aria-haspopup': 'menu',
    title: 'Datei-Menü'
  },
    h('span', { class: 'tbar__mode-label' }, 'Datei'),
    h('span', { class: 'tbar__mode-caret', 'aria-hidden': 'true' }, '▾')
  );

  const fileListEl = h('div', { class: 'tbar__mode-list', role: 'menu' });
  const filePopover = h('div', { class: 'tbar__pop tbar__pop--file', hidden: true }, fileListEl);

  function mkFileItem(label, actionId, tagText = null) {
    return h('button', {
      type: 'button',
      role: 'menuitem',
      class: 'tbar__mode-item',
      onclick: () => { closePopovers(); onFileAction?.(actionId, activeModeId); }
    },
      h('span', {}, label),
      tagText ? h('span', { class: 'tbar__mode-tag' }, tagText) : null
    );
  }

  function rebuildFileMenu() {
    if (activeModeId === 'editor') {
      fileListEl.replaceChildren(
        mkFileItem('📄 Neues leeres Stück', 'editor:new'),
        mkFileItem('📂 Stück / Take öffnen…', 'editor:open', '.json'),
        mkFileItem('💾 Stück speichern', 'editor:save', '.json'),
        h('div', { class: 'tbar__menu-sep' }),
        mkFileItem('📦 Übungspaket (ZIP)…', 'global:package')
      );
    } else {
      fileListEl.replaceChildren(
        mkFileItem('🎵 Audio / Take importieren…', 'session:import', '.wav/.json'),
        mkFileItem('💾 Mitschnitt exportieren…', 'session:export'),
        mkFileItem('🎼 In Editor öffnen', 'session:to-editor'),
        h('div', { class: 'tbar__menu-sep' }),
        mkFileItem('📦 Übungspaket öffnen (ZIP)…', 'global:package'),
        mkFileItem('✕ Zuletzt gespielt leeren', 'session:clear')
      );
    }
  }

  function setMode(nextId, notify = true) {
    const found = APP_MODES.find((m) => m.id === nextId);
    if (!found) return;
    activeModeId = found.id;
    try { localStorage.setItem(MODE_KEY, activeModeId); } catch {}
    document.documentElement.dataset.appMode = activeModeId;
    modeLabelEl.textContent = found.label;
    modeBtn.title = `Modus: ${found.label}`;
    modeItemBtns.forEach((btn, id) => {
      const isAct = id === activeModeId;
      btn.classList.toggle('is-active', isAct);
      btn.setAttribute('aria-checked', isAct ? 'true' : 'false');
    });
    rebuildFileMenu();
    if (notify) onModeChange?.(activeModeId, found);
  }

  const modeList = h('div', { class: 'tbar__mode-list', role: 'menu' },
    ...APP_MODES.map((m) => {
      const itemBtn = h('button', {
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': m.id === activeModeId ? 'true' : 'false',
        class: `tbar__mode-item${m.id === activeModeId ? ' is-active' : ''}`,
        onclick: () => { setMode(m.id, true); closePopovers(); }
      },
        h('span', {}, m.label),
        m.isPlaceholder ? h('span', { class: 'tbar__mode-tag' }, 'Vorschau') : null
      );
      modeItemBtns.set(m.id, itemBtn);
      return itemBtn;
    })
  );

  document.documentElement.dataset.appMode = activeModeId;
  rebuildFileMenu();

  const modePopover = h('div', { class: 'tbar__pop tbar__pop--mode', hidden: true },
    h('div', { class: 'tbar__pop-title' }, 'Modus wählen'),
    modeList
  );

  // 3. LEKTIONS-TRANSPORT (◀ ▶ ■ ⏭)
  const progressBadge = h('span', { class: 'tbar__progress' }, '');
  function refreshProgress() {
    try {
      const p = lesson?.getProgress?.();
      if (p == null) { progressBadge.textContent = ''; return; }
      if (typeof p === 'object') {
        progressBadge.textContent = `${p.current ?? p.index ?? 0}/${p.total ?? p.count ?? '?'}`;
      } else {
        progressBadge.textContent = String(p);
      }
    } catch { progressBadge.textContent = ''; }
  }

  const mkTransportBtn = (icon, title, fn, disabled = false) =>
    h('button', {
      type: 'button',
      class: 'tbar__tbtn',
      title,
      'aria-label': title,
      disabled,
      onclick: async () => { closePopovers(); await fn?.(); refreshProgress(); }
    }, icon);

  const prevFn = lesson.prev || lesson.previous || null;
  const transportGroup = h('div', { class: 'tbar__transport', role: 'group', 'aria-label': lang.transportTitle || 'Lektion' },
    mkTransportBtn('◀', 'Vorherige Übungsnote', prevFn, !prevFn),
    mkTransportBtn('▶', lang.lessonStart || 'Lektion starten', lesson.start || null, !lesson.start),
    mkTransportBtn('■', lang.lessonStop || 'Lektion stoppen', lesson.stop || null, !lesson.stop),
    mkTransportBtn('⏭', lang.lessonNext || 'Nächste Note', lesson.next || null, !lesson.next),
    progressBadge
  );
  refreshProgress();

  // 4. METRONOM & STIMMTON-POPOVER (`♩ 90 BPM`)
  let metroRunning = false;
  let metroCtx = null;
  let metroTimer = null;
  let nextNoteTime = 0;
  let beatIndex = 0;
  const pulseTimers = new Set();

  const metroDot = h('span', { class: 'tbar__metro-dot', 'aria-hidden': 'true' });
  const metroText = h('span', { class: 'tbar__bpm-text' }, `♩ ${prefs.bpm}`);
  const metroUnit = h('span', { class: 'tbar__bpm-unit' }, 'BPM');
  const metroBtn = h('button', {
    type: 'button',
    class: 'tbar__btn tbar__btn--bpm',
    'aria-expanded': 'false',
    'data-running': 'false',
    title: 'Metronom & Stimmton'
  }, metroDot, metroText, metroUnit);

  const beatsPerBar = () => (prefs.meter === '3/4' ? 3 : prefs.meter === '2/4' ? 2 : prefs.meter === '6/8' ? 6 : 4);

  function triggerVisualPulse(isDownbeat, delayMs) {
    const t = setTimeout(() => {
      pulseTimers.delete(t);
      if (!metroRunning) return;
      metroBtn.classList.remove('is-beat', 'is-downbeat');
      void metroBtn.offsetWidth;
      metroBtn.classList.add('is-beat');
      if (isDownbeat) metroBtn.classList.add('is-downbeat');
    }, Math.max(0, delayMs));
    pulseTimers.add(t);
  }

  function scheduleClick(time, isDownbeat) {
    if (!metroCtx) return;
    const osc = metroCtx.createOscillator();
    const gain = metroCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isDownbeat ? 1120 : 760, time);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(isDownbeat ? 0.28 : 0.16, time + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);
    osc.connect(gain);
    gain.connect(metroCtx.destination);
    osc.start(time);
    osc.stop(time + 0.06);
    triggerVisualPulse(isDownbeat, (time - metroCtx.currentTime) * 1000);
  }

  function schedulerTick() {
    if (!metroRunning || !metroCtx) return;
    while (nextNoteTime < metroCtx.currentTime + 0.1) {
      const bpb = beatsPerBar();
      scheduleClick(nextNoteTime, (beatIndex % bpb) === 0);
      const secPerBeat = 60 / prefs.bpm;
      nextNoteTime += prefs.meter === '6/8' ? secPerBeat / 2 : secPerBeat;
      beatIndex = (beatIndex + 1) % bpb;
    }
  }

  function startMetronome(resetBar = true) {
    if (metroRunning) {
      if (resetBar) beatIndex = 0;
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!metroCtx) metroCtx = new AudioCtx();
    if (metroCtx.state === 'suspended') metroCtx.resume();
    metroRunning = true;
    beatIndex = 0;
    nextNoteTime = metroCtx.currentTime + 0.02;
    metroBtn.dataset.running = 'true';
    metroToggleBtn.textContent = '■ Metronom Stop';
    metroToggleBtn.classList.replace('btn--primary', 'btn--secondary');
    schedulerTick();
    metroTimer = setInterval(schedulerTick, 25);
  }

  function stopMetronome() {
    metroRunning = false;
    clearInterval(metroTimer);
    metroTimer = null;
    pulseTimers.forEach((t) => clearTimeout(t));
    pulseTimers.clear();
    metroBtn.dataset.running = 'false';
    metroBtn.classList.remove('is-beat', 'is-downbeat');
    metroToggleBtn.textContent = '▶ Metronom Start';
    metroToggleBtn.classList.replace('btn--secondary', 'btn--primary');
  }

  const metroToggleBtn = h('button', {
    type: 'button',
    class: 'btn btn--primary btn--sm tbar__fullbtn',
    onclick: () => (metroRunning ? stopMetronome() : startMetronome())
  }, '▶ Metronom Start');

  const bpmValueEl = h('strong', { class: 'tbar__bpm-readout' }, `${prefs.bpm} BPM`);
  const bpmSlider = h('input', { type: 'range', min: 30, max: 240, step: 1, value: prefs.bpm, class: 'tbar__slider', 'aria-label': 'BPM' });

  function setBpm(next) {
    prefs.bpm = Math.max(30, Math.min(240, Math.round(Number(next) || 90)));
    bpmSlider.value = String(prefs.bpm);
    bpmValueEl.textContent = `${prefs.bpm} BPM`;
    metroText.textContent = `♩ ${prefs.bpm}`;
    saveMetroPrefs(prefs);
  }
  bpmSlider.addEventListener('input', () => setBpm(bpmSlider.value));

  const meterButtons = ['4/4', '3/4', '2/4', '6/8'].map((m) =>
    h('button', {
      type: 'button',
      class: `btn btn--ghost btn--xs${prefs.meter === m ? ' is-active' : ''}`,
      onclick: () => {
        prefs.meter = m;
        beatIndex = 0;
        meterButtons.forEach((x) => x.classList.toggle('is-active', x.textContent === m));
        saveMetroPrefs(prefs);
      }
    }, m)
  );

  const a4ValueEl = h('strong', {}, `${prefs.a4} ${lang.unitHz || 'Hz'}`);
  function setA4(next) {
    prefs.a4 = Math.max(410, Math.min(470, Math.round(Number(next) || 440)));
    a4ValueEl.textContent = `${prefs.a4} ${lang.unitHz || 'Hz'}`;
    controls.setReferencePitch?.(prefs.a4);
    saveMetroPrefs(prefs);
  }

  const metroPopover = h('div', { class: 'tbar__pop tbar__pop--bpm', hidden: true },
    metroToggleBtn,
    h('div', { class: 'tbar__pop-row' }, h('span', { class: 'tbar__pop-label' }, 'Tempo'), bpmValueEl),
    bpmSlider,
    h('div', { class: 'tbar__stepper' },
      h('button', { type: 'button', class: 'btn btn--secondary btn--touch', onclick: () => setBpm(prefs.bpm - 5) }, '−5'),
      h('button', { type: 'button', class: 'btn btn--secondary btn--touch', onclick: () => setBpm(prefs.bpm - 1) }, '−'),
      h('button', { type: 'button', class: 'btn btn--secondary btn--touch', onclick: () => setBpm(prefs.bpm + 1) }, '+'),
      h('button', { type: 'button', class: 'btn btn--secondary btn--touch', onclick: () => setBpm(prefs.bpm + 5) }, '+5')
    ),
    h('div', { class: 'tbar__field' }, h('span', {}, 'Taktart'), h('div', { class: 'tbar__pills' }, ...meterButtons)),
    h('div', { class: 'tbar__field' },
      h('span', {}, `${lang.referencePitch || 'Stimmton A4'}`),
      h('div', { class: 'tbar__stepper' },
        h('button', { type: 'button', class: 'btn btn--secondary btn--touch', onclick: () => setA4(prefs.a4 - 1) }, '−'),
        a4ValueEl,
        h('button', { type: 'button', class: 'btn btn--secondary btn--touch', onclick: () => setA4(prefs.a4 + 1) }, '+')
      )
    )
  );

  // POPOVER TOGGLE & OUTSIDE CLICK
  function closePopovers() {
    openPopoverName = null;
    menuPopover.hidden = true;
    modePopover.hidden = true;
    filePopover.hidden = true;
    metroPopover.hidden = true;
    menuBtn.setAttribute('aria-expanded', 'false');
    modeBtn.setAttribute('aria-expanded', 'false');
    fileBtn.setAttribute('aria-expanded', 'false');
    metroBtn.setAttribute('aria-expanded', 'false');
  }

  function togglePopover(name) {
    const next = openPopoverName === name ? null : name;
    closePopovers();
    if (next === 'menu') { openPopoverName = 'menu'; menuPopover.hidden = false; menuBtn.setAttribute('aria-expanded', 'true'); }
    else if (next === 'mode') { openPopoverName = 'mode'; modePopover.hidden = false; modeBtn.setAttribute('aria-expanded', 'true'); }
    else if (next === 'file') { openPopoverName = 'file'; rebuildFileMenu(); filePopover.hidden = false; fileBtn.setAttribute('aria-expanded', 'true'); }
    else if (next === 'bpm') { openPopoverName = 'bpm'; metroPopover.hidden = false; metroBtn.setAttribute('aria-expanded', 'true'); }
  }

  menuBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePopover('menu'); });
  modeBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePopover('mode'); });
  fileBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePopover('file'); });
  metroBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePopover('bpm'); });

  const onDocClick = (e) => { if (openPopoverName && !el.contains(e.target)) closePopovers(); };
  const onDocKeyDown = (e) => { if (e.key === 'Escape') closePopovers(); };
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeyDown);

  const el = h('header', { class: 'tbar' },
    h('div', { class: 'tbar__left' },
      h('div', { class: 'tbar__pop-anchor' }, menuBtn, menuPopover),
      micBtn,
      h('div', { class: 'tbar__pop-anchor' }, modeBtn, modePopover),
      h('div', { class: 'tbar__pop-anchor' }, fileBtn, filePopover)
    ),
    transportGroup,
    h('div', { class: 'tbar__right' }, h('div', { class: 'tbar__pop-anchor' }, metroBtn, metroPopover))
  );

  return {
    el,
    renderAudio,
    refreshProgress,
    getMode: () => activeModeId,
    setMode: (id) => setMode(id, true),
    getMetroPrefs: () => ({ ...prefs }),
    startMetronome,
    stopMetronome,
    dispose() {
      if (typeof offAudioDiag === 'function') offAudioDiag();
      stopMetronome();
      if (metroCtx) { metroCtx.close?.(); metroCtx = null; }
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeyDown);
    }
  };
}

export default createTopBar;
