# Teachy dev environment

One engine, two products, both platforms.

**New here?** Start with [`INTERN.md`](INTERN.md), then this file.

```
teachy-app/                 ← public, open source (this repo)
  packages/core/            ← the engine. Everything not edition-specific.
    main/                   Electron main: windows, tray, capabilities, ACP brain
      acp/                  Borrowed-subscription backend (Claude Pro / ChatGPT / internal agents)
      openApp.cjs           Curated app launcher, one impl for Mac + Windows
      edition.cjs           Reads the running edition's identity
    src/                    React renderer
      edition/              The edition contract, its validator, and a fixture
    vite/                   defineTeachyConfig — the per-edition build
  apps/b2c/                 ← the free edition: courses, branding, policy
    edition/                courses.ts, goals.ts, index.ts
    main.cjs                Declares identity, then requires @teachy/core/main
  windows/                  C# sidecar (Windows platform work)

teachy-b2b/                 ← private, closed source (sibling checkout)
  apps/b2b/                 ← same shape as apps/b2c, different content and policy
```

## Setup

```bash
cd teachy-app && npm install
```

Then, **required on this machine**, because npm blocks install scripts by default
and Electron's binary never downloads without it:

```bash
npm approve-scripts electron
```

Without that, `npm run verify` still passes — typecheck, tests and the Vite build
need no Electron binary — and the app then fails at launch with "Electron failed
to install correctly". It looks healthy right up until you run it.

For the B2B edition, check it out **next to** `teachy-app` and install:

```bash
cd teachy-b2b && npm install
```

It resolves `@teachy/core` through a `file:` link to `../teachy-app/packages/core`,
so core edits are live in both products with no publish step.

## Everyday commands

| What | Command |
|---|---|
| Verify the engine alone | `npm run verify --workspace @teachy/core` |
| Verify the free edition | `npm run verify --workspace @teachy/b2c` |
| Verify B2B (from teachy-b2b) | `npm run verify` |
| Run the free edition | `npm run start --workspace @teachy/b2c` |
| Run B2B (from teachy-b2b) | `npm run start` |
| Dev server | `npm run dev --workspace @teachy/b2c` (B2B is on port 5184, so both can run at once) |

Every edition's `verify` runs **core's entire suite plus its own**, so a shared
change is proven against both products before it ships. That is the point of the
split — the previous two-copy setup let B2B's course data sit on an older schema
than its own consumers until it stopped compiling entirely.

## Adding a feature

**To both products** — put it in `packages/core`. Both editions pick it up on
their next run; nothing to copy.

**To one product only** — add a flag to `EditionFeatures` in
`packages/core/src/edition/contract.ts`, then set it in each edition's
`edition/index.ts`. The contract is a required-field interface on purpose: adding
a flag forces every edition to answer for it, so a feature cannot silently exist
in one and be `undefined` in the other.

Enforce policy flags in the **main process**, not the UI. `allowPersonalAcpRuntimes`
is checked in `main/acp/policy.cjs` because the chosen runtime id is persisted in
localStorage and outlives any UI that hid the option — hiding a button is not
enforcement.

**Content only** — edit `apps/<edition>/edition/`. The shared contract validator
(`validateEdition`) checks every edition's courses against the same rules.

## Capabilities

Mac (`packages/core/main/macHost.cjs`) and Windows (`windows/Teachy.Sidecar`)
expose the same 22-command surface — `capture-screen`, `click-point`,
`click-element`, `inspect-elements`, `open-url`, `press-key`, `scroll`,
`type-text`, `speak` and friends — so the renderer is platform-blind.

`open-app` and `list-apps` are the exception: implemented once in Electron main
(`openApp.cjs`) rather than twice, since launching an app works the same on both.
It opens only ids from a curated registry and refuses paths and commands outright
— `open-url` on both platforms carries the comment "this must never become a way
to launch programs", and a coaching tool that can start arbitrary executables on
request is a remote-execution primitive wearing a teaching hat.

## Smoke test

```bash
cd apps/b2c && TEACHY_MAC_SMOKE=1 TEACHY_APP_ROOT="$PWD" node ../../packages/core/scripts/startElectron.mjs
```

Boots, captures one frame, quits. Exit 0 = working, **2 = Screen Recording
permission needed**, 1 = actually broken.
