# releases-staging — content queued for the public teachy-releases repo

This directory holds `tools/*.md` pages that belong in
`VedSoni-dev/teachy-releases/tools/` but were authored in a session without
push rights to that repo. **This is a staging area, not a fourth registry** —
once published, execs edit the files in teachy-releases directly (decision
0021) and this directory should be emptied or kept as a scratch space for
drafting new tools.

To publish:

```bash
./scripts/publish-tool.sh releases-staging/tools/vapi.md   # one tool
./scripts/publish-tool.sh --all                            # everything staged
```

Publishing regenerates `tools/index.json` (sha256 per file) in teachy-releases
and the bundled offline fallback `desktop/src/data/stackRegistry.json` here.

Page format: frontmatter (mini-YAML-safe: plain scalars, "quoted" scalars,
[flow, arrays] — no block scalars, no nesting) + prose knowledge brief as the
body. `desktop/main/toolPageFormat.cjs` is the validating parser; the publish
script refuses pages it rejects.

Needs exec sign-off before publish (flagged in the PR that added them):
- `codex.md` and `openclaw.md` are NEW entries (required by the consumer-brain
  catalog scope) — URLs and briefs need a real review, they did not come from
  an existing registry.
- The other four are reconciled from `desktop/src/data/stackRegistry.json`
  (the richest of the three old registries); `TeachyRecommendedTool.swift`
  lacked vercel and carried older briefs.
