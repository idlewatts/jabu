# Leve

A small, self-hosted tracker for GLP-1 treatment (built around tirzepatide): shots, weight and how you feel.
It installs as an app on Android/iOS/desktop (PWA) and keeps working offline: entries are saved on the device
and sync when the server is reachable again.

- **Today**: next shot due (or late), current weight, total lost, estimated medication level, quick log buttons
  with the next injection site suggested (rotation, never the same spot twice in a row).
- **Progress**: start / now / lost / pace / weeks to goal, weight chart shaded by dose, a per-dose summary
  (weeks, weight change, average feeling, most common side effect), side-effect counts, medication level over time.
- **History**: everything by day; tap to edit or delete.
- **Settings**: medication, days between shots, units (lb/kg), height (BMI), start and goal weight, CSV export.

The medication level is an **estimate** from the label pharmacokinetics (half-life about 5 days, peak about 24 h,
about 80% bioavailable), modelled with one compartment. It's for intuition, not medical advice.

## Run

    docker compose up -d --build        # http://localhost:8080

or for development:

    uv venv && uv pip install -e '.[dev]'
    python scripts/demo_data.py ./demo-data      # optional: 12 weeks of made-up data
    LEVE_DATA=./demo-data .venv/bin/leve          # http://localhost:8080
    .venv/bin/python -m pytest -q tests

Serve it over HTTPS (any reverse proxy) to install it as an app: open it in Chrome on Android, then
⋮ → *Add to Home screen* / *Install app*.

## Users and login

Leve has no login of its own. Put it behind an auth proxy (Tinyauth, Authelia, oauth2-proxy…) that sets a user
header (`Remote-User` by default, `LEVE_USER_HEADER` to change it); each user gets their own data. With no header
everything belongs to `LEVE_DEFAULT_USER` (`me`), which is fine for one person on a private network.
The manifest is requested with credentials, so installing works behind a cookie-based auth proxy.

## Stack

Python (Starlette + uvicorn), SQLite (one file in `LEVE_DATA`), plain JS with no build step, uPlot for charts,
Inter font. Assets are vendored (`leve/static/vendor/VERSIONS.txt`) and the CSP is strict (`'self'` only).
