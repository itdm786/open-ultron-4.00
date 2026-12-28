# Fork changes

This fork is based on OpenUltron by codeWithNitish01, licensed under Apache 2.0.
The original LICENSE and NOTICE files are kept unchanged. Changes made in this
fork are documented here, as the license requires.

## 2026-12-28 · JARVIS Arabic playback

- Bundled offline Arabic speech with the portable package. Audio is generated in an isolated worker.
- Added playback and output tests, replay, cancellation, voice loading checks, and speech for device replies.
- New profiles start with reading enabled. A saved mute choice remains in effect until explicitly enabled.
- Kept speech data in memory. Account digests read counts only. Voice sources are listed in docs/voice-notice.txt.

## 2026-12-28 · JARVIS Desktop controls

- Added the Arabic device panel, startup checks, local workflows, bounded file search, volume, media, window and power controls.
- Added per-process, expiring single-use action choices and reviewed multi-step operations. Desktop commands never pass model output into a command shell.
- Added Windows audio packages and desktop regression tests. See docs/jarvis-ar.txt for the supported commands and limitations.

## 2026-12-28 · JARVIS Desktop

- Added the JARVIS workspace, launcher and portable Windows x64 build. The internal Python package name and settings path remain compatible.
- Added local commands, an Arabic dashboard, reminders, on-demand account checks, parallel summaries, streaming Ollama chat and an optional Hermes gateway.
- Used Windows DPAPI for newly saved desktop connector tokens and bot credentials, with backwards-compatible reading of legacy settings.
- Improved OAuth callbacks, account lifecycle handling, the WhatsApp bridge and Arabic confirmations.
- Reimplemented double-clap detection and the configurable welcome routine independently after reviewing [hectorg2211/jarvis](https://github.com/hectorg2211/jarvis/tree/4d8083186ec8ba48fe65bc7cacbf68a527933a90). No source, media or credentials from that project are bundled.

## 2026-12-27

- Added `src/ultron/languages/ar.json`: a Sudanese Arabic language pack
  (approval, refusal, remember, forget and remind phrases, plus an Arabic TTS
  voice). Draft pending phrase-by-phrase check by a native Sudanese speaker.
- Added `configs/ultron/prompts/personas/jarvis.md`: a Jarvis-style persona
  (loyal, calm, proactively helpful, Sudanese dialect aware) that treats voice
  as optional and text as the default.
- Product direction for this fork: text-first interface, voice as a per-user
  opt-in, personal assistant first and a product later.
- Added an account hub: `src/ultron/connectors/account_hub.py` (service
  catalog, user choices, permission levels off/read/ask/write, no secrets),
  API routes under `/v1/ultron/accounts`, and an Accounts section in Settings
  with connect/disconnect and a permission selector. Real per-service OAuth
  sign-in is a later pass; connecting records the chosen account and permission.
- Wired real Google sign-in into the account hub: connecting Google runs the
  existing connector OAuth consent flow (browser), records the signed-in
  email and chosen permission only after consent succeeds, and disconnecting
  deletes the stored Google credential files. Permission mapping: "read"
  requests read-only Google scopes (gmail/calendar/drive/contacts/tasks
  .readonly); "ask"/"write" request the combined scopes the existing
  connectors expect (gmail.modify, calendar), with writes gated by the hub
  permission level inside the app. Tokens stay in the connector credential
  store, never in accounts.json. Other services still record the choice
  until their sign-in flows are wired.
- Wired real GitHub sign-in into the account hub via the OAuth device flow
  (`src/ultron/connectors/github_auth.py`, routes
  `/v1/ultron/accounts/github/start|complete|cancel`, Accounts UI shows the
  user code): no client secret is shipped or stored; the user creates an
  OAuth App once, enables Device Flow, and supplies only its Client ID
  (OPENJARVIS_GITHUB_CLIENT_ID or connectors/github_oauth.json), with a
  clear setup message/link in the UI error until then. The token is stored
  in connectors/github.json (the file the existing GitHub notifications
  connector reads), the hub records the GitHub login only after approval,
  denial/expiry/cancel leaves GitHub disconnected, and disconnect deletes
  the stored token. Permission mapping: "read" = read:user + notifications
  (GitHub has no read-only scope for private repos, so read-only cannot see
  them); "ask"/"write" add the "repo" scope, which can write at GitHub's
  level, with writes gated by the hub permission level in-app. Changing
  permission after connecting does not change granted scopes; reconnect to
  change them.
- New account connections now default to "write" (read and write, Saif's
  choice) in the account hub, the API, and the Accounts UI selectors
  (Google, GitHub, and generic services); each account's permission can
  still be lowered to "ask" or "read" at any time.
- Wired real WhatsApp linking into the account hub via the existing Baileys
  QR flow (`src/ultron/connectors/whatsapp_auth.py`, routes
  `/v1/ultron/accounts/whatsapp/start|status|cancel`, Accounts UI shows the
  QR image and polls for the rotated code): connecting starts the Node
  bridge, the user scans the QR with WhatsApp on their phone, and the hub
  records the linked phone number only after the link succeeds; timeout
  (180s), cancel or bridge failure leaves WhatsApp disconnected with a clear
  error, including a Node.js 22+ setup message when Node/npm is missing.
  The bridge now emits a PNG QR data URL and the linked phone number, and
  compiles itself on first use on a fresh clone. Disconnecting logs the
  linked device out and deletes the stored session directory; session
  credentials never enter accounts.json or logs. Permission mapping:
  "read" never sends, "ask" sends only with in-app approval, "write"
  (the default) sends freely — enforced in the Baileys channel when
  WhatsApp is hub-managed. WhatsApp itself grants a linked device full
  send/receive access, so these levels are enforced inside this app, not
  by WhatsApp.
- Wired real Telegram bot linking into the account hub
  (`src/ultron/connectors/telegram_auth.py`, route
  `/v1/ultron/accounts/telegram/connect`, Accounts UI password field with
  BotFather instructions): the user pastes a @BotFather bot token, the
  server validates it with Telegram getMe, and only then stores it in the
  existing credential store (credentials.toml, TELEGRAM_BOT_TOKEN, the key
  the Telegram channel already reads) and records the bot username in the
  hub. An invalid token leaves Telegram disconnected with a clear bilingual
  error; the token never enters accounts.json, the UI again, or logs
  (error paths avoid echoing the token-bearing URL). Disconnecting deletes
  the stored credential; a token the user placed in config.toml or the
  environment themselves is not touched. Permission mapping, enforced
  in-app at the send boundary (Telegram channel send and the reminder
  notifier): "read" never sends, "ask" sends only with approval
  (metadata approved=True), "write" sends freely. Telegram gives a bot
  token full send/receive for that bot, so levels are enforced inside
  this app, not by Telegram; this links a bot, not a personal account —
  the bot only sees chats started with it or groups it joins.
- Changed the default permission for new account connections from "write"
  to "ask" (Saif's choice: read freely, write only after his approval),
  across the account hub, the accounts API request defaults, Google /
  GitHub / WhatsApp / Telegram connect flows, and the Accounts UI
  selectors. Each account can still be raised to "write" or lowered to
  "read" at any time. This supersedes the earlier "write" default note.
- Wired real Slack, Discord and Notion linking into the account hub
  (`src/ultron/connectors/slack_auth.py`, `discord_auth.py`,
  `notion_auth.py`, routes `/v1/ultron/accounts/{slack,discord,notion}/connect`,
  Accounts UI password fields with bilingual setup instructions). No
  shipped OAuth client exists for these in the fork, so each takes a
  pasted token validated with the service before anything is recorded:
  Slack auth.test (bot `xoxb-` tokens stored as SLACK_BOT_TOKEN for the
  Slack channel, user `xoxp-` tokens in connectors/slack.json for the
  sync connector; hub records workspace/user), Discord users/@me (bot
  token stored as DISCORD_BOT_TOKEN; hub records bot username), Notion
  users/me (internal integration secret stored in connectors/notion.json;
  hub records workspace/bot name; pages must be shared with the
  integration in Notion). Invalid tokens leave the service disconnected;
  tokens never enter accounts.json, the UI again, or logs. The generic
  connect route now refuses these services. Disconnecting deletes the
  stored secrets. Permission mapping, enforced in-app: Slack/Discord
  channel send refuses at "read", needs approval at "ask" (the default),
  sends freely at "write"; Notion's connector is read-only sync today,
  so notion_write_allowed() is the gate any future Notion write must
  pass. Service-side scopes/capabilities on the app/integration also
  limit what each token can do.
- Wired real Outlook, Dropbox, Spotify and Obsidian linking into the
  account hub (`src/ultron/connectors/outlook_auth.py`, `dropbox_auth.py`,
  `spotify_auth.py`, `obsidian_auth.py`, routes
  `/v1/ultron/accounts/{outlook,dropbox,spotify,obsidian}/connect`,
  Accounts UI panels with bilingual setup instructions). **Every
  catalog service now has a real linking path**, and the generic
  connect route refuses all of them except Google's consent flow.
  Outlook: email + Microsoft app password validated with a real IMAP
  LOGIN + read-only INBOX select before anything is recorded, stored
  in connectors/outlook.json; some Microsoft 365 work/school accounts
  block app passwords (basic IMAP auth is being retired), and the
  error says so. Dropbox: OAuth via the shared connector flow (new
  provider entry in oauth.py; one-time app setup at
  dropbox.com/developers/apps with redirect URI
  http://127.0.0.1:8789/callback and OPENJARVIS_DROPBOX_CLIENT_ID /
  _SECRET), account validated with users/get_current_account after
  consent, tokens deleted if validation fails; "read" requests only
  read scopes, "ask"/"write" add files write scopes. Spotify: same
  pattern reusing the existing provider (redirect URI
  http://127.0.0.1:8888/callback, OPENJARVIS_SPOTIFY_CLIENT_ID /
  _SECRET), validated with GET /v1/me; "read" is
  user-read-recently-played only, "ask"/"write" add playback/playlist
  modify scopes. Changing permission after connecting does not change
  granted OAuth scopes; disconnect and reconnect. Obsidian: local
  vault path validated (folder exists and has .obsidian or Markdown
  notes) before recording, path stored in connectors/obsidian.json,
  hub shows vault name and note count. Disconnecting deletes the
  stored secrets/config for each service (Obsidian's vault itself is
  never touched). Permission mapping: Outlook/Obsidian/Spotify
  connectors are read-only today, so their *_write_allowed() gates are
  the boundary any future write must pass ("read" never writes, "ask"
  — the default — needs approval, "write" free); Dropbox writes are
  additionally limited by the granted scopes. Secrets never enter
  accounts.json, the UI again, or logs.

- Added `docs/getting-started/windows-ar.md`: an Arabic (Sudanese-friendly)
  Windows test guide for this fork (clone the fork, check out this branch,
  install, choose Arabic (Sudanese), voice optional, connect accounts one
  by one with ask-first as the default permission, what to test, common
  problems, log locations, and how to report errors without sharing
  secrets), linked from the README setup guides line.
- Google/Dropbox/Spotify one-time OAuth setup is now in the Accounts UI:
  when client credentials are missing the catalog reports `setup_needed`
  and the UI shows Arabic+English setup steps with Client ID/Secret fields
  and a Save & sign in button. Secrets go straight to the connector
  credential store via `POST /v1/ultron/accounts/client-credentials`,
  are never echoed back and never logged. Previously sign-in only failed
  with "No client credentials" and no way to enter them in the UI.

- Productization pass (product name **Ultron**, confirmed by Saif;
  no trademark claim, legal check advised before commercial launch;
  internal package names unchanged): README and
  frontend title branded with OpenUltron attribution kept; one-press
  connect architecture — official builds bundle the product's own OAuth
  app credentials via env/packaging-time `bundled_oauth.json`
  (gitignored, never committed, `src/ultron/connectors/bundled_oauth.py`),
  the accounts catalog reports `one_press`, and the UI then shows only a
  Sign in button for Google/GitHub/Dropbox/Spotify with manual setup
  fields kept as a developer fallback; product docs added under
  `docs/product/` (Google verification checklist, Arabic+English privacy
  and terms drafts, release readiness) and a Windows packaging script
  `scripts/build-windows-release.ps1`. Google verification itself is a
  manual Google review and is not completed by this code.

- Branding revert per Saif's decision ("لا اسم الترون زي ما هو"): the
  temporary "Nashmi Assistant / مساعد نشمي" product branding was reverted
  to **Ultron** everywhere user-facing (README, frontend title, Accounts
  text, product docs, Windows guide, packaging script), and bundled-OAuth
  env vars renamed `NASHMI_*` → `ULTRON_*`. All other product work
  (one-press bundled credentials, hidden setup fields, docs, packaging)
  is unchanged. Note: Ultron is also a Marvel trademark, so a legal
  check is recommended before commercial launch; this does not block
  personal use or development.

- Distribution decision (Saif: "خلي كاتطبيق في github مو موقع ما محتاجين
  دومين"): Ultron ships as an app through GitHub Releases, with no
  website and no custom domain. Prepared `.github/workflows/release.yml`
  (a `v*` tag builds the Windows zip on a Windows runner, checksums
  it, uploads a workflow artifact and attaches zip + SHA256 to the
  GitHub Release with Arabic+English notes; manual dispatch builds an
  artifact only; bundled one-press OAuth credentials come only from
  GitHub Actions `ULTRON_*` secrets, never committed). Privacy, terms
  and a minimal homepage now live as publish-ready pages under `docs/`
  (`index.md`, `privacy.md`, `terms.md`, `_config.yml`) for GitHub
  Pages at alkingking5034-coder.github.io/OpenUltron-/ (enable once in
  Settings > Pages, branch + `/docs`). README now points to GitHub
  Releases as the primary download path with an Arabic note, and the
  product docs record honestly that Google may still require a
  verified owned domain for restricted scopes, with the unverified-app
  warning and test-user limits until verification passes — app
  distribution itself needs neither.

  Note: the Muse GitHub App lacks the `workflows` permission, so the
  workflow file itself could not be pushed by the agent (GitHub 403 on
  tree creation); it must be added once by the repo owner through the
  GitHub web UI (Add file > Create new file >
  `.github/workflows/release.yml`, paste the prepared content) or by
  granting the app workflow permission. Everything else in this entry
  is pushed.
