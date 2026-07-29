---
tool_id: vercel
display_name: Vercel
url: "https://vercel.com"
category: hosting
platforms: [web, cli]
free_tier: true
trigger_keywords: [deploy website, deploy my website, deploy the website, deploy a website, deploy my site, deploy the site, deploy site, host my website, host my site, ship the site, put it online, publish website, publish my site, deploy to production, vercel, next.js deploy, hosting for website, live url for my site]
why: "Teachy's default for getting a website live — git push, preview URLs, production domain without babysitting servers."
detect_apps: []
detect_bundle_ids: []
detect_clis: [vercel]
recommends_for: [skills/shipping-websites]
---

Vercel hosts front-end and full-stack web apps (especially Next.js) with
git-connected deploys. Typical path: sign in with GitHub/GitLab/Bitbucket,
import the repo, framework auto-detected, get a .vercel.app URL, then add a
custom domain when ready. Env vars and production vs preview are in Project
Settings.
