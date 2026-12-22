# Inkterior

Inkterior is a native, offline Windows screenwriting app with a modern editor, direct PDF export, and Final Draft `.fdx` and Fountain import/export. Since 1.5 the shell is **Tauri** (Rust + the system WebView2) instead of Electron, so the portable exe is about 5.7 MB instead of 105 MB with identical behavior and the same `%APPDATA%\Draftlight` data folder (kept from before the rename to Inkterior, so existing documents and recovery state carry over). The recommended build is a **single portable `Inkterior.exe`** with its own application window and native Open/Save As dialogs. No installed browser, installer, account, server, or internet connection is required.

## Use the Windows app

1. Double-click **`Inkterior.exe`**.
2. Start with a scene heading such as `INT. KITCHEN - DAY`.
3. Press **Ctrl+S** to save. If the document has no file yet, Inkterior opens **Save As** so you can choose its `.inkterior` location.
4. Use **PDF**, **Final Draft**, or **Fountain** to export a copy in another format.

The included executable targets **Windows ARM64**. Windows may report an unknown publisher because this personal build is not code-signed.

## Documents, saving, and recovery

- A native **`.inkterior` JSON file is the real document**, using the same project format as earlier Inkterior backups.
- **Ctrl+S** saves in place silently. For a new, imported, or migrated pathless document, it opens **Save As**. **Ctrl+Shift+S** always opens **Save As**.
- The window title and save indicator show the filename and either **Saved** or **Unsaved changes**. Revision-based dirty tracking keeps edits made during a save marked as unsaved.
- **New**, **Open**, and window close ask **Save / Don’t Save / Cancel** when the current document is dirty.
- The sidebar lists up to **eight recent files**, deduplicated. Missing files are marked rather than silently removed.
- **Export a copy** downloads a `.inkterior` copy without changing the working path or dirty state.
- Debounced app-data writes are now **crash recovery**, not the document. If unsaved recovery is newer than the file—or its file is missing—the next launch offers **Restore / Discard**. Restore returns the snapshot as an unsaved document; Discard removes only the snapshot and does not alter the document file.
- Recovery and metadata live in `documents.json` and `recovery.json` under the app-data directory, normally `%APPDATA%\Draftlight` (the folder name predates the Inkterior rename).

### Upgrading from 1.1

On the first 1.2 launch, an existing `draftlight.project.v1` localStorage project is loaded as an **unsaved, pathless document**. Its content is not discarded, and the raw legacy localStorage value is preserved. The first **Ctrl+S** opens **Save As**. A durable recovery snapshot and migration marker are written before migration is considered complete; an older recovery snapshot is preserved as a conflict copy rather than overwritten.

### Atomic writes and backups

Document, recovery, and metadata writes use a unique temporary file in the target directory, exclusive creation, UTF-8 write, `filehandle.sync()`, close, and rename over the target. Writes are serialized to prevent stale operations from winning races.

Inkterior 1.2 deliberately **does not create a rotating `.bak` sibling**. Atomic replacement plus crash recovery provides the intended crash protection without continuously consuming a second copy of every document. Use **Export a copy** when you want an independent portable backup.

## Features

