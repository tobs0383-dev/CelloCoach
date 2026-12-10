# PROJEKT-GESETZE: CelloCoach (Version 2.0)

## 1. Tech-Stack & Zero-Build-Zwang
- Reines Vanilla JavaScript (ES2022+) mit nativen ES-Modulen.
- KEIN Build-Step (kein Webpack, Vite, Babel, TypeScript-Compiler).
- PFLICHT BEI IMPORTEN: Immer die vollständige relative Dateiendung `.js` angeben (z. B. `import { x } from '../shared/contracts.js';`).
- UI-Texte: Keine hartcodierten deutschen Texte in JS/HTML. Alles läuft über `lang/de.js` (`export default { ... }`).

## 2. Strikte Modul-Isolierung
- Jeder Agent bearbeitet AUSSCHLIESSLICH die Dateien, die in seiner Rollen-Definition stehen.
- Dateien anderer Experten dürfen nicht verändert werden.
- Die Kommunikation zwischen Modulen erfolgt NUR über die in `shared/contracts.js` definierten Datenstrukturen und den Event-Bus in `core/appState.js`.
