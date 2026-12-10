import lang from '../../lang/de.js';
import { h } from './dom.js';

const SVG_NS = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/');
const MAX_NOTES = 12;
const PAUSE_RESET_MS = 450;
const ONSET_COOLDOWN_MS = 240;

// Diatonische Stufen pro Halbton innerhalb einer Oktave (C=0, D=1, E=2, F=3, G=4, A=5, B=6)
const SEMI_TO_STEP = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const SEMI_IS_SHARP = [false, true, false, true, false, false, true, false, true, false, true, false];
const NOTE_INDEX = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, H: 11 };
const STRING_NAMES_CELLO = { 1: 'A', 2: 'D', 3: 'G', 4: 'C' };

// Referenz-Stufe für die UNTERSTE Notenlinie (Linie 1):
// Bassschlüssel: G2 (Oktave 2 * 7 + 4 = 18)
// Violinschlüssel: E4 (Oktave 4 * 7 + 2 = 30)
const CLEF_BOTTOM_STEP = {
  bass: 18,
  treble: 30
};

function svgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) el.setAttribute(k, String(v));
  }
  if (text != null) el.textContent = text;
  return el;
}

function resolveMidiAndPitch(note) {
  if (Number.isFinite(note.midi)) {
    const midi = Math.round(note.midi);
    const semi = ((midi % 12) + 12) % 12;
    const octave = Math.floor(midi / 12) - 1;
    return {
      midi,
      diatonicStep: octave * 7 + SEMI_TO_STEP[semi],
      isSharp: SEMI_IS_SHARP[semi]
    };
  }
  const cleanName = String(note.noteName || 'C').trim();
  const semi = NOTE_INDEX[cleanName] ?? 0;
  const octave = Number.isFinite(note.octave) ? note.octave : 3;
  const midi = (octave + 1) * 12 + semi;
  return {
    midi,
    diatonicStep: octave * 7 + SEMI_TO_STEP[semi],
    isSharp: cleanName.includes('#') || SEMI_IS_SHARP[semi]
  };
}

function classifyIntonation(cents) {
  const abs = Math.abs(cents || 0);
  if (abs <= 12) return 'ok';
  if (abs <= 28) return 'warn';
  return 'bad';
}

