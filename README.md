# Teachy

**Teachy** is a free, open-source teaching companion for **macOS and Windows**.
A 1:1 tutor in the menu bar / tray that sees your screen, points at real UI, and
coaches you until something actually runs. Bring your own key (or borrow a
Claude Pro / ChatGPT subscription over ACP).

> **North star:** free 1:1 teaching for everyone — practice on the real screen,
> not another video player.

**Stack:** Electron + React + TypeScript. Shared engine in `packages/core`, free
edition in `apps/b2c`. The workplace edition lives in the private sibling repo
`teachy-b2b` (closed source).

**Website:** [teachy-web](https://github.com/VedSoni-dev/teachy-web) · **Decisions:** [teachy-brain](https://github.com/VedSoni-dev/teachy-brain)

## Intern / first run

```bash
cd teachy-app
npm install
npm approve-scripts electron   # required when npm blocks postinstall
npm run verify                 # core + B2C
npm run start                  # boot the free edition
```

That second command is not optional on machines that block install scripts —
`verify` can pass without the Electron binary, then the app dies at launch.

Day-to-day layout and commands: **[`DEVELOPMENT.md`](DEVELOPMENT.md)**.

### B2B (closed source)

Check out `teachy-b2b` **next to** this repo, then:

```bash
cd ../teachy-b2b && npm install && npm approve-scripts electron
npm run verify && npm run start
```

## What it does

- **Learn paths** — goal-based courses that end in real things
- **Live coaching** — sees the screen, points, hints, verifies with teach-backs
- **Projects that survive** — builds persist; Teachy remembers where you left off
- **Open curriculum** — course JSON via `courses/` and Teachy Academy

Teachy **shows** the next move. It does not do the learner’s work for them.

## Repo map

```
packages/core/     shared engine (Electron main + React renderer + tests)
apps/b2c/          free edition (courses, branding, policy)
windows/           C# sidecar (Windows capability host)
worker/            API proxy (local + Cloudflare Worker)
```

## License

MIT — see [LICENSE](LICENSE). The B2B edition repo is separately proprietary.
