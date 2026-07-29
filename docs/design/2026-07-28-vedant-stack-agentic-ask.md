# Vedant-next-to-you — stack registry + agentic Ask (C→A)

**Date:** 2026-07-28  ·  **Mode:** Startup  ·  **Stage:** Early users (Aggie Innovators / Dean of AI), free B2C

## Problem

Teachy already coaches on-screen, but Ask is still too much “helpful model on this
frame” and not enough **Vedant sitting next to them** — opinionated defaults
(voice → Vapi, deploy → Vercel, …), **on-the-go multi-step** (not course authoring),
and **memory of what they were already doing**. Founder also needs Teachy as a
channel for his own updates later (newsletter open-in-app) — deferred.

Who hurts today: Aggie Innovators building real things without Vedant in the room;
Dean of AI evaluating whether Teachy actually produces independent builders.

## What I noticed

- Clear product identity: **taste is the product** (“if they ask voice agent, it’s
  Vapi”) — not a neutral tool recommender.
- Refused course-CMS framing: pathways must feel **agentic and continuous**, with
  prior memory — “like an open claw” (tight grip on the goal, polished agent UX).
- Dual audience named without flinching: **customers** and **Dean of AI / director**.
- Scoped newsletter to “next,” not “never” — distribution instinct without
  diluting the coach wedge.

## Evidence & open questions

**Evidence:** Dean + club distribution path already in motion; Mac already has
`TeachyRecommendedToolRegistry` (Vapi, Claude Code, …) + guided-task machinery in
Swift; Electron Mac host now runs the React shell.

**Still unproven (riskiest):** An Aggie will finish a multi-step Ask path *without*
Vedant present and attribute the default stack to Teachy (not fight it). Second:
session memory actually changes the next turn in a way users notice.

## Premises (agreed)

1. Teachy encodes Vedant’s stack taste (with a short *why*), unless the learner
   explicitly overrides.
2. First cut is **in-app** (Electron coach): stack pathways + ask-anything
   multi-step. Newsletter push-open waits. Academy copy can follow.
3. Not a course CMS — **on-the-go agentic multi-step** + previous memory.
4. Ship via existing DMG / `npm start` path Aggies already use — no new channel.

## Approaches considered

| | Summary |
|---|---|
| **A** | Prompt + session state + learner blurb (fastest, drifts) |
| **B** | Full guided-task port from Swift (ideal, large) |
| **C** | Registry-first, next-move multi-step (taste day one) |
| **Chosen** | **C then A hybrid** — registry spine + rolling session/learner memory; polish to feel tenacious/agentic (“open claw”); defer full B |

## Recommended approach

**C→A hybrid on Electron desktop:**

**Status (2026-07-28): implemented in `desktop/`** — `src/data/stackRegistry.json`,
`src/state/stackRegistry.ts`, `src/state/askPath.ts`, `src/state/learnerMemory.ts`,
wired through `companion.ts` + `useCompanionLoop.ts`.

1. **Stack registry as data** (port/extend Swift `TeachyRecommendedTool` shape):
   `id`, `displayName`, `url`, `triggerKeywords`, `knowledgeBrief`, plus a one-line
   **whyWePickThis**. Seed: Vapi (voice / phone / customer-answer voice), Vercel
   (deploy website), keep Claude Code if already in Swift registry. Editable JSON
   under `desktop/src/data/` so adding a tool doesn’t require prompt surgery.

2. **Every Ask turn:** resolve intent → lock default tool (or “none”) → inject
   registry line + knowledge brief into the companion system prompt. Say the tool
   by name early; don’t soft-pedal alternatives unless they override.

3. **Active path (session memory):** rolling state across Ask turns —
   `intent`, `toolId`, `goalInOneLine`, `stepIndex`, `lastCoachMoves[]`,
   `openLoops[]`. Multi-step = **next concrete move** grounded on the live screen,
   not a dumped 12-step plan. If the same intent sticks ≥3 turns, keep the lock;
   if they clearly switch topic, reset path but **keep learner memory**.

4. **Prior memory:** each turn inject a short blurb from `get-learner-model`
   (skills touched, last course/goal, portfolio crumbs) + last N path turns so
   Teachy doesn’t re-ask “what are you building?”

5. **Polish bar (“open claw”):** one continuous grip on the goal — notch Ask
   feels decisive, remembers, points, advances. No waffle, no “here are five
   options,” no course-builder UI. Spoken/typed replies stay short; the *state*
   carries the plan.

6. **Out of scope this slice:** newsletter auto-open, full Swift guided-task /
   act-step / reflect port (Approach B), Academy homepage rewrite (can be a thin
   tagline pass after the app feels right).

## The assignment

**Before writing more registry entries:** sit with **one** Aggie Innovator (or a
proxy who will demo for the Dean). Have them Ask Teachy something in *your*
stack (e.g. “I want a voice agent for customer calls”) on the current Electron
Mac build — **do not help**. Write down: (1) first thing they tried, (2) where
they got lost, (3) whether they accepted Vapi without you saying it. That note
is the acceptance test for the C→A hybrid.