export function createNoteHistory() {
  /** @type {Array<object>} */
  const entries = [];
  let clefMode = 'bass'; // 'bass' | 'treble' | 'auto'
  let lastNoteTime = 0;
  let lastMidi = null;
  let pendingNewOnset = false;
  let lastOnsetAcceptedAt = 0;

  // Header mit Schlüssel-Umschalter & Leeren-Button
  const titleEl = h('h2', { class: 'card__title history__title' }, lang.historyTitle);

  const btnBass = h('button', { type: 'button', class: 'btn btn--ghost btn--xs is-active' }, lang.clefBass || '𝄢 Bass');
  const btnTreble = h('button', { type: 'button', class: 'btn btn--ghost btn--xs' }, lang.clefTreble || '𝄞 Violin');
  const btnAuto = h('button', { type: 'button', class: 'btn btn--ghost btn--xs' }, lang.clefAuto || 'Auto');
  const btnClear = h('button', { type: 'button', class: 'btn btn--ghost btn--xs' }, lang.historyClear || 'Leeren');

  const setClef = (mode) => {
    clefMode = mode;
    btnBass.classList.toggle('is-active', mode === 'bass');
    btnTreble.classList.toggle('is-active', mode === 'treble');
    btnAuto.classList.toggle('is-active', mode === 'auto');
    renderStaff();
  };

  btnBass.addEventListener('click', () => setClef('bass'));
  btnTreble.addEventListener('click', () => setClef('treble'));
  btnAuto.addEventListener('click', () => setClef('auto'));
  btnClear.addEventListener('click', () => {
    entries.length = 0;
    lastMidi = null;
    renderStaff();
  });

  const toolbar = h('div', { class: 'history__toolbar' },
    titleEl,
    h('div', { class: 'history__controls' }, btnBass, btnTreble, btnAuto, btnClear)
  );

  const emptyHint = h('p', { class: 'history__empty' }, lang.historyEmpty);
  const staffWrap = h('div', { class: 'history__staff-wrap' });
  const el = h('section', { class: 'card history' }, toolbar, staffWrap, emptyHint);

  function chooseActiveClef() {
    if (clefMode === 'bass' || clefMode === 'treble') return clefMode;
    if (entries.length === 0) return 'bass';
    const avgMidi = entries.reduce((sum, e) => sum + e.midi, 0) / entries.length;
    // Ab ca. E4 (MIDI 64) automatisch Violinschlüssel, darunter Bassschlüssel
    return avgMidi >= 62 ? 'treble' : 'bass';
  }

  function renderStaff() {
    emptyHint.hidden = entries.length > 0;

    const activeClef = chooseActiveClef();
    const bottomLineStep = CLEF_BOTTOM_STEP[activeClef];

    // Geometrie des Notensystems
    const lineGap = 14;          // Abstand zwischen zwei Notenlinien
    const halfStepPx = lineGap / 2; // 7px pro diatonischer Stufe (Linie -> Zwischenraum)
    const topLineY = 58;         // Y-Position der obersten (5.) Notenlinie
    const bottomLineY = topLineY + 4 * lineGap; // Y-Position der untersten (1.) Linie = 114
    const svgHeight = 195;
    const clefAreaWidth = 74;
    const noteSpacing = 66;
    const svgWidth = Math.max(760, clefAreaWidth + Math.max(entries.length, 10) * noteSpacing + 30);

    const svg = svgEl('svg', {
      class: 'staff__svg',
      viewBox: `0 0 ${svgWidth} ${svgHeight}`,
      role: 'img',
      'aria-label': lang.historyTitle
    });

    // 5 durchgehende Notenlinien zeichnen
    for (let i = 0; i < 5; i++) {
      const y = topLineY + i * lineGap;
      svg.appendChild(svgEl('line', {
        x1: 14,
        y1: y,
        x2: svgWidth - 14,
        y2: y,
        class: 'staff__line'
      }));
    }

    // Taktstrich links & rechts
    svg.appendChild(svgEl('line', {
      x1: 14, y1: topLineY, x2: 14, y2: bottomLineY, class: 'staff__barline'
    }));
    svg.appendChild(svgEl('line', {
      x1: svgWidth - 14, y1: topLineY, x2: svgWidth - 14, y2: bottomLineY, class: 'staff__barline'
    }));

    // Notenschlüssel zeichnen (echte Musik-Glyphen + sauber skaliert)
    if (activeClef === 'bass') {
      // F-Linie ist die 4. Linie von unten (topLineY + lineGap)
      svg.appendChild(svgEl('text', {
        x: 22,
        y: topLineY + 3.15 * lineGap,
        class: 'staff__clef staff__clef--bass'
      }, '𝄢'));
    } else {
      svg.appendChild(svgEl('text', {
        x: 20,
        y: bottomLineY - 0.35 * lineGap,
        class: 'staff__clef staff__clef--treble'
      }, '𝄞'));
    }

    // Gespielte Noten rendern
    entries.forEach((item, idx) => {
      const x = clefAreaWidth + 28 + idx * noteSpacing;
      const offsetSteps = item.diatonicStep - bottomLineStep;
      const y = bottomLineY - offsetSteps * halfStepPx;
      const isLatest = idx === entries.length - 1;

      const group = svgEl('g', {
        class: `staff__note staff__note--${item.state}${isLatest ? ' is-latest' : ''}`
      });

      // Hilfslinien UNTER dem System (offsetSteps <= -2: -2, -4, -6 ...)
      if (offsetSteps <= -2) {
        for (let s = -2; s >= offsetSteps; s -= 2) {
          const ly = bottomLineY - s * halfStepPx;
          group.appendChild(svgEl('line', {
            x1: x - 16, y1: ly, x2: x + 16, y2: ly, class: 'staff__ledger'
          }));
        }
      }

      // Hilfslinien ÜBER dem System (5. Linie ist offsetSteps = 8 -> ab 10, 12 ...)
      if (offsetSteps >= 10) {
        for (let s = 10; s <= offsetSteps; s += 2) {
          const ly = bottomLineY - s * halfStepPx;
          group.appendChild(svgEl('line', {
            x1: x - 16, y1: ly, x2: x + 16, y2: ly, class: 'staff__ledger'
          }));
        }
      }

      // Vorzeichen (#) links neben dem Notenkopf
      if (item.isSharp) {
        group.appendChild(svgEl('text', {
          x: x - 21,
          y: y + 5,
          class: 'staff__accidental'
        }, '♯'));
      }

      // Notenhals (ab Mittellinie offsetSteps >= 4 nach unten, sonst nach oben)
      const stemDown = offsetSteps >= 4;
      const stemX = stemDown ? x - 7.5 : x + 7.5;
      const stemY2 = stemDown ? y + 36 : y - 36;
      group.appendChild(svgEl('line', {
        x1: stemX, y1: y, x2: stemX, y2: stemY2, class: 'staff__stem'
      }));

      // Schräger ovaler Notenkopf
      group.appendChild(svgEl('ellipse', {
        cx: x,
        cy: y,
        rx: 8.5,
        ry: 6.2,
        transform: `rotate(-18 ${x} ${y})`,
        class: 'staff__head'
      }));

      // Fingersatz über/unter der Note (0 = leere Saite, 1-4 Finger)
      if (item.finger != null) {
        const fingerLabel = item.finger === 0 ? '0' : String(item.finger);
        group.appendChild(svgEl('text', {
          x,
          y: topLineY - 26,
          'text-anchor': 'middle',
          class: 'staff__finger'
        }, fingerLabel));
      }

      // Notenname + Saite & Cent-Abweichung unten drunter
      const labelText = `${item.displayName}`;
      group.appendChild(svgEl('text', {
        x,
        y: svgHeight - 26,
        'text-anchor': 'middle',
        class: 'staff__label'
      }, labelText));

      const centsSign = item.cents > 0 ? `+${item.cents}` : `${item.cents}`;
      const metaParts = [];
      if (item.stringLabel) metaParts.push(item.stringLabel);
      metaParts.push(`${centsSign}c`);

      group.appendChild(svgEl('text', {
        x,
        y: svgHeight - 10,
        'text-anchor': 'middle',
        class: 'staff__cents'
      }, metaParts.join(' · ')));

      svg.appendChild(group);
    });

    staffWrap.replaceChildren(svg);
    // Bei vielen Noten automatisch nach rechts zur neuesten Note scrollen
    staffWrap.scrollLeft = staffWrap.scrollWidth;
  }

  function onPitchFrame(frame) {
    if (!frame) return;
    const now = performance.now();
    if (frame.isNewOnset && (now - lastOnsetAcceptedAt) > ONSET_COOLDOWN_MS) {
      pendingNewOnset = true;
      lastOnsetAcceptedAt = now;
    }
  }

  function onNote(note) {
    if (!note || (note.confidence != null && note.confidence < 0.45)) return;

    const now = performance.now();
    const { midi, diatonicStep, isSharp } = resolveMidiAndPitch(note);
    const cents = Math.round(note.centsDeviation ?? note.cents ?? 0);
    const state = classifyIntonation(cents);

    const octave = Number.isFinite(note.octave) ? note.octave : (Math.floor(midi / 12) - 1);
    const rawName = String(note.noteName || '').replace(/[0-9-]/g, '');
    const displayName = `${rawName || 'C'}${octave}`;

    let stringLabel = '';
    if (note.instrumentId === 'cello' && note.stringIndex) {
      const sName = STRING_NAMES_CELLO[note.stringIndex];
      stringLabel = sName ? `${sName}-${lang.string || 'Saite'}` : `S${note.stringIndex}`;
    } else if (note.stringIndex != null) {
      stringLabel = `S${note.stringIndex}`;
    }

    const gapExceeded = (now - lastNoteTime) > PAUSE_RESET_MS;
    const isNewEntry = entries.length === 0 || midi !== lastMidi || gapExceeded || pendingNewOnset;

    const record = {
      midi,
      diatonicStep,
      isSharp,
      cents,
      state,
      displayName,
      finger: note.finger,
      stringLabel
    };

    if (isNewEntry) {
      entries.push(record);
      if (entries.length > MAX_NOTES) entries.shift();
      pendingNewOnset = false;
    } else {
      // Gehaltener Ton: Letzten Notenkopf sanft aktualisieren (verhindert Spam)
      const last = entries[entries.length - 1];
      const smoothedCents = Math.round(last.cents * 0.6 + cents * 0.4);
      last.cents = smoothedCents;
      last.state = classifyIntonation(smoothedCents);
      if (note.finger != null) last.finger = note.finger;
      if (stringLabel) last.stringLabel = stringLabel;
    }

    lastMidi = midi;
    lastNoteTime = now;
    renderStaff();
  }

  renderStaff();

  return { el, onPitchFrame, onNote };
}

export default createNoteHistory;
