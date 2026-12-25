# Changelog

All notable changes to ClippyOS are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [SemVer](https://semver.org/).

## [Unreleased]

### Added

- **Resume run** for agent runs that are held (needs a human, waiting on a resource, or failed).
  A resumed run continues at the step that did not finish.

### Changed

- A run succeeds only when every planned step did its work; a failed or skipped step now marks
  the run failed with the list of unfinished steps.
- A run whose process stopped is held for review instead of staying "Stepping", and held runs no
  longer count against the concurrent-run limit.
- Grok Bot work that goes silent for 30 minutes is held until the run is resumed.
- Database write errors now surface instead of falling back to the local store (the fallback
  remains only for tables that do not exist). Apply `supabase/schema.sql` when upgrading.

### Fixed

- Cancelling a run is no longer overwritten by a late step result.
- Concurrent background-fetch ticks no longer work the same run twice.

## [0.1.0] - 2026-08-23

### Added

- Enterprise repository bootstrap: README, LICENSE (MIT), CONTRIBUTING,
  SECURITY policy, Code of Conduct, Support guide, changelog, GitHub issue
  and PR templates, and an agent operating guide (`AGENTS.md`).
- Repository brand banner under `docs/assets/`.

### Security

- Removed embedded preview credential fallbacks from `startup.sh`,
  `src/lib/supabase/secrets.server.ts`, and
  `src/lib/server/higgsfield.server.ts`; credentials now resolve from the
  environment only. Operators must rotate any previously exposed values.

### Changed

- Vercel build output is no longer tracked: `.vercel/` added to `.gitignore`
  and previously committed artifacts removed from the index.

### Prior art (pre-bootstrap history)

- Agency workspace: clients, money, leads, calendar, team, onboarding,
  billing (`0001_auth.sql` … `0012_billing.sql`).
- Autonomy stack: agent loop, orchestration, skills, safety hooks, seats and
  seat audit (`0006_autonomy.sql`, `0009_skills.sql`, `0010_agent.sql`,
  `0011_agent_orchestration.sql`, `0028_automation_seats.sql`,
  `0029_seat_audit.sql`).
- Publishing rails: social jobs, publishers, TikTok post modes, IG
  containers, resumable uploads, asset library, YouTube publishing
  (`0007_social.sql` … `0022_youtube_publish.sql`).
- Integrations: Linear, liaison channels, demo requests, operator secrets,
  remote MCP, MCP OAuth 2.1 (`0023_linear.sql` … `0030_mcp_oauth.sql`).
