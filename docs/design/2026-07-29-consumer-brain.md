# Consumer Brain (B2C) — per-user gbrain store

**Date:** 2026-07-29 · **Status:** Phases 0–5 implemented (this repo); packaged-app
verification deferred to a macOS machine — see the checklist at the bottom.

Teachy's B2C product gets a per-consumer "brain": a local knowledge layer for each
end user that (R1) indexes the tools/software/hardware actually on their machine,
(R2) carries a frontier-tools catalog that Teachy executives edit centrally and
Teachy uses to recommend tools as the user completes tasks, (R3) built on gbrain,
(R4) with a decided build shape.

Companion decision records: 0019 (consumer brain = per-user gbrain store),
0020 (fork as 4th repo), 0021 (one tool registry in teachy-releases). Drafts live
in `docs/brain-writebacks/` until moved into teachy-brain.

## Architecture

```
teachy-releases/tools/*.md ──publish-tool.sh──> tools/index.json (sha256 per file)
        │                                            │
        ▼ (raw URL fetch, hash-verified)             │
desktop/main/catalogSync.cjs ──> ~/.teachy/catalog/ ─┴─> generated stackRegistry.json (bundled fallback)
        │ put catalog/<id> (+ recommends_for links)
        ▼
desktop/main/brainService.cjs  ←— single writer, serialized CLI queue
        ▼
desktop/main/brainProvisioner.cjs  (env → bundled extraResources → PATH → ~/.teachy/bin → null)
        │
probe-machine (macHost.cjs) — allow-list filter AT THE HOST; diff → status flips, never deletes
        ▼
renderer: get-tool-catalog / get-machine-inventory / brain-status
        → initializeStackRegistry() mutates STACK_REGISTRY in place (match logic untouched)
        → one installed-awareness line in the locked-tool prompt section
        → nothing user-facing ever awaits the brain
```

## Phase 0 — measured facts (verified against a live gbrain, Linux, bun 1.x)

Spike ran against upstream HEAD on 2026-07-29:

- **Pin: `1057bf4368d945d04e45b728b460618b73284298` (v0.42.67.0).** The pack's
  `gbrain_min_version: 0.42.0` is consistent with upstream; the v0.18.2 pin in
  older workspace memory is stale — ignore it.
- **`GBRAIN_HOME` relocation works and is honored uniformly** (`src/core/config.ts
  configDir()`), with one quirk: it is a **parent** directory — gbrain always
  appends `.gbrain` itself, and validates the override (absolute path, no `..`).
  `GBRAIN_HOME=$TEACHY_HOME/brain` puts the store at `~/.teachy/brain/.gbrain/`.
  The `~/.gbrain` collision with the company brain (decision 0009) is dodged with
  zero fork patches.
- **All four CLI contracts hold** exactly as `GBrainClient.swift` assumed:
  `init --pglite --no-embedding` (config lands `engine: pglite`,
  `embedding_disabled: true`), `put <slug>` with frontmatter+body on stdin,
  `link <from> <to> --link-type <t>` (idempotent on re-issue),
  `backlinks <slug>`. Plus the read side this design needs: `get <slug>`
  (markdown out), `list --type <t>` (TSV), `search <query>` (FTS works with
  embeddings disabled; output is score-prefixed lines, not JSON).
- **Pack v1.1 round-trips.** All three new page types (`tool`, `machine`,
  `catalog-tool`) parse, resolve on `put`, and come back correctly from
  `get`/`list --type`. The mini-YAML hazard (validate passing while silently
  emptying types) did not bite — flow arrays only, no block scalars.
- **Pack `frontmatter_links` do NOT materialize edges at this pin.** The put
  path's `extractFrontmatterLinks` walks the hardcoded `FRONTMATTER_LINK_MAP`;
  the pack-aware `frontmatterLinkTypeFromPack` exists but is not wired in
  (`src/core/link-extraction.ts:1103`). Consequence: **the writer draws every
  edge with an explicit `link` call** — which is what the Swift writer does
  anyway. The pack's `frontmatter_links` section stays as documentation +
  forward-compat, not as a load-bearing mechanism.
- **Exit codes are not a full truth signal.** `link` against a missing page
  exits 1 with a clear message, but `put` with a garbage slug exits 0.
  brainService treats the JSON ack (`"status"`, `"errors"`) as the success
  signal for `put`, not the exit code.
- **Latency: ~1.4s per warm CLI call** (bun run from source + PGLite open);
  cold `init` ~11s one-time. Higher than the 0.3–1s guess. Acceptable only
  because nothing user-facing ever awaits the brain (serialized off-turn queue);
  the brainService module boundary allows swapping in a long-lived
  `gbrain serve` child later without touching callers.
- **Bundle size is bigger than estimated: ~377 MB uncompressed** (bun ~95 MB,
  production node_modules ~205 MB — tree-sitter WASM grammars alone are 50 MB,
  PGLite 24 MB). The DMG compresses this substantially, but the 60–100 MB
  guess was wrong. A deliberate prune pass belongs in the teachy-gbrain fork,
  validated by the bundle script's full-contract smoke (which already caught
  one over-eager prune: `skills/` is imported at module load).
