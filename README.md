# Write: LaTeX paper editor

Overleaf-style editor for Joben's papers. Live at https://jobenilagan.com/write/

- React + Vite + TypeScript, CodeMirror 6, Yjs live co-editing over Supabase Realtime.
- Backend: Supabase project sdezvgwldlojltmbawil (shared). Tables `papers_*`, storage bucket `papers`, edge functions `papers-compile`, `papers-worker`, `papers-zotero`, `papers-invite` (sources in `supabase/functions`).
- Sign-in: Google (Ateneo accounts; the ITE sign-up trigger rejects others).
- Compiles: the worker on the Mac mini (`mac-sync/write-worker.py`, launchd `com.jilagan.write-worker`) runs latexmk. If it is offline, `papers-compile` falls back to latex.ytotech.com (40 compiles/hour shared).
- Zotero: the same worker exports the chosen collection from the local Zotero app to `refs.bib`.

Deploy: `npm ci && npm run build`, then copy `dist/` to `write/` on the main branch of jilagan/jilagan.github.io.
