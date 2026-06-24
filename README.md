# Hotel Industry & Executive Briefing

A self-updating website that pulls hotel **executive moves** (appointments, promotions,
leadership changes) and **hotel industry news** (openings, brands, deals, operations,
trends) from major hospitality publications and refreshes **automatically every day**.

Built for H2A Hospitality Consulting — H2A-branded, two-section layout.

- **No servers to manage, no monthly cost.** It deploys to GitHub Pages (free) and
  rebuilds itself daily using GitHub Actions (free).
- **No coding to keep it running.** Once deployed, it just works. You only touch it
  if you want to add a news source or change the look.

---

## What's in this folder

| File | What it does |
|------|--------------|
| `build.ps1` | The engine. Fetches the feeds, sorts articles into the two sections, and writes the web page to `dist/index.html`. Pure PowerShell — no installs needed. |
| `feeds.json` | The list of news sources and site title. **This is the main file you'd ever edit.** |
| `serve.ps1` | A tiny local web server, only used to preview the site on your own PC. |
| `.github/workflows/build.yml` | The daily schedule + auto-publish instructions for GitHub. |
| `dist/index.html` | The finished web page (regenerated every build). |

---

## Preview it on your own computer

1. Open **PowerShell** in this folder.
2. Build the page: `./build.ps1`
3. Start the preview server: `./serve.ps1`
4. Open a browser to **http://localhost:8099**

(Press `Ctrl+C` in PowerShell to stop the preview server.)

---

## Put it online so it updates daily (one-time setup)

The site needs to live on GitHub so GitHub can rebuild it for you each morning,
even when your computer is off. Easiest path if you're not a developer:

### Using GitHub Desktop (recommended)

1. Create a free account at **https://github.com** if you don't have one.
2. Download **GitHub Desktop**: https://desktop.github.com
3. In GitHub Desktop: **File → Add Local Repository** → choose this `hotel-news-hub`
   folder. If it says it's not a repository, click **Create a repository** instead.
4. Click **Publish repository**. Name it e.g. `hotel-news-hub`. (Public is required
   for free GitHub Pages; the code here contains nothing sensitive.)
5. On **github.com**, open your new repository → **Settings → Pages**.
   Under **Build and deployment → Source**, choose **GitHub Actions**.
6. Go to the **Actions** tab → open the **"Build and deploy hotel briefing"** workflow
   → click **Run workflow**. Wait ~1 minute.
7. Your live site appears at:
   **`https://<your-github-username>.github.io/hotel-news-hub/`**

That's it. From now on it refreshes every day on its own. You can also click
**Run workflow** any time to refresh immediately.

### Using git on the command line (if you prefer)

```bash
git remote add origin https://github.com/<you>/hotel-news-hub.git
git branch -M main
git push -u origin main
```

Then do steps 5–7 above.

---

## Customizing

**Add or remove a news source** — edit `feeds.json`. Each source looks like:

```json
{ "name": "Publication Name", "url": "https://example.com/feed/" }
```

Add `"category": "exec"` to force everything from that feed into the Executive Moves
section (used for the Hospitality Net appointments feed). Most feeds need no category —
articles are sorted automatically by their headlines.

**Change the site title / subtitle** — edit the top of `feeds.json`.

**Change how many articles show per section** — edit `maxPerSection` in `feeds.json`.

**Change the daily refresh time** — edit the `cron:` line in
`.github/workflows/build.yml` (the time is in UTC).

After any edit, commit/push (or click Publish in GitHub Desktop) and the live site
updates on the next build.

---

## How articles are sorted

Articles from the dedicated appointments feed always go to **Executive Moves**.
Everything else is classified by its headline: anything about appointments,
promotions, hires, departures, or named executive titles (CEO, CFO, GM, etc.) goes to
**Executive Moves**; all other hotel news goes to **Industry News**. Duplicate
headlines across feeds are removed, and the newest articles appear first.

Headlines and summaries link back to the original publishers — all content rights
remain with the respective sources.