- **Pack installation/selection**: user packs live at
  `<home>/.gbrain/schema-packs/<name>/pack.yaml`; the active pack is the
  `schema_pack` field in `<home>/.gbrain/config.json`. `init` defaults it to
  `gbrain-base-v2`, so provisioning must set `schema_pack: teachy-learner-v1`
  after init. **Note:** `LearnerBrainProvisioner.swift` installs the pack file
  but never sets `schema_pack` — a gap to fix on the Swift side when the mac
  app adopts this (tracked in the needs-your-Mac checklist).

## Data classes (the 0006/0009 tension, resolved)

One brain per consumer — the consumer brain IS the learner brain (pack v1.1) —
but three classes of pages with different sources of truth:

| Class | Pages | Source of truth | Loss story |
|---|---|---|---|
| Catalog | `catalog/*` | teachy-releases `tools/*.md` (git, PR-reviewed) | rebuildable from sync |
| Machine | `tools/*`, `machine/*` | the machine itself (probe) | rebuildable from re-probe |
| Learner | `skills/`, `teachbacks/`, … | **the brain is primary** | pack discipline substitutes for git review |

`rm -rf ~/.teachy/brain` loses only the learner class; catalog and machine
classes rebuild on next sync/probe. That is the honest cost stated in 0019.

## Catalog page shape

One markdown file per tool in `teachy-releases/tools/<id>.md` — the file IS the
brain page. Frontmatter (mini-YAML-safe: flow arrays, no block scalars):
`tool_id, display_name, url, trigger_keywords[], why, category, platforms[],
free_tier, detect_bundle_ids[], detect_clis[], recommends_for[]`. The prose
knowledge brief is the **body** (what FTS indexes and prompts inject). Maps 1:1
onto `StackTool`: `whyWePickThis` ← `why`, `knowledgeBrief` ← body.

`publish-tool.sh` regenerates `tools/index.json` (sha256 per file — transfer
integrity, NOT publisher authentication; real signing is future work in 0021)
and the bundled `desktop/src/data/stackRegistry.json` offline fallback.

## Privacy invariants (decision 0008 pattern)

- The probe filters against the allow-list **at the host**, before anything is
  persisted or returned. A full `/Applications` listing exists only as a local
  variable inside one function call.
- Tombstones are status flips (`status: absent`), never deletions — history
  stays, but only for tools that were ever allow-listed.
- Telemetry: `tool_recommended` carries `toolId` only (added to the
  `ALLOWED_EVENT_FIELDS` allow-list); the sink still drops everything else.

## Degradation ladder (never silent)

| Condition | Behavior | Surfaced by |
|---|---|---|
| No bun/gbrain binary | brain off; catalog still syncs to `~/.teachy/catalog/`; recommendations still work from registry | brain-status: `no-runtime` |
| No network | bundled stackRegistry.json fallback; last-synced catalog kept | brain-status: `offline` |
| Corrupted brain dir | brain re-inits on next launch; catalog re-upserts from sync | brain-status: `reinitialized` |
| Hash mismatch on a catalog file | that file rejected, rest of sync proceeds | sync log + brain-status counts |

## Needs-your-Mac checklist (cannot be verified from this Linux session)

1. **PGLite on macOS 26.x Apple Silicon** — the upstream-reported crash. Run
   `scripts/build-gbrain-bundle.sh`, then `GBRAIN_HOME=$(mktemp -d)/brain
   <bundle>/bun run <bundle>/gbrain/src/cli.ts init --pglite --no-embedding`.
   If it reproduces, the fallback discussion belongs in decision 0019.
2. **Packaged .app on a bun-less machine**: `npm run dist:mac`, install, then
   `gbrain search "voice agent"` against `~/.teachy/brain/.gbrain` returns
   catalog/vapi.
3. **Central edit test**: change `tools/claude-code.md` `why` in
   teachy-releases → `publish-tool.sh` → relaunch → new text in the companion
   system prompt (dev log), zero app release.
4. **Probe flip test**: brew uninstall a listed CLI → re-probe →
   recommendation's first move becomes "install it"; history intact.
5. **Privacy test**: decoy .app in /Applications → `grep -r <name> ~/.teachy`
   → zero hits.
6. **Resilience triad**: no network / no bun / corrupted brain dir — app fully
   functional in all three; brain-status card names the active degradation.
7. **Publish the staged catalog**: push `releases-staging/tools/*` via
   `scripts/publish-tool.sh` (exec sign-off on the reconciled content first).
8. **Write-back**: move `docs/brain-writebacks/*` → `teachy-brain/decisions/`,
   update `engineering/known-issues.md` (Swift provisioner `schema_pack` gap),
   run `pwsh ../teachy-brain/scripts/rebuild-graph.ps1`.
