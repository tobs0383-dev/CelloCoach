import { h, s } from './dom.js';
import lang from '../../lang/de.js';

// Cello: Saite 1 = A3 (57), Saite 2 = D3 (50), Saite 3 = G2 (43), Saite 4 = C2 (36)
const OPEN_MIDI = { 1: 57, 2: 50, 3: 43, 4: 36 };
const STRING_LABELS = { 1: 'A', 2: 'D', 3: 'G', 4: 'C' };

// Senkrecht (1×): tiefe C-Saite links -> hohe A-Saite rechts
const VERTICAL_STRINGS = [4, 3, 2, 1];
// Waagerecht (2× / 3×): hohe A-Saite oben -> tiefe C-Saite unten
const HORIZONTAL_STRINGS = [1, 2, 3, 4];

// Römische Lagen-Markierungen (Halbton des 1. Fingers in der jeweiligen Standardlage)
const POSITION_MARKERS = [
  { semi: 2, roman: 'I' },
  { semi: 4, roman: 'II' },
  { semi: 5, roman: 'III' },
  { semi: 7, roman: 'IV' },
  { semi: 9, roman: 'V' },
  { semi: 10, roman: 'VI' },
  { semi: 12, roman: 'VII' }
];

// 1× & 2× Ansicht: D (+2), E (+4), F (+5) auf der C-Saite hervorheben
const BASE_HIGHLIGHT_SEMIS = new Set([2, 4, 5]);
// 3× Ansicht: zusätzlich G (+7) und Oktave C (+12) hervorheben
const WIDE_HIGHLIGHT_SEMIS = new Set([2, 4, 5, 7, 12]);

/**
 * Stellt helle App-Schriftfarbe (--text) für Saiten-/Lagenlabels sicher
 * und trennt hervorgehobene Linien klar von abgeschwächten Halbtönen.
 */
function injectFretboardStyles() {
  if (typeof document === 'undefined') return;
  let style = document.getElementById('fb-sublines-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'fb-sublines-style';
    document.head.appendChild(style);
  }
  style.textContent = `
    .fb__strlabel,
    .fb__roman {
      fill: var(--text) !important;
      font-weight: 700;
      opacity: 1 !important;
    }
    .fb__strlabel {
      font-size: 13px;
    }
    .fb__roman {
      font-size: 11.5px;
    }
    .fb__pos--main {
      stroke: var(--text) !important;
      stroke-width: 2.1;
      opacity: 0.58;
      stroke-dasharray: none;
    }
    .fb__pos--sub {
      stroke: var(--muted) !important;
      stroke-width: 1.1;
      opacity: 0.2;
      stroke-dasharray: none;
    }
  `;
}

/**
 * Physikalische Saitenteilung (normiert 0..1 vom Sattel bis maxSemis),
 * damit die Abstände nach oben/rechts realistisch enger werden und immer 100% der Board-Länge nutzen.
 */
function ratioForSemi(semi, maxSemis) {
  if (semi <= 0) return 0;
  const raw = 1 - Math.pow(2, -semi / 12);
  const maxRaw = 1 - Math.pow(2, -maxSemis / 12);
  return maxRaw > 0 ? raw / maxRaw : 0;
}

/**
 * Adaptives Cello-Griffbrett mit `setSpan(1 | 2 | 3)`:
 * - span = 1: Senkrechte Ansicht (1. Lage, bis Halbton 6)
 * - span = 2: Waagerechte Ansicht über 2 Lagen (bis Halbton 8)
 * - span = 3: Waagerechte Ansicht über 4 Lagen (bis Halbton 12)
 */
