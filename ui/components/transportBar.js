import { h } from './dom.js';
import lang from '../../lang/de.js';

/**
 * Transport-/Steuerleiste: Referenzton, Instrument, Lektionssteuerung.
 * @param {object} controls
 */
export function createTransportBar(controls = {}) {
  const lesson = controls.lesson;
  const refInput = h('input', { type: 'number', min: 410, max: 470, step: 1, value: 440, class: 'input', id: 'ref-pitch' });
  refInput.addEventListener('change', () => {
    const v = Number(refInput.value);
    if (v >= 410 && v <= 470) controls.setReferencePitch?.(v);
  });

  const ids = controls.listInstruments?.() ?? [];
  const select = h('select', { class: 'input', id: 'instrument-select' },
    ids.map((id) => h('option', { value: id }, lang.instrumentNames[id] ?? id)));
  select.value = controls.getActiveInstrument?.()?.id ?? ids[0] ?? '';
  select.addEventListener('change', () => controls.setActiveInstrument?.(select.value));

  const children = [
    h('label', { class: 'field', for: 'instrument-select' }, h('span', {}, lang.instrument), select),
    h('label', { class: 'field', for: 'ref-pitch' }, h('span', {}, `${lang.referencePitch} (${lang.unitHz})`), refInput)
  ];

  const progress = h('span', { class: 'transport__progress' });
  if (lesson) {
    const btn = (label, fn) => h('button', { type: 'button', class: 'btn btn--secondary', onclick: async () => {
      await fn?.();
      refreshProgress();
    } }, label);
    if (lesson.start) children.push(btn(lang.lessonStart, () => lesson.start()));
    if (lesson.next) children.push(btn(lang.lessonNext, () => lesson.next()));
    if (lesson.stop) children.push(btn(lang.lessonStop, () => lesson.stop()));
    children.push(progress);
  }
  function refreshProgress() {
    try {
      const p = lesson?.getProgress?.();
      if (p == null) { progress.textContent = ''; return; }
      progress.textContent = typeof p === 'object'
        ? `${lang.lessonProgress}: ${p.current ?? p.index ?? 0}/${p.total ?? p.count ?? '?'}`
        : `${lang.lessonProgress}: ${p}`;
    } catch { progress.textContent = ''; }
  }
  refreshProgress();

  return { el: h('section', { class: 'card transport', 'aria-label': lang.transportTitle }, children), refreshProgress };
}
