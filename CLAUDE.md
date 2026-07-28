AGENTS.md

## Standing context

Repeated here rather than left to memory files: those are keyed to the workspace
root (`C:\Users\vedan\teachy`), so a session started inside this repo loads none
of them. This block always loads.

- **Ved never maintains the brain.** Keeping decisions, incidents and known
  issues current is Claude's job, done as part of finishing work — not offered
  as an option. See the write-back section below.
- **He wants the call made, not a menu.** Decide, act, state the honest cost in a
  sentence. Reserve questions for money, publication, and product direction.
- **Never declare victory.** Name what is still missing. Verify by running
  things — several real bugs here were found only by executing something that
  "obviously" worked.
- **The workspace** is three repos side by side: `teachy-app` (this),
  `teachy-web`, `teachy-brain`, plus a generated `graph/`.

## Where to start on a feature request

1. `graphify explain "<thing>" --graph ../graph/teachy-graph.json` — where it
   lives and what touches it. Faster and more complete than grepping.
2. `../teachy-brain/decisions/` — why it is that way. Several things that look
   wrong are load-bearing.
3. `../teachy-brain/engineering/known-issues.md` — whether it is already known.
4. Build it, then `cd desktop && npm run verify`.
5. Write back what you decided (below).

## Before exploring this codebase, query the graph

A knowledge graph spanning teachy-app, teachy-web and teachy-brain lives at
`../graph/teachy-graph.json`. For structural questions — what calls this, how do
these connect, what breaks if I change it — query it instead of grepping file by
file:

```bash
graphify explain "<thing>" --graph ../graph/teachy-graph.json
graphify path "<a>" "<b>" --graph ../graph/teachy-graph.json
```

Rebuild after refactors: `pwsh ../teachy-brain/scripts/rebuild-graph.ps1`

## Why the code is the way it is

Decision records live in the **teachy-brain** repo under `decisions/`, and past
failures under `engineering/incidents/`. Read those before changing architecture
— several things that look wrong are load-bearing, and at least one crash is
already documented rather than needing rediscovery.

Engineering design docs specific to this code stay here, in `docs/design/`.

## Write back what you learn — this is not optional

Before you finish a session in which you made an architectural choice, found
something surprising, or implemented a call the user made in conversation:

```bash
pwsh ../teachy-brain/scripts/new-decision.ps1 "<the call, as a short sentence>"
```

A decision made in chat and implemented in code leaves **no record of the
reasoning anywhere** — the code shows what, the commit shows what changed, and
the why dies when the session ends. That is the single way this system fails.

Found something broken and didn't fix it? Add it to
`../teachy-brain/engineering/known-issues.md`. Something broke in a way that
changed your understanding? Write it up in
`../teachy-brain/engineering/incidents/`.

Full protocol, including when NOT to record:
`../teachy-brain/WRITE-BACK.md`. Check yourself with
`pwsh ../teachy-brain/scripts/brain-status.ps1`.

## Verify before claiming something works

```bash
cd desktop && npm run verify
```

Stops any running app, builds the C# sidecar, runs the C# tests, typechecks, runs
the TypeScript tests, builds the renderer.
