AGENTS.md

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

## Verify before claiming something works

```bash
cd desktop && npm run verify
```

Stops any running app, builds the C# sidecar, runs the C# tests, typechecks, runs
the TypeScript tests, builds the renderer.
