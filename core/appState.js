import { EVENTS } from '../shared/contracts.js';

/**
 * Nativer Event-Bus auf Basis von EventTarget.
 * Payload liegt immer in `event.detail`.
 */
class AppState extends EventTarget {
  /**
   * @param {string} type Event-Name aus EVENTS
   * @param {*} detail Payload gemäß shared/contracts.js
   */
  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  /**
   * @param {string} type
   * @param {(detail: *, event: CustomEvent) => void} handler
   * @returns {() => void} Funktion zum Abmelden
   */
  on(type, handler) {
    const wrapped = (e) => handler(e.detail, e);
    this.addEventListener(type, wrapped);
    return () => this.removeEventListener(type, wrapped);
  }
}

export const appState = new AppState();
export { EVENTS };
export default appState;
