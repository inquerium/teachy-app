# Teachy — Agent Instructions

<!-- Source of truth for AI coding agents. CLAUDE.md is a symlink to this file. -->

## Overview

**Teachy** is a cross-platform teaching companion (Electron + React). Menu bar /
tray UI. Courses-first: goal-based sessions with durable outcomes. The engine
coaches, points, and verifies — it does **not** do the learner’s work for them.

| Repo | Role | License |
|------|------|---------|
| `teachy-app` (this) | `packages/core` + `apps/b2c` | MIT, public |
| `teachy-b2b` | `apps/b2b` only | Proprietary, private |
| `teachy-web` | Academy / marketing site | MIT |
| `teachy-brain` | Decisions / known issues | — |

Read **`DEVELOPMENT.md`** before exploring. Do not assume Swift/Xcode — that
stack was deleted.

## Architecture

- **Shell:** Electron 33. Main process in `packages/core/main/` (CJS).
- **UI:** React 18 + Vite 6 + TypeScript in `packages/core/src/`.
- **Editions:** Vite alias `@teachy/edition` → `apps/b2c` or `apps/b2b`.
  Contract in `packages/core/src/edition/contract.ts` (no optional feature
  flags — every edition must answer every field).
- **Mac capabilities:** `packages/core/main/macHost.cjs`
- **Windows capabilities:** C# sidecar under `windows/` (same 22-command surface)
- **App launch:** `openApp.cjs` — curated registry only; never paths/commands
- **ACP / keys:** `main/acp/`; enforce policy in main (`allowPersonalAcpRuntimes`),
  not by hiding UI
- **Proxy:** `worker/` (local `:8787` or Cloudflare Worker)

## Commands

```bash
npm install && npm approve-scripts electron
npm run verify                          # core + b2c
npm run start --workspace @teachy/b2c
npm run verify --workspace @teachy/core # engine only
```

B2B (sibling checkout): `cd ../teachy-b2b && npm install && npm run verify`.

## Product rules

- Teachy **shows** the next move — coach, point, explain, verify. Do not add
  “Do it for me” / autonomous hands for learner tasks.
- Put shared behavior in `packages/core`. Edition-only content goes in
  `apps/<edition>/edition/`.
- After architectural calls or surprises: write back to `teachy-brain`
  (`WRITE-BACK.md`). Ved does not maintain the brain.

## Do NOT

- Reintroduce Swift / Xcode / `leanring-buddy`
- Copy features between B2C and B2B by forking trees — use the edition contract
- Put B2B proprietary content into this public repo
- Declare victory without running `npm run verify`
- Run brain `pwsh` scripts as if they were optional documentation — write-back
  is part of finishing work when a decision was made
