import { h, s } from './dom.js';
import lang from '../../lang/de.js';

// Cello: Saite 1 = A3 ... Saite 4 = C2 (MIDI der leeren Saiten)
const OPEN_MIDI = { 1: 57, 2: 50, 3: 43, 4: 36 };
const STRING_NAMES = { 1: 'A', 2: 'D', 3: 'G', 4: 'C' };

// Senkrecht (span = 1): C links -> A rechts, 1. Lage (~5-6 Halbtöne)
const VERT_STRINGS = [4, 3, 2, 1];
// Waagerecht (span = 2 / 3): Sattel links, A oben -> C unten
const HORIZ_STRINGS = [1, 2, 3, 4];

// Lagen-Anker (1. Finger auf der jeweiligen Saite in Halbtönen über leerer Saite):
// I. Lage = +2 (z. B. D auf C-Saite), II. Lage = +4, III. Lage = +5, IV. Lage = +7
const POSITION_MARKERS = [
  { semi: 2, roman: 'I' },
  { semi: 4, roman: 'II' },
  { semi: 5, roman: 'III' },
  { semi: 7, roman: 'IV' },
  { semi: 9, roman: '4.' },
  { semi: 10, roman: '' },
  { semi: 12, roman: '8va' }
];

/**
 * Physikalisches Saitenlängen-Modell auf [0..1] normiert für [0..maxSemis] Halbtöne.
 */
function semiRatio(semis, maxSemis) {
  if (semis <= 0) return 0;
  const clamped = Math.min(maxSemis + 0.6, Math.max(0, semis));
  const num = 1 - Math.pow(2, -clamped / 12);
  const den = 1 - Math.pow(2, -maxSemis / 12);
  return den > 0 ? num / den : 0;
}

/**
 * Adaptives Cello-Griffbrett (SVG) mit Ist- und Soll-Markierung:
 * - span = 1: Senkrecht (C-G-D-A nebeneinander, 1. Lage)
 * - span = 2: Waagerecht über 2 Lagen (Sattel links, A-D-G-C übereinander, bis ~7 Halbtöne)
 * - span = 3: Waagerecht über 4 Lagen (Sattel links, A-D-G-C übereinander, bis 12 Halbtöne)
 */
