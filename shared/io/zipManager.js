/**
 * Serverloser Export/Import von Übungspaketen als ZIP (ohne externe Libs).
 * Writer: STORE. Reader: STORE und DEFLATE (native DecompressionStream 'deflate-raw').
 *
 * Paketformat (pkg):
 * { id, titleKey?, title?, exercises: [{ id, titleKey?, title?, instrumentId?, targets: LessonTarget[] }] }
 * ZIP-Inhalt: manifest.json + exercises/<id>.json (je { ...exercise }).
 */

export const PACKAGE_FORMAT = 'cellocoach-lesson-package';
export const PACKAGE_FORMAT_VERSION = 1;
export const MANIFEST_NAME = 'manifest.json';
const MAX_ENTRY_BYTES = 5 * 1024 * 1024;
const MAX_ENTRIES = 500;

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

/** Fehler mit maschinenlesbarem Code (kein UI-Text). */
export class ZipError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'ZipError';
    this.code = code;
  }
}

/* ---------------- Validierung ---------------- */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isOptInt = (v) => v === undefined || (Number.isInteger(v));

/**
 * Prüft ein LessonTarget gegen contracts.js. Gibt Fehlerliste zurück (leer = ok).
 * @returns {string[]}
 */
export function validateLessonTarget(t, path = 'target') {
  const errs = [];
  if (!t || typeof t !== 'object') return [`${path}: not-an-object`];
  if (typeof t.targetNote !== 'string' || !t.targetNote) errs.push(`${path}.targetNote`);
  if (!Number.isInteger(t.midi) || t.midi < 0 || t.midi > 127) errs.push(`${path}.midi`);
  if (!isNum(t.frequency) || t.frequency <= 0) errs.push(`${path}.frequency`);
  if (!isNum(t.durationMs) || t.durationMs <= 0 || t.durationMs > 600000) errs.push(`${path}.durationMs`);
  if (!isNum(t.toleranceCents) || t.toleranceCents <= 0 || t.toleranceCents > 100) errs.push(`${path}.toleranceCents`);
  if (t.bpm !== undefined && (!isNum(t.bpm) || t.bpm <= 0)) errs.push(`${path}.bpm`);
  for (const k of ['targetString', 'targetPosition', 'targetFinger', 'targetFret']) {
    if (!isOptInt(t[k]) || (t[k] !== undefined && t[k] < 0)) errs.push(`${path}.${k}`);
  }
  if (t.targetFinger !== undefined && t.targetFinger > 4) errs.push(`${path}.targetFinger`);
  return errs;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Validiert ein Übungspaket.
 * @returns {{ok:boolean, errors:string[]}}
 */
export function validateLessonPackage(pkg) {
  const errors = [];
  if (!pkg || typeof pkg !== 'object') return { ok: false, errors: ['package'] };
  if (typeof pkg.id !== 'string' || !SAFE_ID.test(pkg.id)) errors.push('package.id');
  if (typeof pkg.titleKey !== 'string' && typeof pkg.title !== 'string') errors.push('package.title');
  if (!Array.isArray(pkg.exercises) || pkg.exercises.length === 0) {
    errors.push('package.exercises');
  } else {
    const seen = new Set();
    pkg.exercises.forEach((ex, i) => {
      const p = `exercises[${i}]`;
      if (!ex || typeof ex !== 'object') { errors.push(p); return; }
      if (typeof ex.id !== 'string' || !SAFE_ID.test(ex.id) || seen.has(ex.id)) errors.push(`${p}.id`);
      seen.add(ex.id);
      if (typeof ex.titleKey !== 'string' && typeof ex.title !== 'string') errors.push(`${p}.title`);
      if (!Array.isArray(ex.targets) || ex.targets.length === 0) errors.push(`${p}.targets`);
      else ex.targets.forEach((t, j) => errors.push(...validateLessonTarget(t, `${p}.targets[${j}]`)));
    });
  }
  return { ok: errors.length === 0, errors };
}

/* ---------------- CRC32 ---------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/* ---------------- ZIP Writer (STORE) ---------------- */

/**
 * @param {{name:string, data:Uint8Array}[]} files
 * @returns {Uint8Array}
 */
export function writeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((Math.max(now.getFullYear(), 1980) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true); // UTF-8 Namen
    lh.setUint16(8, 0, true);      // STORE
    lh.setUint16(10, dosTime, true);
    lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, f.data.length, true);
    lh.setUint32(22, f.data.length, true);
    lh.setUint16(26, name.length, true);
    lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data);

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true);
    ch.setUint16(14, dosDate, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, f.data.length, true);
    ch.setUint32(24, f.data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);

    offset += 30 + name.length + f.data.length;
  }

  const centralSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let pos = 0;
  for (const p of all) { out.set(p, pos); pos += p.length; }
  return out;
}

/* ---------------- ZIP Reader ---------------- */

async function inflateRaw(data) {
  if (typeof DecompressionStream === 'undefined') throw new ZipError('deflate-unsupported');
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<Map<string, Uint8Array>>}
 */
