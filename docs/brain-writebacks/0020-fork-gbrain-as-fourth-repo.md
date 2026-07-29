# 0020 — Fork gbrain as a fourth repo (`teachy-gbrain`), pinned, near-zero diff

> **MOVE TO `teachy-brain/decisions/0020-fork-gbrain-as-fourth-repo.md`.**
> Drafted in teachy-app because this session had no teachy-brain checkout.

**Date:** 2026-07-29 · **Status:** accepted · **Amends:** 0005

## Decision

gbrain is forked into `teachy-gbrain` (same org as teachy-releases), pinned at
commit `1057bf4368d945d04e45b728b460618b73284298` (v0.42.67.0). It is never
vendored into teachy-app and never inserted into teachy-brain — 0005's "no
third-party trees in our repos" survives; this amends it only by allowing a
fork to exist as its own repo.

Teachy-specific logic lives in gbrain's extension seams — the schema pack
(`teachy-learner-v1`, installed under the brain home), the lens pack (future),
and modules inside teachy-app (`brainService.cjs`, `catalogSync.cjs`) — so the
fork diff stays near zero against a ~13-commit/day upstream.

## Re-pin protocol

Deliberate, never automatic: pick a new upstream tag, rebase the (few) teachy
commits onto it, re-run the Phase 0 contract checks
(`docs/design/2026-07-29-consumer-brain.md` lists them), update the pin in
`teachy-app/scripts/build-gbrain-bundle.sh`, ship.

## Known fork patches

- None required at the current pin. (`GBRAIN_HOME` relocation, assumed to need
  a patch, works upstream.)
- Planned #1: a local ONNX embedder — upstream ships only cloud embedders, and
  OpenRouter is chat-only so user keys cannot embed. Until it lands, brains run
  `--no-embedding` (FTS + graph suffice for a catalog of dozens).
- Planned #2: a dependency prune pass — the shipped bundle is ~377 MB
  uncompressed, half of it lazily-loaded machinery Teachy never invokes
  (tree-sitter grammars, AWS SDK). Prune in the fork, gated on the bundle
  script's full-contract smoke.

## Honest costs

Carrying any fork against this churn rate costs attention at every re-pin.
Mitigation is structural: near-zero diff, contracts documented as executable
checks, and the bundle script pinned to a SHA so an accidental `main` build is
impossible.