export function createFretboardView() {
  let currentSpan = 1;
  let lastNote = null;
  let lastTarget = null;

  const svgWrap = h('div', { class: 'fb__wrap' });
  const info = h('div', { class: 'fb__info' });
  const el = h('section', {
    class: 'fretboard',
    'data-span': '1'
  }, svgWrap, info);

  let activeRefs = null;

  function buildBoard() {
    if (currentSpan === 1) {
      // =====================================================================
      // SPAN 1: SENKRECHTE ANSICHT (1. Lage, kompakt & hoch)
      // =====================================================================
      const maxSemis = 6;
      const X0 = 56;
      const DX = 46;
      const Y_NUT = 26;
      const BOARD_H = 198;
      const xOf = (str) => X0 + VERT_STRINGS.indexOf(str) * DX;
      const yOf = (semis) => Y_NUT + semiRatio(semis, maxSemis) * (BOARD_H - 14);

      const boardRect = s('rect', {
        x: X0 - 20,
        y: Y_NUT,
        width: 3 * DX + 40,
        height: BOARD_H,
        rx: 8,
        class: 'fb__board'
      });

      const posEls = [];
      [2, 4, 5].forEach((semi) => {
        const y = yOf(semi);
        posEls.push(s('line', {
          x1: X0 - 18,
          y1: y,
          x2: xOf(1) + 18,
          y2: y,
          class: 'fb__pos'
        }));
      });

      const nut = s('line', {
        x1: X0 - 20,
        y1: Y_NUT,
        x2: xOf(1) + 20,
        y2: Y_NUT,
        class: 'fb__nut'
      });

      const stringLabels = VERT_STRINGS.map((str) =>
        s('text', {
          x: xOf(str),
          y: 14,
          'text-anchor': 'middle',
          class: 'fb__str-label'
        }, STRING_NAMES[str])
      );

      const strings = VERT_STRINGS.map((str) =>
        s('line', {
          x1: xOf(str),
          y1: Y_NUT,
          x2: xOf(str),
          y2: Y_NUT + BOARD_H,
          class: 'fb__string',
          'data-string': str
        })
      );

      const target = s('circle', { r: 11, class: 'fb__target', visibility: 'hidden' });
      const dot = s('circle', { r: 10, class: 'fb__dot', visibility: 'hidden' });
      const dotText = s('text', { class: 'fb__dottext', 'text-anchor': 'middle', visibility: 'hidden' });

      const svg = s('svg', {
        viewBox: '0 0 250 234',
        preserveAspectRatio: 'xMidYMid meet',
        class: 'fb__svg fb__svg--vert',
        role: 'img',
        'aria-label': lang.fretboardTitle
      }, boardRect, ...posEls, nut, ...stringLabels, ...strings, target, dot, dotText);

      activeRefs = {
        svg,
        strings,
        target,
        dot,
        dotText,
        place(circle, str, semis) {
          const cx = xOf(str);
          const cy = semis <= 0 ? Y_NUT - 7 : yOf(semis);
          circle.setAttribute('cx', cx);
          circle.setAttribute('cy', cy);
          circle.setAttribute('visibility', 'visible');
          return { cx, cy };
        }
      };
    } else {
      // =====================================================================
      // SPAN 2 (2 Lagen, bis 7 Halbtöne) & SPAN 3 (4 Lagen, bis 12 Halbtöne)
      // WAAGERECHTE ANSICHT (Sattel links, Saiten A-D-G-C übereinander)
      // =====================================================================
      const isFourPos = currentSpan === 3;
      const maxSemis = isFourPos ? 12 : 7;
      const VB_W = isFourPos ? 760 : 500;
      const VB_H = 176;
      const X_NUT = 44;
      const BOARD_W = VB_W - X_NUT - 18;
      const Y0 = 42;
      const DY = 34;

      const yOf = (str) => Y0 + HORIZ_STRINGS.indexOf(str) * DY;
      const xOf = (semis) => X_NUT + semiRatio(semis, maxSemis) * (BOARD_W - 18);

      const boardRect = s('rect', {
        x: X_NUT,
        y: Y0 - 16,
        width: BOARD_W,
        height: 3 * DY + 32,
        rx: 8,
        class: 'fb__board'
      });

      const posEls = [];
      for (let semi = 1; semi <= maxSemis; semi++) {
        const marker = POSITION_MARKERS.find((m) => m.semi === semi);
        const isMajor = Boolean(marker && marker.roman);
        const x = xOf(semi);

        posEls.push(s('line', {
          x1: x,
          y1: Y0 - 15,
          x2: x,
          y2: yOf(4) + 15,
          class: isMajor ? 'fb__pos fb__pos--major' : 'fb__pos fb__pos--minor'
        }));

        if (isMajor) {
          posEls.push(s('text', {
            x,
            y: 17,
            'text-anchor': 'middle',
            class: 'fb__pos-label'
          }, marker.roman));
        }
      }

      const nut = s('line', {
        x1: X_NUT,
        y1: Y0 - 16,
        x2: X_NUT,
        y2: yOf(4) + 16,
        class: 'fb__nut'
      });

      const stringLabels = HORIZ_STRINGS.map((str) =>
        s('text', {
          x: 16,
          y: yOf(str) + 4,
          'text-anchor': 'middle',
          class: 'fb__str-label'
        }, STRING_NAMES[str])
      );

      const strings = HORIZ_STRINGS.map((str) =>
        s('line', {
          x1: X_NUT,
          y1: yOf(str),
          x2: X_NUT + BOARD_W,
          y2: yOf(str),
          class: 'fb__string',
          'data-string': str
        })
      );

      const target = s('circle', { r: 11, class: 'fb__target', visibility: 'hidden' });
      const dot = s('circle', { r: 10.5, class: 'fb__dot', visibility: 'hidden' });
      const dotText = s('text', { class: 'fb__dottext', 'text-anchor': 'middle', visibility: 'hidden' });

      const svg = s('svg', {
        viewBox: `0 0 ${VB_W} ${VB_H}`,
        preserveAspectRatio: 'xMidYMid meet',
        class: 'fb__svg fb__svg--horiz',
        role: 'img',
        'aria-label': lang.fretboardTitle
      }, boardRect, ...posEls, nut, ...stringLabels, ...strings, target, dot, dotText);

      activeRefs = {
        svg,
        strings,
        target,
        dot,
        dotText,
        place(circle, str, semis) {
          const cx = semis <= 0 ? X_NUT - 11 : xOf(semis);
          const cy = yOf(str);
          circle.setAttribute('cx', cx);
          circle.setAttribute('cy', cy);
          circle.setAttribute('visibility', 'visible');
          return { cx, cy };
        }
      };
    }

    svgWrap.replaceChildren(activeRefs.svg);
    applyTarget();
    applyNote();
  }

  const midiToSemis = (str, midi) => midi - OPEN_MIDI[str];

  function applyNote() {
    if (!activeRefs) return;
    const n = lastNote;
    if (!n || !OPEN_MIDI[n.stringIndex]) {
      activeRefs.dot.setAttribute('visibility', 'hidden');
      activeRefs.dotText.setAttribute('visibility', 'hidden');
      activeRefs.strings.forEach((l) => l.classList.remove('is-active'));
      info.textContent = '';
      return;
    }

    activeRefs.strings.forEach((l) =>
      l.classList.toggle('is-active', Number(l.getAttribute('data-string')) === n.stringIndex)
    );
    const { cx, cy } = activeRefs.place(activeRefs.dot, n.stringIndex, midiToSemis(n.stringIndex, n.midi));
    activeRefs.dotText.setAttribute('x', cx);
    activeRefs.dotText.setAttribute('y', cy + 4);
    activeRefs.dotText.textContent = n.finger != null ? (lang.fingerLabels?.[n.finger] ?? String(n.finger)) : '';
    activeRefs.dotText.setAttribute('visibility', 'visible');
    activeRefs.dot.classList.toggle('is-open', Boolean(n.isOpenString || n.finger === 0));

    const sName = STRING_NAMES[n.stringIndex];
    const parts = [sName ? `${sName}-${lang.string || 'Saite'}` : `${lang.string} ${n.stringIndex}`];
    if (n.position != null) parts.push(`${lang.position} ${n.position}`);
    if (n.finger != null) parts.push(n.finger === 0 ? lang.openString : `${lang.finger} ${n.finger}`);
    info.textContent = parts.join(' · ');
  }

  function applyTarget() {
    if (!activeRefs) return;
    const t = lastTarget;
    if (!t || !OPEN_MIDI[t.targetString]) {
      activeRefs.target.setAttribute('visibility', 'hidden');
      return;
    }
    activeRefs.place(activeRefs.target, t.targetString, midiToSemis(t.targetString, t.midi));
  }

  function setSpan(span) {
    const next = span === 1 || span === 2 || span === 3 ? span : 1;
    if (next === currentSpan && activeRefs) return;
    currentSpan = next;
    el.dataset.span = String(currentSpan);
    buildBoard();
  }

  buildBoard();

  return {
    el,
    setNote(n) {
      if (!n || !OPEN_MIDI[n.stringIndex]) return;
      lastNote = n;
      applyNote();
    },
    setTarget(t) {
      lastTarget = t || null;
      applyTarget();
    },
    clearNote() {
      lastNote = null;
      applyNote();
    },
    setSpan
  };
}

export default createFretboardView;