export async function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipError('not-a-zip');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  if (count > MAX_ENTRIES) throw new ZipError('too-many-entries');

  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) throw new ZipError('corrupt-directory');
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const csize = view.getUint32(p + 20, true);
    const usize = view.getUint32(p + 24, true);
    const nlen = view.getUint16(p + 28, true);
    const elen = view.getUint16(p + 30, true);
    const clen = view.getUint16(p + 32, true);
    const lho = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + elen + clen;

    if (name.endsWith('/')) continue;
    if (flags & 1) throw new ZipError('encrypted-unsupported', name);
    if (usize > MAX_ENTRY_BYTES_CHECK || csize > MAX_ENTRY_BYTES_CHECK) throw new ZipError('entry-too-large', name);
    if (lho + 30 > bytes.length || view.getUint32(lho, true) !== 0x04034b50) throw new ZipError('corrupt-entry', name);
    const dataStart = lho + 30 + view.getUint16(lho + 26, true) + view.getUint16(lho + 28, true);
    if (dataStart + csize > bytes.length) throw new ZipError('corrupt-entry', name);
    const raw = bytes.subarray(dataStart, dataStart + csize);

    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = await inflateRaw(raw);
    else throw new ZipError('method-unsupported', String(method));
    if (data.length !== usize || crc32(data) !== crc) throw new ZipError('crc-mismatch', name);
    files.set(name, data);
  }
  return files;
}
const MAX_ENTRY_BYTES_CHECK = MAX_ENTRY_BYTES;

/* ---------------- Paket Export/Import ---------------- */

function toJson(obj) {
  return enc.encode(JSON.stringify(obj, null, 2));
}

/**
 * Exportiert ein Übungspaket als ZIP-Blob.
 * @param {object} pkg
 * @returns {Blob}
 */
export function exportLessonPackage(pkg) {
  const v = validateLessonPackage(pkg);
  if (!v.ok) throw new ZipError('invalid-package', v.errors.join(','));
  const manifest = {
    format: PACKAGE_FORMAT,
    formatVersion: PACKAGE_FORMAT_VERSION,
    id: pkg.id,
    ...(pkg.titleKey ? { titleKey: pkg.titleKey } : {}),
    ...(pkg.title ? { title: pkg.title } : {}),
    exercises: pkg.exercises.map((e) => ({ id: e.id, file: `exercises/${e.id}.json` }))
  };
  const files = [{ name: MANIFEST_NAME, data: toJson(manifest) }];
  for (const e of pkg.exercises) files.push({ name: `exercises/${e.id}.json`, data: toJson(e) });
  return new Blob([writeZip(files)], { type: 'application/zip' });
}

/**
 * Importiert ein Übungspaket aus einer ZIP-Datei (File/Blob/ArrayBuffer/Uint8Array).
 * @returns {Promise<object>} validiertes Paket
 */
export async function importLessonPackage(file) {
  let bytes;
  if (file instanceof Uint8Array) bytes = file;
  else if (file instanceof ArrayBuffer) bytes = new Uint8Array(file);
  else if (file && typeof file.arrayBuffer === 'function') bytes = new Uint8Array(await file.arrayBuffer());
  else throw new ZipError('invalid-input');

  const files = await readZip(bytes);
  const parseJson = (name) => {
    const d = files.get(name);
    if (!d) throw new ZipError('missing-file', name);
    try { return JSON.parse(dec.decode(d)); } catch { throw new ZipError('invalid-json', name); }
  };

  const manifest = parseJson(MANIFEST_NAME);
  if (manifest?.format !== PACKAGE_FORMAT) throw new ZipError('wrong-format');
  if (manifest.formatVersion !== PACKAGE_FORMAT_VERSION) throw new ZipError('unsupported-version');
  if (!Array.isArray(manifest.exercises)) throw new ZipError('invalid-manifest');

  const exercises = manifest.exercises.map((ref) => {
    if (!ref || typeof ref.id !== 'string' || !SAFE_ID.test(ref.id)) throw new ZipError('invalid-manifest');
    return parseJson(`exercises/${ref.id}.json`);
  });
  const pkg = {
    id: manifest.id,
    ...(manifest.titleKey ? { titleKey: manifest.titleKey } : {}),
    ...(manifest.title ? { title: manifest.title } : {}),
    exercises
  };
  const v = validateLessonPackage(pkg);
  if (!v.ok) throw new ZipError('invalid-package', v.errors.join(','));
  return pkg;
}

/** Löst einen lokalen Blob-Download aus (Browser). */
export function downloadLessonPackage(pkg, fileName = `${pkg.id}.cellocoach.zip`) {
  const blob = exportLessonPackage(pkg);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Öffnet einen File-Input-Dialog und importiert die gewählte ZIP-Datei. */
export function pickAndImportLessonPackage() {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip,application/zip';
    input.addEventListener('change', () => {
      const f = input.files?.[0];
      if (!f) { reject(new ZipError('no-file')); return; }
      importLessonPackage(f).then(resolve, reject);
    });
    input.click();
  });
}
