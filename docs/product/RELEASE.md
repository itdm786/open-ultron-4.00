# Release readiness — Ultron

Versioning: `pyproject.toml` derives the version from git tags
(`vX.Y.Z`). First product release target: **v0.1.0** (tag only after
a clean Windows run). Do not bump versions in
code by hand.

## One-press connect in official builds

End users must never see client ID/secret fields. Official builds inject
the product's own OAuth app credentials at packaging time; the app then
shows only **Sign in** (`one_press` in the accounts catalog). Source /
developer builds without injected credentials keep the manual one-time
setup fields as a fallback.

Injection options (see `src/ultron/connectors/bundled_oauth.py`):

- Environment at build/run: `ULTRON_GOOGLE_CLIENT_ID`,
  `ULTRON_GOOGLE_CLIENT_SECRET`, `ULTRON_GITHUB_CLIENT_ID`,
  `ULTRON_DROPBOX_CLIENT_ID`, `ULTRON_DROPBOX_CLIENT_SECRET`,
  `ULTRON_SPOTIFY_CLIENT_ID`, `ULTRON_SPOTIFY_CLIENT_SECRET`
- Or a `bundled_oauth.json` placed next to the executable by the
  packaging script. It is gitignored — **never commit real values**.

Prerequisite: Google verification (see
[GOOGLE_VERIFICATION.md](GOOGLE_VERIFICATION.md)). Bundling unverified
credentials still shows Google's "unverified app" warning to everyone
except test users.

## Distribution: GitHub Releases, no website/domain

Ultron is an app distributed through this repository's
[GitHub Releases](https://github.com/alkingking5034-coder/OpenUltron-/releases).
No website and no custom domain are needed to ship it. Privacy,
terms and a minimal homepage are published from the `docs/` folder
via GitHub Pages at https://alkingking5034-coder.github.io/OpenUltron-/
(enable once: Settings > Pages > Deploy from a branch > branch >
`/docs`; switch the branch to `main` after this branch merges).

`.github/workflows/release.yml` automates packaging (one-time setup:
the Muse GitHub App has no `workflows` permission, so the repo
owner adds this file once via the GitHub web UI — Add file > Create
new file > `.github/workflows/release.yml` — pasting the prepared
workflow content; after that it runs on its own):

- Push a `v*` tag → builds the Windows zip on a Windows runner,
  checksums it (SHA256), uploads it as a workflow artifact, and
  attaches zip + checksum to the GitHub Release for that tag
  (creating the release with Arabic+English notes if needed).
- Manual `workflow_dispatch` → same build, artifact only, for testing
  before tagging.
- Bundled one-press OAuth credentials are read **only** from GitHub
  Actions secrets (`ULTRON_GOOGLE_CLIENT_ID`,
  `ULTRON_GOOGLE_CLIENT_SECRET`, `ULTRON_GITHUB_CLIENT_ID`,
  `ULTRON_DROPBOX_CLIENT_ID`, `ULTRON_DROPBOX_CLIENT_SECRET`,
  `ULTRON_SPOTIFY_CLIENT_ID`, `ULTRON_SPOTIFY_CLIENT_SECRET`) and
  injected into the zip at packaging time. They are never committed.
  Without secrets the build still succeeds with manual setup fields.

## Windows packaging

`scripts/build-windows-release.ps1` (run on Windows):

1. Reads bundled credentials from environment variables (CI secrets),
   writes `bundled_oauth.json` into the staging folder only.
2. Installs Python deps with uv and frontend deps with npm.
3. Builds the frontend.
4. Stages the app + `Start Ultron.cmd` launcher + LICENSE/NOTICE/
   CHANGES-FORK.md into `dist/Ultron/` and zips it.

A signed installer (MSIX/Inno Setup + code-signing certificate) is the
next step after v0.1.0; unsigned zips trigger SmartScreen warnings.
Android packaging follows after the Windows product stabilizes.

## Release checklist

- [x] Saif confirms product name: **Ultron**
- [x] No domain (Saif): app via GitHub Releases; legal trademark check still advised before commercial launch
- [ ] Enable GitHub Pages (Settings > Pages > branch > `/docs`) so privacy/terms/homepage URLs are live
- [ ] Google verification submitted (restricted scopes may need CASA)
- [ ] GitHub/Dropbox/Spotify product apps registered, credentials in CI secrets
- [ ] Clean-machine Windows test: install → one-press Google/GitHub sign-in
- [ ] Tag `v0.1.0` — the release workflow builds and attaches zip + SHA256 checksum with Arabic + English notes automatically
