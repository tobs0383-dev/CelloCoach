import { h } from './dom.js';

const STORAGE_KEY = 'cellocoach:windowGrid.v1';
const TOTAL_SLOTS = 6;
const DRAG_THRESHOLD_PX = 8;

/**
 * 6-Zellen-Tiling-Window-Manager mit Touch-/Pointer-Drag-&-Drop,
 * automatischem Breiten-Wachstum (Auto-Expand), Drop-to-Split,
 * Orientierungs-Umschaltung (3x2 Querformat / 2x3 Hochformat) und Minimier-Dock.
 *
 * @param {{
 *   windows: Array<{
 *     id: string,
 *     title: string,
 *     el: HTMLElement,
 *     headerTools?: HTMLElement | HTMLElement[] | null,
 *     canExpand?: boolean,
 *     onSpanChange?: (span: 1 | 2 | 3) => void,
 *     defaultMinimized?: boolean
 *   }>,
 *   defaultSlots?: Array<string | null>,
 *   labels?: {
 *     minimize?: string,
 *     restore?: string,
 *     emptySlot?: string,
 *     dockLabel?: string
 *   }
 * }} config
 */
export function createWindowGrid(config = {}) {
  const {
    windows = [],
    defaultSlots = ['tuner', 'lesson', 'fretboard', 'history', null, null],
    labels = {}
  } = config;

  const lblMinimize = labels.minimize || 'Fenster minimieren';
  const lblRestore = labels.restore || 'Fenster wiederherstellen';
  const lblEmptySlot = labels.emptySlot || 'Freier Slot';
  const lblDock = labels.dockLabel || 'Minimierte Fenster';

  /** @type {Map<string, object>} */
  const winMap = new Map();

  for (const w of windows) {
    const toolsWrap = h('div', { class: 'win__tools' });
    if (w.headerTools) {
      const toolList = Array.isArray(w.headerTools) ? w.headerTools : [w.headerTools];
      toolList.forEach((t) => { if (t) toolsWrap.append(t); });
    }

    const minBtn = h('button', {
      type: 'button',
      class: 'win__min-btn',
      title: lblMinimize,
      'aria-label': `${w.title}: ${lblMinimize}`
    }, '–');

    const titleText = h('span', { class: 'win__title' }, w.title);
    const titlebar = h('div', {
      class: 'win__bar',
      'data-win-drag': w.id
    },
      h('div', { class: 'win__bar-left' },
        h('span', { class: 'win__grip', 'aria-hidden': 'true' }, '⋮⋮'),
        titleText
      ),
      h('div', { class: 'win__bar-right' },
        toolsWrap,
        minBtn
      )
    );

    const body = h('div', { class: 'win__body' }, w.el);
    const frame = h('article', {
      class: 'win',
      'data-win-id': w.id,
      'data-can-expand': w.canExpand ? 'true' : 'false'
    }, titlebar, body);

    minBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      minimizeWindow(w.id);
    });

    winMap.set(w.id, {
      ...w,
      canExpand: Boolean(w.canExpand),
      frame,
      titlebar,
      titleText,
      currentSpan: 0
    });
  }

  // --- Layout-Status (6 logische Slots + Minimiert-Liste) ---
  let slots = new Array(TOTAL_SLOTS).fill(null);
  /** @type {string[]} */
  let minimized = [];

  function initOrLoadState() {
    let loaded = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) loaded = JSON.parse(raw);
    } catch {
      loaded = null;
    }

    const validIds = new Set(winMap.keys());
    const placed = new Set();

    if (loaded && Array.isArray(loaded.slots) && loaded.slots.length === TOTAL_SLOTS) {
      slots = loaded.slots.map((id) => {
        if (id && validIds.has(id) && !placed.has(id)) {
          placed.add(id);
          return id;
        }
        return null;
      });
      minimized = Array.isArray(loaded.minimized)
        ? loaded.minimized.filter((id) => validIds.has(id) && !placed.has(id))
        : [];
      minimized.forEach((id) => placed.add(id));
    } else {
      slots = new Array(TOTAL_SLOTS).fill(null);
      for (let i = 0; i < TOTAL_SLOTS; i++) {
        const candidateId = defaultSlots[i];
        if (candidateId && validIds.has(candidateId) && !placed.has(candidateId)) {
          const def = winMap.get(candidateId);
          if (!def.defaultMinimized) {
            slots[i] = candidateId;
            placed.add(candidateId);
          }
        }
      }
      minimized = [];
    }

    // Alle noch nicht zugewiesenen Fenster einsortieren
    for (const [id, def] of winMap.entries()) {
      if (placed.has(id)) continue;
      if (def.defaultMinimized) {
        minimized.push(id);
        placed.add(id);
      } else {
        const freeIdx = slots.indexOf(null);
        if (freeIdx !== -1) {
          slots[freeIdx] = id;
        } else {
          minimized.push(id);
        }
        placed.add(id);
      }
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ slots, minimized }));
    } catch {}
  }

  // --- Orientierung: Querformat = 3 Spalten (3x2), Hochformat = 2 Spalten (2x3) ---
  const mqPortrait = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(orientation: portrait)')
    : null;

  function getCols() {
    if (mqPortrait) return mqPortrait.matches ? 2 : 3;
    return (typeof window !== 'undefined' && window.innerHeight > window.innerWidth) ? 2 : 3;
  }

  let cols = getCols();

  const gridEl = h('main', {
    class: 'wgrid',
    'data-cols': String(cols)
  });

  const dockListEl = h('div', { class: 'wdock__list' });
  const dockEl = h('aside', {
    class: 'wdock',
    'aria-label': lblDock
  }, dockListEl);

  /**
   * Berechnet Belegung, Spans (Auto-Expand nach rechts) und freie Drop-Zellen.
   * Nur Fenster mit canExpand=true dehnen sich über rechts angrenzende null-Slots derselben Zeile aus.
   */
  function computeCells(currentCols) {
    const rows = TOTAL_SLOTS / currentCols;
    /** @type {Array<{ type: 'window'|'empty', slotIndex: number, row: number, col: number, span: number, winId?: string }>} */
    const cells = [];
    /** @type {Array<{ type: 'window'|'covered'|'empty', winId: string|null, ownerSlot: number }>} */
    const slotMeta = new Array(TOTAL_SLOTS);

    for (let r = 0; r < rows; r++) {
      let c = 0;
      while (c < currentCols) {
        const idx = r * currentCols + c;
        const winId = slots[idx];

        if (winId && winMap.has(winId)) {
          const win = winMap.get(winId);
          let span = 1;
          if (win.canExpand) {
            while (c + span < currentCols && slots[r * currentCols + c + span] === null) {
              span++;
            }
          }
          cells.push({
            type: 'window',
            slotIndex: idx,
            row: r,
            col: c,
            span,
            winId
          });
          slotMeta[idx] = { type: 'window', winId, ownerSlot: idx };
          for (let k = 1; k < span; k++) {
            slotMeta[idx + k] = { type: 'covered', winId, ownerSlot: idx };
          }
          c += span;
        } else {
          cells.push({
            type: 'empty',
            slotIndex: idx,
            row: r,
            col: c,
            span: 1
          });
          slotMeta[idx] = { type: 'empty', winId: null, ownerSlot: idx };
          c += 1;
        }
      }
    }

    return { cells, slotMeta };
  }

  let latestSlotMeta = [];

  function render() {
    cols = getCols();
    gridEl.dataset.cols = String(cols);
    gridEl.style.setProperty('--wgrid-cols', String(cols));
    gridEl.style.setProperty('--wgrid-rows', String(TOTAL_SLOTS / cols));

    const { cells, slotMeta } = computeCells(cols);
    latestSlotMeta = slotMeta;

    const gridChildren = [];

    for (const cell of cells) {
      if (cell.type === 'window') {
        const win = winMap.get(cell.winId);
        const { frame } = win;
        frame.dataset.slot = String(cell.slotIndex);
        frame.dataset.span = String(cell.span);
        frame.style.gridRow = `${cell.row + 1}`;
        frame.style.gridColumn = `${cell.col + 1} / span ${cell.span}`;

        if (win.currentSpan !== cell.span) {
          win.currentSpan = cell.span;
          try {
            win.onSpanChange?.(/** @type {1|2|3} */ (cell.span));
          } catch {}
        }
        gridChildren.push(frame);
      } else {
        const emptyEl = h('div', {
          class: 'wgrid__empty',
          'data-slot': String(cell.slotIndex),
          'aria-label': `${lblEmptySlot} ${cell.slotIndex + 1}`
        });
        emptyEl.style.gridRow = `${cell.row + 1}`;
        emptyEl.style.gridColumn = `${cell.col + 1} / span 1`;
        gridChildren.push(emptyEl);
      }
    }

    gridEl.replaceChildren(...gridChildren);

    // Minimier-Dock aktualisieren
    const dockChips = minimized.map((id) => {
      const win = winMap.get(id);
      if (!win) return null;
      const chip = h('button', {
        type: 'button',
        class: 'wdock__chip',
        'data-dock-win': id,
        title: `${win.title}: ${lblRestore}`
      },
        h('span', { class: 'wdock__chip-icon', 'aria-hidden': 'true' }, '▢'),
        h('span', { class: 'wdock__chip-label' }, win.title)
      );
      return chip;
    }).filter(Boolean);

    dockListEl.replaceChildren(...dockChips);
    dockEl.hidden = dockChips.length === 0;
  }

  // --- Fenster-Aktionen: Minimieren, Wiederherstellen, Drop / Swap / Split ---

  function minimizeWindow(winId) {
    const idx = slots.indexOf(winId);
    if (idx !== -1) {
      slots[idx] = null;
    }
    if (!minimized.includes(winId)) {
      minimized.push(winId);
    }
    const win = winMap.get(winId);
    if (win) win.currentSpan = 0;
    saveState();
    render();
  }

  /**
   * Stellt ein minimiertes Fenster wieder her:
   * 1. Bevorzugt einen Slot, der weder belegt noch von einem expandierten Fenster überdeckt ist.
   * 2. Falls alle Zellen optisch belegt sind (durch ein 2x/3x-Fenster), wird der am weitesten
   *    rechts liegende null-Slot genutzt -> teilt das breite Fenster automatisch von rechts auf!
   */
  function restoreWindow(winId, explicitSlot = null) {
    if (!winMap.has(winId)) return;

    if (explicitSlot != null && explicitSlot >= 0 && explicitSlot < TOTAL_SLOTS) {
      dropWindowAtSlot(winId, explicitSlot);
      return;
    }

    const { slotMeta } = computeCells(getCols());

    // 1. Echte sichtbare freie Zelle suchen
    let targetSlot = slotMeta.findIndex((m) => m.type === 'empty');

    // 2. Sonst von rechts her eine überdeckte Zelle eines 2x/3x-Fensters splitten
    if (targetSlot === -1) {
      for (let i = TOTAL_SLOTS - 1; i >= 0; i--) {
        if (slots[i] === null) {
          targetSlot = i;
          break;
        }
      }
    }

    if (targetSlot === -1) {
      // Alle 6 Slots mit 6 Fenstern belegt -> tausche mit letztem Slot
      const displaced = slots[TOTAL_SLOTS - 1];
      minimized = minimized.filter((id) => id !== winId);
      if (displaced && displaced !== winId) minimized.push(displaced);
      slots[TOTAL_SLOTS - 1] = winId;
    } else {
      minimized = minimized.filter((id) => id !== winId);
      slots[targetSlot] = winId;
    }

    saveState();
    render();
  }

  /**
   * Legt ein gezogenes Fenster (aus dem Grid oder aus dem Dock) auf targetSlot (0..5) ab:
   * - Ist targetSlot leer (oder von einem 2x/3x-Fenster mitbelegt -> slots[targetSlot] === null):
   *   Fenster wandert genau in targetSlot; ein breites Nachbarfenster links schrumpft automatisch!
   * - Liegt das gezogene breite Fenster selbst auf ownerSlot und wird auf eine seiner eigenen
   *   rechts mitbelegten Zellen gezogen, rückt es nach rechts auf targetSlot.
   * - Ist targetSlot mit einem anderen 1x/Anker-Fenster belegt: Swap (oder Verdrängung ins Dock, falls Quelle Dock war).
   */
  function dropWindowAtSlot(winId, targetSlot) {
    if (!winMap.has(winId) || targetSlot < 0 || targetSlot >= TOTAL_SLOTS) return;

    const fromSlot = slots.indexOf(winId);
    if (fromSlot === targetSlot) return;

    const occupant = slots[targetSlot];

    if (fromSlot !== -1) {
      // Quelle war im Grid
      if (occupant === null) {
        // Freier Slot oder mitbelegte Zelle eines breiten Fensters (Drop-to-Split!)
        slots[fromSlot] = null;
        slots[targetSlot] = winId;
      } else {
        // Belegter Anker-Slot -> Plätze tauschen (Swap)
        slots[fromSlot] = occupant;
        slots[targetSlot] = winId;
      }
    } else {
      // Quelle war im Minimier-Dock
      minimized = minimized.filter((id) => id !== winId);
      if (occupant === null) {
        slots[targetSlot] = winId;
      } else {
        // Zielslot war direkt belegt: falls irgendwo ein null-Slot frei ist, occupant dorthin oder ins Dock
        const freeIdx = slots.indexOf(null);
        if (freeIdx !== -1) {
          slots[freeIdx] = occupant;
        } else {
          minimized.push(occupant);
          const occWin = winMap.get(occupant);
          if (occWin) occWin.currentSpan = 0;
        }
        slots[targetSlot] = winId;
      }
    }

    saveState();
    render();
  }

  // --- Geometrische Zielzellen-Berechnung (unterstützt auch Drop mitten in ein 2x/3x-Fenster!) ---

  function resolveTargetSlotAtPoint(clientX, clientY) {
    const rect = gridEl.getBoundingClientRect();
    if (
      clientX < rect.left - 12 ||
      clientX > rect.right + 12 ||
      clientY < rect.top - 12 ||
      clientY > rect.bottom + 12
    ) {
      return null;
    }

    const currentCols = getCols();
    const currentRows = TOTAL_SLOTS / currentCols;
    const relX = Math.max(0, Math.min(rect.width - 1, clientX - rect.left));
    const relY = Math.max(0, Math.min(rect.height - 1, clientY - rect.top));

    const col = Math.min(currentCols - 1, Math.floor((relX / Math.max(1, rect.width)) * currentCols));
    const row = Math.min(currentRows - 1, Math.floor((relY / Math.max(1, rect.height)) * currentRows));
    return row * currentCols + col;
  }

  // --- Touch- & Maus-Pointer-Drag-&-Drop (inkl. visuellem Drop-Indikator) ---

  const dropIndicator = h('div', { class: 'wgrid__drop-indicator', hidden: true });
  let dragState = null;

  function updateDropIndicator(slotIdx) {
    if (slotIdx == null) {
      dropIndicator.hidden = true;
      return;
    }
    const currentCols = getCols();
    const currentRows = TOTAL_SLOTS / currentCols;
    const rect = gridEl.getBoundingClientRect();
    const col = slotIdx % currentCols;
    const row = Math.floor(slotIdx / currentCols);
    const cellW = rect.width / currentCols;
    const cellH = rect.height / currentRows;

    dropIndicator.hidden = false;
    dropIndicator.style.left = `${Math.round(rect.left + col * cellW + 3)}px`;
    dropIndicator.style.top = `${Math.round(rect.top + row * cellH + 3)}px`;
    dropIndicator.style.width = `${Math.max(20, Math.round(cellW - 6))}px`;
    dropIndicator.style.height = `${Math.max(20, Math.round(cellH - 6))}px`;
  }

  function cleanupDrag() {
    if (!dragState) return;
    if (dragState.ghost && dragState.ghost.parentNode) {
      dragState.ghost.parentNode.removeChild(dragState.ghost);
    }
    if (dropIndicator.parentNode) {
      dropIndicator.parentNode.removeChild(dropIndicator);
    }
    dropIndicator.hidden = true;
    if (dragState.sourceEl) {
      dragState.sourceEl.classList.remove('is-dragging');
    }
    document.body.classList.remove('is-window-dragging');
    dragState = null;
  }

  function onPointerDown(e) {
    if (e.button != null && e.button !== 0) return;

    // Interaktive Buttons/Controls innerhalb der Titelleiste (z. B. Minimieren, Bass/Violin) nicht als Drag starten
    const interactive = e.target.closest('button, input, select, a, [data-no-drag]');
    const dockChip = e.target.closest('[data-dock-win]');
    const titleBar = e.target.closest('[data-win-drag]');

    let winId = null;
    let sourceType = null;
    let sourceEl = null;

    if (dockChip) {
      winId = dockChip.getAttribute('data-dock-win');
      sourceType = 'dock';
      sourceEl = dockChip;
    } else if (titleBar && !interactive) {
      winId = titleBar.getAttribute('data-win-drag');
      sourceType = 'grid';
      sourceEl = winMap.get(winId)?.frame ?? titleBar;
    }

    if (!winId || !winMap.has(winId)) return;

    dragState = {
      pointerId: e.pointerId,
      winId,
      sourceType,
      sourceEl,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      ghost: null,
      hoverSlot: null
    };

    if (sourceType === 'grid') {
      // Verhindert Textselektion / Scroll-Bounce auf der Fenster-Titelleiste unter iOS
      e.preventDefault();
    }
  }

  function onPointerMove(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;

    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;

    if (!dragState.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      dragState.active = true;
      dragState.sourceEl?.classList.add('is-dragging');
      document.body.classList.add('is-window-dragging');

      const win = winMap.get(dragState.winId);
      const ghost = h('div', { class: 'wgrid__ghost' }, win?.title ?? dragState.winId);
      document.body.appendChild(dropIndicator);
      document.body.appendChild(ghost);
      dragState.ghost = ghost;
    }

    e.preventDefault();

    if (dragState.ghost) {
      dragState.ghost.style.transform = `translate3d(${Math.round(e.clientX + 12)}px, ${Math.round(e.clientY + 12)}px, 0)`;
    }

    const slot = resolveTargetSlotAtPoint(e.clientX, e.clientY);
    dragState.hoverSlot = slot;
    updateDropIndicator(slot);
  }

  function onPointerUp(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;

    const state = dragState;
    cleanupDrag();

    if (state.active) {
      if (state.hoverSlot != null) {
        dropWindowAtSlot(state.winId, state.hoverSlot);
      }
    } else if (state.sourceType === 'dock') {
      // Einfacher Tipp/Klick auf einen minimierten Chip im Dock -> Wiederherstellen!
      restoreWindow(state.winId);
    }
  }

  function onPointerCancel(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    cleanupDrag();
  }

  gridEl.addEventListener('pointerdown', onPointerDown);
  dockEl.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);

  // Orientierungs- & Resize-Überwachung
  const onOrientationOrResize = () => {
    const nextCols = getCols();
    if (nextCols !== cols) {
      render();
    }
  };
  if (mqPortrait?.addEventListener) {
    mqPortrait.addEventListener('change', onOrientationOrResize);
  }
  window.addEventListener('resize', onOrientationOrResize);

  initOrLoadState();
  render();

  return {
    gridEl,
    dockEl,
    minimizeWindow,
    restoreWindow,
    resetLayout() {
      try { localStorage.removeItem(STORAGE_KEY); } catch {}
      for (const win of winMap.values()) win.currentSpan = 0;
      initOrLoadState();
      render();
    },
    getState() {
      return {
        cols,
        slots: slots.slice(),
        minimized: minimized.slice(),
        slotMeta: latestSlotMeta.slice()
      };
    },
    dispose() {
      cleanupDrag();
      gridEl.removeEventListener('pointerdown', onPointerDown);
      dockEl.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      if (mqPortrait?.removeEventListener) {
        mqPortrait.removeEventListener('change', onOrientationOrResize);
      }
      window.removeEventListener('resize', onOrientationOrResize);
    }
  };
}

export default createWindowGrid;
