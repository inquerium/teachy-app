# 0019 — The consumer brain is a per-user gbrain store, and it IS the learner brain

> **MOVE TO `teachy-brain/decisions/0019-consumer-brain-is-a-per-user-gbrain-store.md`.**
> Drafted in teachy-app because this session had no teachy-brain checkout.

**Date:** 2026-07-29 · **Status:** accepted

## Decision

Each B2C consumer gets one local gbrain store at `~/.teachy/brain/.gbrain/`
(`GBRAIN_HOME=$TEACHY_HOME/brain`; gbrain appends `.gbrain` itself — verified
against v0.42.67.0). It is the same store as the learner record: pack
`teachy-learner-v1` extended to v1.1 with `tool`, `machine`, and `catalog-tool`
page types. There is no second brain.

## The 0006 / 0009 tension, resolved by data class

0006 warned that two stores drift; 0009 reserved `~/.gbrain` for the company
brain and demanded git review for brain content. Both hold, because the
consumer brain's pages fall into three classes with different sources of truth:

- **Catalog pages** (`catalog/*`) are a *view* over `teachy-releases/tools/*.md`
  — git-reviewed there, hash-verified on sync, rebuildable by re-sync. The brain
  copy is a cache with edges.
- **Machine pages** (`tools/*`, `machine/*`) are a *view* over the machine —
  rebuildable by re-probe. Nothing to review; the machine is the truth.
- **Learner pages** (`skills/`, `teachbacks/`, …) are **genuinely primary** in
  the brain. There is no git review for a consumer's private record; the
  substitute is pack discipline — `extractable: false` everywhere, every page
  written deliberately by Teachy engines from real signals, never LLM-invented.

## Honest costs

- `rm -rf ~/.teachy/brain` loses the learner class permanently (catalog and
  machine classes rebuild). Backup/export is future work.
- ~1.4s warm CLI latency per operation (measured) — acceptable only because
  nothing user-facing awaits the brain; all writes are off-turn and serialized.
- Installer grows by ~377 MB uncompressed per platform (measured: bun ~95 MB +
  production node_modules ~205 MB, of which tree-sitter WASM grammars are
  50 MB). DMG compression helps; a real prune pass is fork work (0020),
  validated by the bundle script's full-contract smoke.
- PGLite on macOS 26.x Apple Silicon has an upstream-reported crash we could
  not reproduce from the Linux session that implemented this. If it reproduces
  on real hardware, the fallback (postpone brain, keep catalog-only
  recommendations, which work without gbrain) is already the degradation
  ladder's no-runtime rung — the app never depends on the brain being alive.

## Measured facts this rests on (Phase 0 spike, 2026-07-29)

Pin `1057bf43` / v0.42.67.0: `GBRAIN_HOME` honored (parent dir, `.gbrain`
appended); `init --pglite --no-embedding`, stdin `put`, `link --link-type`,
`backlinks`, `search` (FTS, no embeddings), `list --type` all verified live.
Pack v1.1 types round-trip. Pack `frontmatter_links` do NOT materialize edges
at this pin — every edge is drawn by an explicit `link` call. `put` can exit 0
on garbage; the JSON ack is the success signal.