export function createFretboardView() {
  injectFretboardStyles();

  let currentSpan = 1;
  let currentNote = null;
  let currentTarget = null;

  const svgWrap = h('div', { class: 'fb__wrap' });
  const info = h('div', { class: 'fb__info' });
  const el = h('section', { class: 'fretboard', 'data-span': '1' }, svgWrap, info);

  let stringLines = new Map();
  let targetCircle = null;
  let dotCircle = null;
  let dotText = null;
  let placeFn = null;
  let maxVisibleSemis = 6;

  function midiToSemis(str, midi) {
    return midi - OPEN_MIDI[str];
  }

  function buildGeometry() {
    stringLines = new Map();
    const highlightSet = currentSpan === 3 ? WIDE_HIGHLIGHT_SEMIS : BASE_HIGHLIGHT_SEMIS;

    if (currentSpan === 1) {
      // --- 1× ZELLE: SENKRECHTE ANSICHT (1. Lage) ---
      maxVisibleSemis = 6;
      const W = 250;
      const H = 265;
      const X0 = 52;
      const DX = 48;
      const Y_NUT = 28;
      const BOARD_H = 222;

      const xOf = (str) => X0 + VERTICAL_STRINGS.indexOf(str) * DX;
      const yOf = (semi) => Y_NUT + Math.min(1.04, ratioForSemi(semi, maxVisibleSemis)) * BOARD_H;

      const board = s('rect', {
        x: X0 - 20,
        y: Y_NUT,
        width: 3 * DX + 40,
        height: BOARD_H + 8,
        rx: 8,
        class: 'fb__board'
      });

      const posEls = [];
      for (let semi = 1; semi <= maxVisibleSemis; semi++) {
        const y = yOf(semi);
        const isHighlight = highlightSet.has(semi);
        posEls.push(s('line', {
          x1: X0 - 18,
          y1: y,
          x2: xOf(1) + 18,
          y2: y,
          class: isHighlight ? 'fb__pos fb__pos--main' : 'fb__pos fb__pos--sub'
        }));
      }

      const nut = s('line', {
        x1: X0 - 20,
        y1: Y_NUT,
        x2: xOf(1) + 20,
        y2: Y_NUT,
        class: 'fb__nut'
      });

      const labels = VERTICAL_STRINGS.map((str) =>
        s('text', {
          x: xOf(str),
          y: 16,
          'text-anchor': 'middle',
          class: 'fb__strlabel'
        }, STRING_LABELS[str])
      );

      const strEls = VERTICAL_STRINGS.map((str) => {
        const line = s('line', {
          x1: xOf(str),
          y1: Y_NUT,
          x2: xOf(str),
          y2: Y_NUT + BOARD_H + 8,
          class: 'fb__string',
          'data-string': str
        });
        stringLines.set(str, line);
        return line;
      });

      targetCircle = s('circle', { r: 12, class: 'fb__target', visibility: 'hidden' });
      dotCircle = s('circle', { r: 11, class: 'fb__dot', visibility: 'hidden' });
      dotText = s('text', { class: 'fb__dottext', 'text-anchor': 'middle', visibility: 'hidden' });

      placeFn = (circle, str, semis) => {
        const cx = xOf(str);
        const cy = semis <= 0 ? Y_NUT - 8 : yOf(semis);
        circle.setAttribute('cx', cx);
        circle.setAttribute('cy', cy);
        circle.setAttribute('visibility', 'visible');
        return { cx, cy };
      };

      const svg = s('svg', {
        viewBox: `0 0 ${W} ${H}`,
        class: 'fb__svg fb__svg--vertical',
        role: 'img',
        'aria-label': lang.fretboardTitle
      }, board, ...posEls, nut, ...labels, ...strEls, targetCircle, dotCircle, dotText);

      svgWrap.replaceChildren(svg);
    } else {
      // --- 2× / 3× ZELLEN: WAAGERECHTE ANSICHT (2 Lagen bzw. 4 Lagen) ---
      maxVisibleSemis = currentSpan === 2 ? 8 : 12;
      const W = currentSpan === 2 ? 540 : 820;
      const H = 205;
      const X_NUT = 46;
      const BOARD_W = W - X_NUT - 26;
      const Y0 = 46;
      const DY = 38;
      const BOARD_TOP = Y0 - 16;
      const BOARD_H = 3 * DY + 32;

      const yOf = (str) => Y0 + HORIZONTAL_STRINGS.indexOf(str) * DY;
      const xOf = (semi) => X_NUT + Math.min(1.03, ratioForSemi(semi, maxVisibleSemis)) * BOARD_W;

      const board = s('rect', {
        x: X_NUT,
        y: BOARD_TOP,
        width: BOARD_W + 12,
        height: BOARD_H,
        rx: 8,
        class: 'fb__board'
      });

      const posEls = [];

      // 1) Jeder Halbtonschritt 1..maxVisibleSemis als senkrechte Linie:
      //    Bei span=2: D(2), E(4), F(5) hervorgehoben; bei span=3 zusätzlich G(7) und Oktave(12)
      for (let semi = 1; semi <= maxVisibleSemis; semi++) {
        const x = xOf(semi);
        const isHighlight = highlightSet.has(semi);
        posEls.push(s('line', {
          x1: x,
          y1: BOARD_TOP + 2,
          x2: x,
          y2: BOARD_TOP + BOARD_H - 2,
          class: isHighlight ? 'fb__pos fb__pos--main' : 'fb__pos fb__pos--sub'
        }));
      }

      // 2) Römische Lagen-Ziffern oben in App-Schriftfarbe (--text)
      POSITION_MARKERS.forEach(({ semi, roman }) => {
        if (semi > maxVisibleSemis) return;
        const x = xOf(semi);
        posEls.push(s('text', {
          x,
          y: BOARD_TOP - 8,
          'text-anchor': 'middle',
          class: 'fb__roman'
        }, roman));
      });

      const nut = s('line', {
        x1: X_NUT,
        y1: BOARD_TOP,
        x2: X_NUT,
        y2: BOARD_TOP + BOARD_H,
        class: 'fb__nut'
      });

      const labels = HORIZONTAL_STRINGS.map((str) =>
        s('text', {
          x: 18,
          y: yOf(str) + 4.5,
          'text-anchor': 'middle',
          class: 'fb__strlabel'
        }, STRING_LABELS[str])
      );

      const strEls = HORIZONTAL_STRINGS.map((str) => {
        const line = s('line', {
          x1: X_NUT,
          y1: yOf(str),
          x2: X_NUT + BOARD_W + 12,
          y2: yOf(str),
          class: 'fb__string',
          'data-string': str
        });
        stringLines.set(str, line);
        return line;
      });

      targetCircle = s('circle', { r: 12, class: 'fb__target', visibility: 'hidden' });
      dotCircle = s('circle', { r: 11, class: 'fb__dot', visibility: 'hidden' });
      dotText = s('text', { class: 'fb__dottext', 'text-anchor': 'middle', visibility: 'hidden' });

      placeFn = (circle, str, semis) => {
        const cx = semis <= 0 ? X_NUT - 9 : xOf(semis);
        const cy = yOf(str);
        circle.setAttribute('cx', cx);
        circle.setAttribute('cy', cy);
        circle.setAttribute('visibility', 'visible');
        return { cx, cy };
      };

      const svg = s('svg', {
        viewBox: `0 0 ${W} ${H}`,
        class: 'fb__svg fb__svg--horizontal',
        role: 'img',
        'aria-label': lang.fretboardTitle
      }, board, ...posEls, nut, ...labels, ...strEls, targetCircle, dotCircle, dotText);

      svgWrap.replaceChildren(svg);
    }

    renderTarget();
    renderNote();
  }

  function renderNote() {
    if (!dotCircle || !dotText || !placeFn) return;
    if (!currentNote || !OPEN_MIDI[currentNote.stringIndex]) {
      dotCircle.setAttribute('visibility', 'hidden');
      dotText.setAttribute('visibility', 'hidden');
      stringLines.forEach((l) => l.classList.remove('is-active'));
      info.textContent = '';
      return;
    }

    const n = currentNote;
    stringLines.forEach((l, str) => l.classList.toggle('is-active', str === n.stringIndex));

    const semis = midiToSemis(n.stringIndex, n.midi);
    const { cx, cy } = placeFn(dotCircle, n.stringIndex, semis);

    dotText.setAttribute('x', cx);
    dotText.setAttribute('y', cy + 4);
    dotText.textContent = n.finger != null ? (lang.fingerLabels?.[n.finger] ?? String(n.finger)) : '';
    dotText.setAttribute('visibility', 'visible');
    dotCircle.classList.toggle('is-open', !!n.isOpenString || semis <= 0);

    const sLabel = STRING_LABELS[n.stringIndex]
      ? `${STRING_LABELS[n.stringIndex]}-${lang.string || 'Saite'}`
      : `${lang.string} ${n.stringIndex}`;
    const parts = [sLabel];
    if (n.position != null) parts.push(`${lang.position} ${n.position}`);
    if (n.finger != null) parts.push(n.finger === 0 ? lang.openString : `${lang.finger} ${n.finger}`);
    info.textContent = parts.join(' · ');
  }

  function renderTarget() {
    if (!targetCircle || !placeFn) return;
    if (!currentTarget || !OPEN_MIDI[currentTarget.targetString]) {
      targetCircle.setAttribute('visibility', 'hidden');
      return;
    }
    const semis = midiToSemis(currentTarget.targetString, currentTarget.midi);
    placeFn(targetCircle, currentTarget.targetString, semis);
  }

  function setSpan(span) {
    const next = Math.max(1, Math.min(3, Number(span) || 1));
    if (next === currentSpan && svgWrap.firstChild) return;
    currentSpan = next;
    el.dataset.span = String(next);
    buildGeometry();
  }

  buildGeometry();

  return {
    el,
    setSpan,
    setNote(n) {
      if (!n || !OPEN_MIDI[n.stringIndex]) return;
      currentNote = n;
      renderNote();
    },
    setTarget(t) {
      currentTarget = t || null;
      renderTarget();
    },
    clearNote() {
      currentNote = null;
      renderNote();
    }
  };
}

export default createFretboardView;
