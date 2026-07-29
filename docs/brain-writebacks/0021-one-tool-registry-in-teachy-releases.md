# 0021 — One tool registry: `teachy-releases/tools/*.md`, exec-edited, everything else generated

> **MOVE TO `teachy-brain/decisions/0021-one-tool-registry-in-teachy-releases.md`.**
> Drafted in teachy-app because this session had no teachy-brain checkout.

**Date:** 2026-07-29 · **Status:** accepted

## Decision

The frontier-tools catalog lives as one markdown file per tool in
`teachy-releases/tools/`, edited directly by Teachy executives; PR review on
that public repo is the audit trail. The file IS the brain page: frontmatter
(tool_id, display_name, url, trigger_keywords, why, category, platforms,
free_tier, detect_bundle_ids, detect_clis, recommends_for) plus a prose
knowledge brief as the body.

`publish-tool.sh` regenerates `tools/index.json` (sha256 per file) and the
bundled `desktop/src/data/stackRegistry.json`, which is demoted from
hand-edited source of truth to **generated offline fallback**.

## What this retires

Three registries that already disagree:

1. `teachy-app/desktop/src/data/stackRegistry.json` (now generated, not edited)
2. `leanring-buddy/TeachyRecommendedTool.swift` (to be regenerated or retired
   when the Swift app adopts catalog sync)
3. The prose tool table in `teachy-brain/product/course-design.md` (becomes a
   pointer to teachy-releases/tools/)

An edit lands in every consumer's app on next catalog sync — no app release.

## Honest costs

- The sha256 index authenticates **transfer, not publisher** — a compromised
  teachy-releases repo owns the catalog on every machine. Named future work:
  minisign signature over index.json with the public key baked into the app.
- Catalog quality now depends on exec discipline in a public repo. The
  publish script validates frontmatter shape, but taste is reviewed by humans.
- Two consumers of the same file (brain page + registry entry) mean the
  frontmatter schema is a real contract; `publish-tool.sh` is its validator.