- Native Windows window and application icon
- Clean dark workspace with a paper-style editor
- Scene headings, action, character, parenthetical, dialogue, and transitions
- Smart Enter behavior and Tab/Shift+Tab element cycling
- Alt+1–6 direct element selection
- Character-name and scene-location autocomplete (Enter or Tab accepts)
- Undo/redo covering typing and structural edits
- Find and replace with match navigation
- Clickable scene navigation
- Live word, page, scene, and estimated-runtime counts
- File-backed `.inkterior` documents, Save As, recent files, and dirty-state confirmations
- Crash recovery with Restore/Discard and safe 1.1 localStorage migration
- Atomic document, recovery, and metadata writes
- Revision mode (sidebar or Ctrl+K): production-style colored revisions (Blue, Pink, Yellow, Green, …) — starting a revision locks page numbers, changed lines print in the revision color with right-margin asterisks, overflow spills onto A-pages (12A, 12B) instead of renumbering, and a deleted locked page becomes OMITTED. Revision IDs carry into Final Draft export; the active revision is named on the PDF title page and page headers
- Dual dialogue (Ctrl+D on the second speaker): side-by-side columns in the editor, PDF, Final Draft, and Fountain (`NAME ^`)
- Command palette (Ctrl+K): every action searchable, including character rename and snapshot restore
- Named snapshots stored inside the `.inkterior` file; restoring auto-snapshots the current draft first
- Rename a character everywhere, preserving (V.O.)/(CONT'D) extensions
- Typewriter scrolling, focus mode, zoom (Ctrl+= / Ctrl+- / Ctrl+0), and Dark/Light/Sepia themes
- Title-page fields: based-on credit, contact block, draft date; US Letter or A4 page size per script
- Direct PDF export with a title page, Courier, standard screenplay positions, automatic wrapping/pagination, (MORE)/(CONT'D) markers on split dialogue, and page numbers from script page 2
- Final Draft `.fdx` export with a title page and genuine Final Draft paragraph types, including Dual Dialogue
- Fountain `.fountain` export and import for plain-text interoperability
- Basic `.fdx` import, including dual dialogue and title-page fields
- Plain-text paste and safe text rendering
- HTTP/HTTPS requests blocked by the desktop shell
- Embedded jsPDF; no CDN or remote assets

## Keyboard shortcuts

| Action | Shortcut |
|---|---|
| New paragraph with smart next element | Enter |
| Next/previous element | Tab / Shift+Tab |
| Scene, Action, Character, Parenthetical, Dialogue, Transition | Alt+1 through Alt+6 |
| Accept an autocomplete suggestion | Enter or Tab (while the popup is open) |
| Remove an empty paragraph | Backspace |
| Undo / redo | Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) |
| Find and replace | Ctrl+F / Ctrl+H |
| Save to the current file; Save As if pathless | Ctrl+S |
| Always Save As | Ctrl+Shift+S |
| Shortcut help | F1 |

In the browser fallback, **Ctrl+S** retains its original meaning: download a `.inkterior` backup.

## Import/export compatibility

Final Draft import preserves common paragraph text and types. Advanced formatting, title pages, revision sets, and production metadata may be simplified. FDX export contains the screenplay content plus a title page built from the title/author fields. Fountain export writes a title page block and standard Fountain elements; Fountain import understands title pages, forced scene headings (`.MONTAGE`), forced transitions (`> CUT TO:`), and dual-dialogue carets (flattened to regular dialogue).

Opening an FDX, Fountain, JSON, or text file creates a pathless unsaved document; use **Save As** to give it a native `.inkterior` home. Opening a `.inkterior` file remembers that file as the current document.

## Optional browser fallback

`Inkterior.html` is a self-contained browser fallback. It works offline in Edge or Chrome, but it is no longer the recommended version. It retains its original localStorage autosave, **Backup** download behavior, imports, and exports. Browser storage is separate from desktop app-data and desktop document files; the desktop recovery/migration system is not applied to the browser fallback.

## Project layout

- `src-tauri/` — Rust/Tauri native shell: window, document/recovery/recent-file handling, native dialogs, close confirmation, offline enforcement, and exports
- `src/tauri-bridge.js` — bridge exposing the desktop API to the editor under Tauri
- `desktop/` — retained Electron shell (fallback; `npm run dist:electron`)
- `Inkterior.html` — generated standalone editor used by both versions
- `src/template.html` — HTML shell and document dialogs
- `src/styles.css` — interface and screenplay styling
- `src/core.js` — project model, pagination, statistics, FDX and Fountain generation/parsing
- `src/app.js` — editor, document state, recovery, migration, import, and export behavior
- `src/vendor/` — embedded jsPDF and its license
- `build.py` — recombines the editor source into standalone HTML
- `tests/` — core, atomic-write, browser, and native desktop tests

## Development

```bash
npm install
npm start
```

Rebuild only the HTML editor:

```bash
python build.py
```

The portable Windows ARM64 executable is built by GitHub Actions
(`.github/workflows/build.yml`, windows-11-arm runner): it runs the core
tests, builds the frontend, and compiles the Tauri shell. Trigger it
manually from the Actions tab or by pushing a `v*` tag; the exe is
uploaded as a workflow artifact and attached to releases.

## Tests

```bash
npx playwright install chromium
npm test
```

The test chain covers:

- 31 core formatting, pagination, dialogue, FDX, Fountain, and normalization tests
- 3 atomic-write tests, including simulated failure after temp-file sync and before rename
- Browser autosave/reload, backup round trip, FDX import/export, PDF download, multi-page PDF, and zero external requests
- Desktop file save and restart from disk, recent files, hard-kill recovery Restore/Discard, durable legacy migration and first Save As, dirty-close Cancel/Don’t Save/Save, offline blocking, and PDF/FDX/Fountain/copy exports

Tests use isolated `DRAFTLIGHT_USERDATA` directories and explicit test-only path adapters; they do not use the real user profile. The desktop suite can also be run against a packaged executable by setting `DRAFTLIGHT_TEST_EXE` to its path and running `npm run test:desktop`.

## Third-party notices

Inkterior includes jsPDF (MIT) and Tauri (MIT/Apache-2.0); the retained Electron fallback includes Electron (MIT) and Chromium components. Notices are included in `THIRD PARTY NOTICES.txt`, `src/vendor/jspdf-LICENSE.txt`, and the Windows build's license files.

Inkterior is not affiliated with Final Draft, Inc. or Celtx.
