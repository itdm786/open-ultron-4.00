# Google OAuth verification checklist — Ultron

Goal: end users press **Sign in with Google** once. No developer console,
no client ID/secret pasting. That requires the product's own Google Cloud
project, a verified OAuth consent screen, and bundled credentials in
official builds (`src/ultron/connectors/bundled_oauth.py`).

> Honest note: code alone cannot finish this. Google reviews the app
> manually; restricted scopes can take weeks and may require a paid
> third-party security assessment. Until verification passes, only test
> users added in the console can sign in, and everyone else sees an
> "unverified app" warning.

## 1. Prerequisites (needs Saif)

- [x] Final product name confirmed by Saif: **Ultron** (legal trademark
      check recommended before commercial launch — Marvel character name)
- [x] No custom domain purchase (Saif's decision): Ultron is an app
      distributed through **GitHub Releases**, not a website. The app
      itself needs no website or domain at all.
- [ ] Enable GitHub Pages once (repository Settings > Pages > Deploy
      from a branch > branch > `/docs`) so the homepage, privacy and
      terms are live at stable URLs:
      - Homepage: https://alkingking5034-coder.github.io/OpenUltron-/
      - Privacy: https://alkingking5034-coder.github.io/OpenUltron-/privacy/
      - Terms: https://alkingking5034-coder.github.io/OpenUltron-/terms/
- [ ] Support contact: GitHub Issues for users; for Google's consent
      screen, the product Google account's own email is the support
      email — no domain email needed.

> Honest limits of the no-domain route: `github.io` is a shared
> domain you do not own, so you cannot verify ownership of it in
> Search Console (a URL-prefix property for the Pages site is the
> most you can verify). Google may still require a verified domain
> you own before approving **restricted** scopes (Gmail/Drive), and
> until verification passes the app shows an "unverified app"
> warning and only test users can sign in. Distribution through
> GitHub Releases works regardless; only Google's approval is
> affected. If Google insists, a domain can be bought later and the
> same pages moved — nothing in the app changes.

## 2. Google Cloud project (product-owned, not a user's)

- [ ] Create project "Ultron" under a product Google account
- [ ] Enable APIs: Gmail, Google Calendar, Google Drive, People, Tasks
- [ ] OAuth consent screen: **External**, app name "Ultron",
      logo, support email, homepage URL, privacy policy URL and terms
      URL = the GitHub Pages URLs above (authorized domain:
      `alkingking5034-coder.github.io`)
- [ ] Create OAuth client: **Desktop app** (installed-app flow with
      loopback redirect, as the code already uses)
- [ ] Inject client ID/secret into release builds only — env
      `ULTRON_GOOGLE_CLIENT_ID` / `ULTRON_GOOGLE_CLIENT_SECRET` or a
      packaging-time `bundled_oauth.json`. **Never commit them.**
      A desktop client secret is not truly secret; verification and
      per-user consent are the real protection.

## 3. Scopes — request the minimum, justify each

Current mapping in the account hub: `read` requests read-only scopes;
`ask`/`write` request the combined connector scopes. For verification,
prefer incremental authorization (ask for a scope only when the feature
is first used) and drop anything unused.

| Scope | Class | Justification to write in the submission |
|---|---|---|
| `openid`, `email`, `profile` | basic | Show which Google account is connected |
| `gmail.readonly` | restricted | Summarize/search the user's mail on their own PC at their request |
| `gmail.modify` | restricted | Only if send/label features ship; writes gated by Ask-first approval |
| `calendar.readonly` / `calendar` | sensitive | Read schedule for briefings; create events only after approval |
| `drive.readonly` | restricted | Find and summarize the user's files locally |
| `contacts.readonly` | sensitive | Resolve names the user mentions |
| `tasks.readonly` / `tasks` | sensitive | Show and, after approval, update the user's tasks |

- [ ] Audit actual scope use in code; remove unused scopes before submitting
- [ ] Write a plain-language justification per scope (what feature, why
      a narrower scope cannot do it, data stays on the user's PC)

## 4. Submission package

- [ ] Demo video (unlisted YouTube): full OAuth flow from the real app,
      showing consent screen, each scope's feature in use, and the
      Ask-first approval before any write/send
- [ ] Branding matches everywhere: consent screen name/logo = homepage =
      app name; no Google logos implying endorsement
- [ ] Privacy policy states: local-first storage, no sale of data,
      limited-use compliance (Google API Services User Data Policy),
      how to disconnect and delete tokens
- [ ] Submit in Google Cloud Console → OAuth consent screen → Publish /
      Prepare for verification; answer reviewer follow-ups promptly

## 5. Restricted-scope security assessment

Gmail/Drive restricted scopes generally require an annual third-party
security assessment (CASA) once the app is public — budget time and
money for this, or ship v1 with sensitive scopes only (calendar,
contacts, tasks) and add Gmail/Drive after assessment. Decide with Saif
before promising dates.

## 6. Same pattern for other services

- GitHub: register a product OAuth App, enable Device Flow, bundle only
  the client ID (`ULTRON_GITHUB_CLIENT_ID`). No secret, no review queue.
- Dropbox: product app + production approval; bundle ID/secret at packaging.
- Spotify: product app; quota extension request for public use.
- WhatsApp/Telegram/Slack/Discord/Notion/Outlook/Obsidian keep their
  QR/token/app-password flows; they are not one-press by design.
