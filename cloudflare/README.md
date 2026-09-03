# H2A News Hub — Cloudflare Worker version

This is a self-contained rewrite of the site that runs entirely on
**Cloudflare's** servers instead of GitHub Actions — so it is completely
unaffected by GitHub's "Repository access blocked" restriction. It fetches
the same feeds, applies the same U.S.-only filter, de-duplication, and H2A
client matching, and renders the identical H2A-branded page.

- **`worker.js`** — the entire site: config, feed fetching/parsing, filtering,
  rendering, and the Worker's routes. Everything is in this one file so it can
  be pasted directly into the Cloudflare dashboard's code editor (no local
  Node.js or command-line tooling required).

## One-time setup (about 10 minutes)

### 1. Create the Worker
1. Go to **https://dash.cloudflare.com** → sign in.
2. In the left sidebar: **Workers & Pages** → **Create** → **Create Worker**.
3. Name it **`h2a-news-hub`** (this becomes part of the URL).
4. Click **Deploy** to create it with the default "Hello World" code — you'll replace it next.

### 2. Paste in the real code
1. On the Worker's page, click **Edit code**.
2. Select all the existing sample code and delete it.
3. Open `worker.js` from this folder, copy its entire contents, and paste it in.
4. Click **Deploy** (or **Save and deploy**).

### 3. Create the KV storage (where the built page is cached)
1. Left sidebar: **Storage & Databases** → **KV** → **Create namespace**.
2. Name it **`NEWS_KV`** → **Add**.

### 4. Bind the KV namespace to the Worker
1. Go back to your Worker → **Settings** → **Variables** (or **Bindings**).
2. Under **KV Namespace Bindings**, click **Add binding**.
3. Variable name: **`NEWS_KV`** — KV namespace: select the one you just created.
4. Save.

### 5. Add the refresh password
1. Same **Settings → Variables** page, under **Environment Variables**.
2. Add variable: name **`REFRESH_KEY`**, value = any password you choose
   (e.g. `h2a-2026-refresh`). This protects the manual-refresh and log URLs
   below so strangers can't trigger rebuilds. Keep it somewhere you'll remember.
3. Save.

### 6. Add the daily schedule
1. Same Worker → **Settings** → **Trigger Events** (sometimes called **Triggers**).
2. Under **Cron Triggers**, click **Add Cron Trigger**.
3. Enter: `23 11 * * *` (this is UTC — matches the old 7:23am ET daily build).
4. Save.

### 7. Visit your site
Your URL is:

```
https://h2a-news-hub.<your-workers-subdomain>.workers.dev
```

(Cloudflare shows you the exact URL on the Worker's overview page.) The first
visit builds the page on the spot (takes a few seconds); every visit after
that serves the cached, pre-built page instantly. From here on it rebuilds
itself automatically every day at 11:23 UTC — no GitHub, no PC required.

## Handy URLs

- **Force an immediate rebuild:**
  `https://h2a-news-hub.<subdomain>.workers.dev/refresh?key=YOUR_REFRESH_KEY`
- **See the last build's log** (feed successes/failures, dedupe/filter counts):
  `https://h2a-news-hub.<subdomain>.workers.dev/log?key=YOUR_REFRESH_KEY`

## Making changes later

Everything — feeds, clients, site title, tuning knobs — lives in the `CONFIG`
object at the top of `worker.js`. To change something:
1. Edit `CONFIG` in the Cloudflare dashboard's **Edit code** view (or edit
   this local file and re-paste it in).
2. **Save and deploy.**
3. Visit the `/refresh?key=...` URL once to rebuild immediately, or just wait
   for the next daily run.

## Optional: a nicer custom domain later

If you want a domain other than `*.workers.dev` (e.g. `hotelbriefing.com`),
buy the domain anywhere (~$12/year), add it to your Cloudflare account, then
in the Worker go to **Settings → Domains & Routes → Add** and point it at
your domain. The Worker code doesn't need to change.
