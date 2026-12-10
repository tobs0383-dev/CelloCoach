import { h, s } from './dom.js';
import lang from '../../lang/de.js';

// Cello: Saite 1 = A3 ... Saite 4 = C2 (MIDI der leeren Saiten)
const OPEN_MIDI = { 1: 57, 2: 50, 3: 43, 4: 36 };
const STRING_ORDER = [4, 3, 2, 1]; // links -> rechts
const X0 = 50, DX = 50, Y_NUT = 20, Y_LEN = 260;
const xOf = (str) => X0 + STRING_ORDER.indexOf(str) * DX;
// Saitenlänge-Modell: Abstand vom Sattel bei s Halbtönen
const yOf = (semis) => Y_NUT + Y_LEN * (1 - Math.pow(2, -semis / 12)) * 2.2;

/** Cello-Griffbrett (SVG) mit Ist- und Soll-Markierung. */
export function createFretboardView() {
  const strings = STRING_ORDER.map((n) =>
    s('line', { x1: xOf(n), y1: Y_NUT, x2: xOf(n), y2: 300, class: 'fb__string', 'data-string': n }));
  const nut = s('line', { x1: X0 - 20, y1: Y_NUT, x2: xOf(1) + 20, y2: Y_NUT, class: 'fb__nut' });
  const posLines = [];
  [2, 4, 5, 7, 9].forEach((semi) => {
    const y = yOf(semi);
    if (y < 300) posLines.push(s('line', { x1: X0 - 20, y1: y, x2: xOf(1) + 20, y2: y, class: 'fb__pos' }));
  });
  const target = s('circle', { r: 12, class: 'fb__target', visibility: 'hidden' });
  const dot = s('circle', { r: 11, class: 'fb__dot', visibility: 'hidden' });
  const dotText = s('text', { class: 'fb__dottext', 'text-anchor': 'middle', visibility: 'hidden' });
  const svg = s('svg', { viewBox: '0 0 300 310', class: 'fb__svg', role: 'img', 'aria-label': lang.fretboardTitle },
    s('rect', { x: X0 - 20, y: Y_NUT, width: 3 * DX + 40, height: 285, class: 'fb__board' }),
    ...posLines, nut, ...strings, target, dot, dotText);
  const info = h('div', { class: 'fb__info' });
  const el = h('section', { class: 'card fretboard' },
    h('h2', { class: 'card__title' }, lang.fretboardTitle), svg, info);

  function place(circle, str, semis) {
    circle.setAttribute('cx', xOf(str));
    circle.setAttribute('cy', semis <= 0 ? Y_NUT - 8 : yOf(semis));
    circle.setAttribute('visibility', 'visible');
  }
  const midiToSemis = (str, midi) => midi - OPEN_MIDI[str];

  return {
    el,
    setNote(n) {
      if (!n || !OPEN_MIDI[n.stringIndex]) return;
      strings.forEach((l) => l.classList.toggle('is-active', Number(l.dataset.string) === n.stringIndex));
      place(dot, n.stringIndex, midiToSemis(n.stringIndex, n.midi));
      dotText.setAttribute('x', dot.getAttribute('cx'));
      dotText.setAttribute('y', Number(dot.getAttribute('cy')) + 4);
      dotText.textContent = n.finger != null ? (lang.fingerLabels[n.finger] ?? '') : '';
      dotText.setAttribute('visibility', 'visible');
      dot.classList.toggle('is-open', !!n.isOpenString);
      const parts = [`${lang.string} ${n.stringIndex}`];
      if (n.position != null) parts.push(`${lang.position} ${n.position}`);
      if (n.finger != null) parts.push(n.finger === 0 ? lang.openString : `${lang.finger} ${n.finger}`);
      info.textContent = parts.join(' · ');
    },
    setTarget(t) {
      if (!t) { target.setAttribute('visibility', 'hidden'); return; }
      const str = t.targetString;
      if (!OPEN_MIDI[str]) { target.setAttribute('visibility', 'hidden'); return; }
      place(target, str, midiToSemis(str, t.midi));
    },
    clearNote() {
      dot.setAttribute('visibility', 'hidden');
      dotText.setAttribute('visibility', 'hidden');
      strings.forEach((l) => l.classList.remove('is-active'));
      info.textContent = '';
    }
  };
}
