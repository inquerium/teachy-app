# Intern start

You are on the **Electron** Teachy tree. There is no Swift app, no Xcode project,
no `leanring-buddy` source. If you see those names in an old tab or chat, ignore them.

## Clone layout

```
teachy/
  teachy-app/     # public — engine + free edition
  teachy-b2b/     # private — workplace edition (ask Ved for access)
  teachy-brain/   # decisions (read before changing architecture)
  teachy-web/     # marketing / Academy site
```

## Day one (B2C)

```bash
cd teachy-app
npm install
npm approve-scripts electron    # not optional if npm blocks scripts
npm run verify
npm run start
```

Healthy: app boots to tray / notch UI.  
Broken-looking but OK: exit code **2** on Mac smoke = grant Screen Recording.  
Actually broken: “Electron failed to install correctly” → re-run `npm approve-scripts electron`.

## Day one (B2B)

Same machine, sibling folder:

```bash
cd teachy-b2b
npm install && npm approve-scripts electron
npm run verify && npm run start
```

## Where to edit what

| Change | Where |
|--------|--------|
| Both products | `teachy-app/packages/core` |
| Free courses / branding | `teachy-app/apps/b2c/edition` |
| Work courses / branding | `teachy-b2b/apps/b2b/edition` |
| Windows OS hooks | `teachy-app/windows` |
| Why we built it this way | `teachy-brain/decisions` |

## Read next

1. `teachy-app/DEVELOPMENT.md` — layout and commands  
2. `teachy-brain/decisions/0017-one-engine-two-editions.md` — why two repos  
3. `teachy-brain/decisions/0014-teachy-shows-never-acts.md` — product law  
4. `teachy-brain/engineering/known-issues.md` — known gaps (Windows unproven, etc.)

## Do not

- Open or restore any `.xcodeproj` / `.swift`  
- Treat `README` badges pointing at old Sparkle DMGs as the current ship path without checking  
- Hide a settings button and call it “policy” — policy lives in Electron main  
- Push secrets or B2B curriculum into the public `teachy-app` repo  
