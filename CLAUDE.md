# Jabu — notes for Claude

- Backend: `jabu/app.py` (Starlette routes, SQLite `Store`, CSV export). Entries are `{id, kind, at, data, updated}`
  with client-made ids; PUT is an upsert with last-write-wins on `updated`, DELETE leaves a tombstone.
- Front end: `jabu/static/app.js` (all views, charts, log sheet, offline queue in localStorage), `app.css`, `sw.js`
  (network-first app shell; never caches /api). No build step; vendored libs in static/vendor.
- Look: same tokens as Mangos (dark violet, pink primary); body font Sora, headings Fraunces (SOFT 100); header = icons/wordmark.svg (Fraunces outlines, plus as the j dot, from the Jabu design board "Wordmark · Fraunces + plus"). Keep it compact: one-row stat strips, one-line empty states.
- Tests: `.venv/bin/python -m pytest -q tests`. Layout check: `scripts/demo_data.py` into a scratch dir, run on a port,
  screenshot at 1440 and 420 with Playwright.
- Bump `CACHE` in sw.js when the shell file list changes.
- Versions: `JABU_VERSION` in static/build.js (shown in the More menu) and `version` in pyproject.toml move together
  (0.1 = 0.1.0). On a release, bump both, commit, `git tag vX.Y`, push main and the tag.
