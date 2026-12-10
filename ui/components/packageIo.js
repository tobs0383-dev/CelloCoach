import { h } from './dom.js';
import lang from '../../lang/de.js';
import { downloadLessonPackage, pickAndImportLessonPackage } from '../../shared/io/zipManager.js';

/**
 * ZIP-Export/-Import-Leiste + Übungstitel. Anbindung per DI über controls.lesson.
 * @param {object} controls
 */
export function createPackageIo(controls = {}) {
  const lesson = controls.lesson;
  const status = h('p', { class: 'pkg__status', role: 'status', 'aria-live': 'polite', 'data-state': 'idle' });
  const title = h('div', { class: 'lesson__exercise' });

  const say = (state, text) => { status.dataset.state = state; status.textContent = text; };
  const errorText = (e) => {
    const code = e?.code;
    return (code && lang.zipErrors?.[code]) || lang.zipErrors?.unknown || lang.zipErrorUnknown;
  };

  function refreshTitle() {
    try {
      const p = lesson?.getProgress?.();
      const key = p?.exerciseTitleKey;
      const text = (key && lang[key]) || p?.exerciseTitle || '';
      title.textContent = text ? `${lang.exerciseCurrent}: ${text}` : '';
    } catch { title.textContent = ''; }
  }

  const exportBtn = h('button', { type: 'button', class: 'btn btn--secondary', onclick: () => {
    try {
      const pkg = lesson?.getPackage?.();
      if (!pkg) { say('error', lang.zipNoPackage); return; }
      downloadLessonPackage(pkg);
      say('ok', lang.zipExportOk);
    } catch (e) { say('error', `${lang.zipExportFailed}: ${errorText(e)}`); }
  } }, lang.zipExport);

  const importBtn = h('button', { type: 'button', class: 'btn btn--secondary', onclick: async () => {
    try {
      const pkg = await pickAndImportLessonPackage();
      await lesson?.loadPackage?.(pkg);
      say('ok', lang.zipImportOk);
      refreshTitle();
    } catch (e) {
      if (e?.code === 'no-file') return; // Abbruch ist kein Fehler
      say('error', `${lang.zipImportFailed}: ${errorText(e)}`);
    }
  } }, lang.zipImport);

  if (!lesson?.getPackage) exportBtn.disabled = true;
  if (!lesson?.loadPackage) importBtn.disabled = true;

  refreshTitle();
  const el = h('section', { class: 'card pkg', 'aria-label': lang.zipTitle },
    h('h2', { class: 'card__title' }, lang.zipTitle),
    title,
    h('div', { class: 'pkg__actions' }, exportBtn, importBtn),
    status);
  return { el, titleEl: title, refreshTitle };
}
