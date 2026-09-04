/**
 * H2A Hotel Industry & Executive Briefing — Cloudflare Worker
 *
 * Runs entirely on Cloudflare's infrastructure (independent of GitHub):
 *  - A Cron Trigger fires daily, fetches hospitality RSS feeds, classifies,
 *    filters to U.S.-relevant, dedupes, matches H2A clients, and renders the
 *    same H2A-branded page as before, storing it in Workers KV.
 *  - Every visitor request just serves the pre-built HTML from KV (fast,
 *    no per-visit fetching).
 *
 * Routes:
 *   GET /            -> the built page (builds once inline if KV is empty)
 *   GET /refresh?key=REFRESH_KEY  -> force an immediate rebuild
 *   GET /log?key=REFRESH_KEY      -> plain-text build log from the last run
 *
 * Bindings required (set in the Cloudflare dashboard, see README.md):
 *   - KV namespace bound as NEWS_KV
 *   - Variable REFRESH_KEY (a password of your choosing, for /refresh and /log)
 *   - Cron Trigger: 23 11 * * *  (daily, matches the old GitHub Actions time)
 */

// ---------------------------------------------------------------------------
// Config — same content as feeds.json in the PowerShell/GitHub version.
// Edit this object directly (in the Cloudflare dashboard "Edit code" view,
// or in this file if you redeploy via Wrangler) to add/remove feeds or clients.
// ---------------------------------------------------------------------------
const CONFIG = {
  siteTitle: "Hotel Industry & Executive Briefing",
  siteSubtitle: "A daily roundup of hotel leadership moves and industry news",
  preparedBy: "H2A Hospitality Consulting",
  maxPerSection: 40,
  maxPerSource: 5,
  balanceRatio: 1.6,
  usOnly: true,
  clients: [
    { name: "Hotel Del Coronado", type: "property", terms: ["Hotel Del Coronado", "Del Coronado"] },
    { name: "EAST Miami", type: "property", terms: ["EAST Miami"] },
    { name: "Four Seasons San Francisco", type: "property", terms: ["Four Seasons San Francisco", "Four Seasons SF"] },
    { name: "Grand Wailea", type: "property", terms: ["Grand Wailea"] },
    { name: "Sunseeker Resort", type: "property", terms: ["Sunseeker"] },
    { name: "W Fort Lauderdale", type: "property", terms: ["W Fort Lauderdale", "W Ft Lauderdale", "W Ft. Lauderdale"] },
    { name: "The Westin Portland", type: "property", terms: ["Westin Portland"] },
    { name: "Island Resort (Fort Walton Beach)", type: "property", terms: ["Island Resort at Fort Walton", "Fort Walton Beach"] },
    { name: "BRE Hotels", type: "owner", terms: ["BRE Hotels", "BRE", "Blackstone"] },
    { name: "Rockbridge Hospitality", type: "owner", terms: ["Rockbridge"] },
    { name: "Brookfield Properties", type: "owner", terms: ["Brookfield"] },
    { name: "Fairmont Hotels", type: "owner", terms: ["Fairmont"] },
    { name: "DiamondRock Hospitality", type: "owner", terms: ["DiamondRock", "Diamond Rock"] },
    { name: "Peregrine Hospitality", type: "owner", terms: ["Peregrine Hospitality"] },
    { name: "Pyramid Global Hospitality", type: "owner", terms: ["Pyramid Global Hospitality", "Pyramid Hospitality", "Pyramid Global"] },
    { name: "IHG", type: "owner", terms: ["IHG", "InterContinental Hotels Group"] },
    { name: "Salamander", type: "owner", terms: ["Salamander"] },
    { name: "Hilton", type: "owner", terms: ["Hilton"] },
  ],
  // Additional simple watchlist tabs (no property/owner distinction — just a
  // name and the terms that trigger a match). Each becomes its own tab.
  watchlists: [
    {
      key: "consulting",
      label: "Hospitality Consulting",
      description: "News mentioning competing hospitality consulting firms.",
      entries: [
        { name: "Galleon Advisors", terms: ["Galleon Advisors"] },
        { name: "Carpedia International", terms: ["Carpedia International", "Carpedia"] },
      ],
    },
    {
      key: "tech",
      label: "Tech",
      description: "News mentioning hospitality technology and workforce management vendors.",
      entries: [
        { name: "Hotel Effectiveness", terms: ["Hotel Effectiveness"] },
        { name: "OnTrack", terms: ["OnTrack"] },
        { name: "UKG", terms: ["UKG"] },
        { name: "Unifocus", terms: ["Unifocus", "UniFocus"] },
      ],
    },
  ],
  feeds: [
    { name: "Hospitality Net Appointments", url: "https://www.hospitalitynet.org/rss/appointments.xml", category: "exec" },
    { name: "eHotelier Appointments", url: "https://insights.ehotelier.com/category/appointments/feed/", category: "exec" },
    { name: "Hospitality Net", url: "https://www.hospitalitynet.org/rss/news.xml" },
    { name: "Asian Hospitality", url: "https://www.asianhospitality.com/feed/" },
    { name: "eHotelier", url: "https://insights.ehotelier.com/feed/" },
    { name: "Hotel Dive", url: "https://www.hoteldive.com/feeds/news/" },
    { name: "Hotel Management", url: "https://www.hotelmanagement.net/rss.xml" },
    { name: "Hotel Management Network", url: "https://www.hotelmanagement-network.com/feed/" },
    { name: "Lodging Magazine", url: "https://lodgingmagazine.com/feed/" },
    { name: "Hospitality Design", url: "https://www.hospitalitydesign.com/feed/" },
    { name: "Skift", url: "https://skift.com/feed/" },
    { name: "Hospitality Investor", url: "https://www.hospitalityinvestor.com/rss.xml" },
    { name: "Boutique Hotel News", url: "https://www.boutiquehotelnews.com/feed/" },
  ],
};

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------
const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s) {
  if (!s) return "";
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, name) => (NAMED_ENTITIES[name] !== undefined ? NAMED_ENTITIES[name] : m));
}

function cleanText(s) {
  if (!s) return "";
  s = s.replace(/<[^>]+>/g, " "); // strip HTML tags
  s = decodeEntities(s);
  s = s.replace(/\s+/g, " ");
  // Common WordPress/RSS boilerplate
  s = s.replace(/^\s*Reading Time:\s*[^.]*?minute[s]?\s*/i, "");
  s = s.replace(/\s*The post\b[\s\S]*?\bappeared first on\b[\s\S]*$/i, "");
  s = s.replace(/\s*Continue reading\b[\s\S]*$/i, "");
  return s.trim();
}

function truncate(s, n) {
  if (s.length <= n) return s;
  let cut = s.slice(0, n);
  const sp = cut.lastIndexOf(" ");
  if (sp > n * 0.6) cut = cut.slice(0, sp);
  return cut.trimEnd() + "...";
}

function parseDateMs(raw) {
  if (!raw) return null;
  const t = Date.parse(raw.trim());
  return Number.isNaN(t) ? null : t;
}

function normKey(s) {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------
// RSS / Atom parsing via regex (Workers has no DOMParser/XML parser available)
// ---------------------------------------------------------------------------
function extractTag(block, tag) {
  // tag may contain a colon (e.g. content:encoded) — safe to use literally in a RegExp.
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = block.match(re);
  if (!m) return "";
  let val = m[1];
  const cdata = val.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  if (cdata) val = cdata[1];
  return val.trim();
}

function extractAtomLink(block) {
  const links = [...block.matchAll(/<link\b([^>]*)\/?>/gi)];
  let fallback = null;
  for (const m of links) {
    const attrs = m[1];
    const hrefMatch = attrs.match(/href=["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    const relMatch = attrs.match(/rel=["']([^"']+)["']/i);
    const rel = relMatch ? relMatch[1] : "alternate";
    if (rel === "alternate") return hrefMatch[1];
    if (!fallback) fallback = hrefMatch[1];
  }
  return fallback;
}

function parseFeedXML(xml) {
  const items = [];
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);

  const blocks = isAtom
    ? [...xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)].map((m) => m[0])
    : [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map((m) => m[0]);

  for (const block of blocks) {
    const titleRaw = extractTag(block, "title");
    const title = cleanText(titleRaw);

    let link;
    if (isAtom) {
      link = extractAtomLink(block);
    } else {
      link = extractTag(block, "link") || null;
    }
    if (!link) continue;
    link = decodeEntities(link).trim();

    let descRaw = extractTag(block, "description");
    if (!descRaw) descRaw = extractTag(block, "content:encoded");
    if (!descRaw) descRaw = extractTag(block, "summary");
    if (!descRaw) descRaw = extractTag(block, "content");
    const summary = truncate(cleanText(descRaw), 220);

    const dateRaw =
      extractTag(block, "pubDate") ||
      extractTag(block, "published") ||
      extractTag(block, "updated") ||
      extractTag(block, "dc:date") ||
      null;

    if (!title || !link) continue;
    items.push({ title, link, summary, dateRaw });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Classification: 'exec' (leadership/appointments) vs 'industry'
// ---------------------------------------------------------------------------
const ROLES = "(ceo|cfo|coo|cco|cmo|cto|cio|president|gm|general manager|director|vp|svp|evp|vice president|head of|chief|managing director|executive)";
const TITLE_PATTERNS = [
  /\bappoint/i,
  new RegExp(`\\bname[sd]?\\b.*\\b${ROLES}`, "i"),
  new RegExp(`\\bnew ${ROLES}\\b`, "i"),
  /\bpromot/i,
  /\bjoin(s|ing)?\b.*\bas\b/i,
  new RegExp(`\\bjoin(s|ing)?\\b.*\\b${ROLES}`, "i"),
  /\bhire[sd]?\b/i,
  /\bsteps? down\b/i,
  /\bsucceed/i,
  /\btapped\b/i,
  /\belevat/i,
  /\bto lead\b/i,
  /\bdeparts?\b/i,
  /\bretire/i,
  /\bresign/i,
  /\bstepping down\b/i,
  /\b(ceo|cfo|coo|cco|cmo|cto)\b/i,
  /\bgeneral manager\b/i,
  /\bmanaging director\b/i,
  new RegExp(`\\bappoints?\\b.*\\b${ROLES}`, "i"),
  /\bappointment/i,
  /\bexecutive (appointment|move|hire|team)/i,
  /\bleadership (team|change|appointment|hire|role)/i,
  /\bpeople on the move\b/i,
];

function classify(title, summary) {
  const t = title.toLowerCase();
  const b = (title + " " + summary).toLowerCase();
  for (const p of TITLE_PATTERNS) if (p.test(t)) return "exec";
  if (/\bhas (been )?(named|appointed|promoted|hired)\b/i.test(b)) return "exec";
  if (/\bas (its |their |the )?(new )?(ceo|cfo|coo|president|general manager|managing director)\b/i.test(b)) return "exec";
  return "industry";
}

// ---------------------------------------------------------------------------
// U.S. relevance filter
// ---------------------------------------------------------------------------
const US_SIGNALS = [
  "united states", "u\\.s\\.", "u\\.s\\.a", "\\busa\\b", "\\bamerica", "\\bamerican\\b",
  "alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut", "delaware",
  "florida", "georgia", "hawaii", "idaho", "illinois", "indiana", "iowa", "kansas", "kentucky",
  "louisiana", "maine", "maryland", "massachusetts", "michigan", "minnesota", "mississippi",
  "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey", "new mexico",
  "new york", "north carolina", "north dakota", "ohio", "oklahoma", "oregon", "pennsylvania",
  "rhode island", "south carolina", "south dakota", "tennessee", "texas", "utah", "vermont",
  "virginia", "washington", "west virginia", "wisconsin", "wyoming",
  "los angeles", "san francisco", "san diego", "las vegas", "chicago", "houston", "dallas",
  "austin", "miami", "orlando", "atlanta", "boston", "seattle", "denver", "nashville", "phoenix",
  "scottsdale", "philadelphia", "new orleans", "honolulu", "maui", "waikiki", "wailea", "napa",
  "aspen", "charleston", "savannah", "palm beach", "palm springs", "coronado", "cincinnati",
  "pittsburgh", "minneapolis", "tampa", "sacramento", "anaheim", "brooklyn", "manhattan",
  "beverly hills", "santa monica", "sonoma", "park city", "jackson hole",
];
const FOREIGN_SIGNALS = [
  "united kingdom", "\\bu\\.k\\.\\b", "\\buk\\b", "london", "england", "scotland", "wales", "ireland", "dublin",
  "paris", "france", "french", "germany", "german", "frankfurt", "berlin", "munich", "madrid", "spain",
  "spanish", "barcelona", "italy", "italian", "rome", "milan", "venice", "portugal", "lisbon", "porto",
  "europe", "european", "asia", "asian", "india", "indian", "mumbai", "delhi", "bengaluru", "bangalore",
  "china", "chinese", "beijing", "shanghai", "hong kong", "singapore", "japan", "japanese", "tokyo",
  "korea", "seoul", "maldives", "dubai", "abu dhabi", "\\buae\\b", "qatar", "doha", "saudi", "riyadh", "jeddah",
  "middle east", "africa", "african", "egypt", "cairo", "nigeria", "kenya", "morocco", "marrakech",
  "australia", "australian", "sydney", "melbourne", "brisbane", "new zealand", "auckland",
  "canada", "canadian", "toronto", "ontario", "vancouver", "montreal", "quebec", "calgary",
  "mexico", "cancun", "cabo", "caribbean", "bahamas", "jamaica", "bali", "indonesia", "jakarta",
  "thailand", "bangkok", "phuket", "vietnam", "hanoi", "philippines", "manila", "malaysia",
  "kuala lumpur", "poland", "warsaw", "netherlands", "amsterdam", "switzerland", "zurich", "geneva",
  "austria", "vienna", "greece", "athens", "santorini", "turkey", "istanbul", "brazil", "argentina",
  "sri lanka", "galle", "colombo", "nepal", "fiji", "tahiti", "maldivian", "south america", "latin america",
  "jaipur", "goa", "pune", "chennai", "hyderabad", "kolkata", "ahmedabad", "kochi", "gurugram", "gurgaon",
  "noida", "agra", "udaipur", "rishikesh", "adani",
  "chiang mai", "da nang", "cebu", "osaka", "kyoto", "taipei", "taiwan", "macau", "guangzhou", "shenzhen",
  "chengdu", "hangzhou", "perth", "adelaide", "gold coast", "wellington", "queenstown", "christchurch",
  "muscat", "oman", "bahrain", "manama", "kuwait", "amman", "jordan", "beirut", "lebanon", "sharjah",
  "ras al khaimah", "lagos", "accra", "ghana", "johannesburg", "cape town", "south africa", "ethiopia",
  "tanzania", "zanzibar", "mauritius", "seychelles", "rwanda", "kigali",
  "brussels", "belgium", "copenhagen", "denmark", "stockholm", "sweden", "oslo", "norway", "helsinki",
  "finland", "prague", "czech", "budapest", "hungary", "krakow", "lyon", "nice", "cannes", "marseille",
  "cologne", "dusseldorf", "stuttgart", "seville", "malaga", "marbella", "ibiza", "mallorca", "majorca",
  "edinburgh", "glasgow", "leeds", "liverpool", "belfast", "basel", "rotterdam", "the hague", "antwerp",
  "reykjavik", "iceland",
  "rio de janeiro", "sao paulo", "lima", "peru", "bogota", "colombia", "santiago", "chile", "quito",
  "ecuador", "costa rica", "montevideo", "uruguay", "cartagena", "punta cana", "dominican republic",
  "puerto vallarta", "los cabos", "riviera maya", "tulum", "mexico city", "guadalajara", "monterrey",
  "aruba", "barbados", "st lucia", "turks and caicos", "antigua", "grenada", "curacao", "cayman",
  "anguilla", "bermuda", "nassau", "montego bay",
  "ottawa", "edmonton", "winnipeg", "halifax", "banff", "whistler",
  // Native-language spellings that sometimes appear instead of the English name
  "lisboa", "milano", "roma", "firenze", "venezia", "torino", "wien", "munchen", "koln",
];
const US_REGEX = new RegExp("\\b(" + US_SIGNALS.join("|") + ")\\b", "i");
const FOREIGN_REGEX = new RegExp("\\b(" + FOREIGN_SIGNALS.join("|") + ")\\b", "i");

function isUSRelevant(text) {
  if (US_REGEX.test(text)) return true;
  if (FOREIGN_REGEX.test(text)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Near-duplicate detection
// ---------------------------------------------------------------------------
const DUP_STOP = new Set([
  "the", "and", "for", "with", "from", "its", "new", "will", "has", "have", "that", "this",
  "hotel", "hotels", "resort", "resorts", "inn", "suites", "spa", "group", "company", "announces",
  "announced", "launches", "launch", "opens", "open", "first", "amid",
]);
function tokenSet(title) {
  const t = title.toLowerCase().replace(/[^a-z0-9 ]/g, " ");
  const words = t.split(/\s+/).filter((w) => w.length >= 3 && !DUP_STOP.has(w));
  return [...new Set(words)];
}
function jaccard(a, b) {
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  const inter = a.filter((w) => setB.has(w)).length;
  const union = a.length + b.length - inter;
  return union <= 0 ? 0 : inter / union;
}

// ---------------------------------------------------------------------------
// H2A client matching
// ---------------------------------------------------------------------------
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
const CLIENT_TYPE = Object.fromEntries(CONFIG.clients.map((c) => [c.name, c.type]));
const CLIENT_MATCHERS = CONFIG.clients.map((c) => ({
  name: c.name,
  res: c.terms.map((t) => new RegExp("\\b" + escapeRegExp(t) + "\\b", "i")),
}));
function matchClients(text) {
  const hits = [];
  for (const c of CLIENT_MATCHERS) {
    if (c.res.some((re) => re.test(text))) hits.push(c.name);
  }
  return hits;
}

// Generic matcher for the simple watchlist tabs (Hospitality Consulting, Tech, ...).
const WATCHLIST_MATCHERS = (CONFIG.watchlists || []).map((wl) => ({
  key: wl.key,
  label: wl.label,
  description: wl.description,
  entries: wl.entries.map((e) => ({
    name: e.name,
    res: e.terms.map((t) => new RegExp("\\b" + escapeRegExp(t) + "\\b", "i")),
  })),
}));
function matchWatchlist(entries, text) {
  const hits = [];
  for (const e of entries) {
    if (e.res.some((re) => re.test(text))) hits.push(e.name);
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Round-robin distribute (cap per source, interleave)
// ---------------------------------------------------------------------------
function distribute(items, perSource, total) {
  const queues = new Map();
  const order = [];
  for (const a of items) {
    if (!queues.has(a.source)) {
      queues.set(a.source, []);
      order.push(a.source);
    }
    const q = queues.get(a.source);
    if (q.length < perSource) q.push(a);
  }
  const result = [];
  let i = 0,
    added = true;
  while (added && result.length < total) {
    added = false;
    for (const src of order) {
      const q = queues.get(src);
      if (q.length > i) {
        result.push(q[i]);
        added = true;
        if (result.length >= total) break;
      }
    }
    i++;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Fetch all feeds
// ---------------------------------------------------------------------------
async function fetchFeed(feed, log) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    const resp = await fetch(feed.url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; H2A-NewsBot/1.0)" },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const xml = await resp.text();
    const items = parseFeedXML(xml);
    log.push(`OK   ${feed.name}: ${items.length} items`);
    return items.map((it) => ({ ...it, source: feed.name, feedCategory: feed.category || null }));
  } catch (err) {
    log.push(`FAIL ${feed.name}: ${err.message}`);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Build the full site (fetch -> classify -> filter -> dedupe -> render)
// ---------------------------------------------------------------------------
async function buildSite() {
  const log = [];
  const results = await Promise.all(CONFIG.feeds.map((f) => fetchFeed(f, log)));

  let skippedForeign = 0;
  const articles = [];
  for (const items of results) {
    for (const it of items) {
      const text = `${it.title} ${it.summary}`;
      const isUS = isUSRelevant(text);
      const clientHits = matchClients(text);
      const watchlistHits = {};
      for (const wl of WATCHLIST_MATCHERS) watchlistHits[wl.key] = matchWatchlist(wl.entries, text);

      if (CONFIG.usOnly && !isUS) {
        skippedForeign++;
        continue;
      }

      const category = it.feedCategory || classify(it.title, it.summary);
      const dateMs = parseDateMs(it.dateRaw);

      articles.push({
        title: it.title,
        link: it.link,
        summary: it.summary,
        dateMs,
        source: it.source,
        category,
        isUS,
        clients: clientHits,
        watchlistHits,
        key: normKey(it.title),
      });
    }
  }

  if (articles.length === 0) {
    throw new Error("No articles fetched from any feed — aborting so the live page is not overwritten.");
  }

  // Dedupe: exact title key, same URL, and near-identical headlines across sources.
  const DUP_THRESHOLD = 0.5;
  const kept = [];
  const keptTokens = [];
  const seenKey = new Set();
  const seenLink = new Set();
  const dupExamples = [];

  for (const a of articles) {
    const linkKey = a.link.toLowerCase().replace(/[#?].*$/, "").replace(/\/$/, "");
    if (seenKey.has(a.key)) {
      dupExamples.push(`exact title: ${a.title} [${a.source}]`);
      continue;
    }
    if (seenLink.has(linkKey)) {
      dupExamples.push(`same link:   ${a.title} [${a.source}]`);
      continue;
    }
    const tok = tokenSet(a.title);
    let isDup = false;
    for (let i = 0; i < keptTokens.length; i++) {
      if (jaccard(tok, keptTokens[i]) >= DUP_THRESHOLD) {
        dupExamples.push(`near-dup:    ${a.title} [${a.source}]  ~  ${kept[i].title} [${kept[i].source}]`);
        isDup = true;
        break;
      }
    }
    if (isDup) continue;
    kept.push(a);
    keptTokens.push(tok);
    seenKey.add(a.key);
    seenLink.add(linkKey);
  }
  const removedDupes = articles.length - kept.length;

  log.push("");
  log.push(`Fetched ${articles.length} U.S.-relevant articles; removed ${removedDupes} duplicate(s); skipped ${skippedForeign} non-U.S.`);
  if (dupExamples.length) {
    log.push("Duplicates removed:");
    for (const d of dupExamples.slice(0, 20)) log.push("  - " + d);
  }

  const sorted = [...kept].sort((a, b) => (b.dateMs ?? -Infinity) - (a.dateMs ?? -Infinity));

  const maxN = CONFIG.maxPerSection;
  const perSrc = CONFIG.maxPerSource || maxN;

  const exec = distribute(sorted.filter((a) => a.category === "exec" && a.isUS), perSrc, maxN);

  let industryMax = maxN;
  if (CONFIG.balanceRatio && exec.length > 0) {
    const ratioCap = Math.ceil(exec.length * CONFIG.balanceRatio);
    industryMax = Math.min(maxN, Math.max(ratioCap, 12));
  }
  const industry = distribute(sorted.filter((a) => a.category === "industry" && a.isUS), perSrc, industryMax);

  const clientArticles = sorted
    .filter((a) => a.clients.length > 0)
    .sort((a, b) => {
      const aProp = a.clients.some((c) => CLIENT_TYPE[c] === "property") ? 1 : 0;
      const bProp = b.clients.some((c) => CLIENT_TYPE[c] === "property") ? 1 : 0;
      if (aProp !== bProp) return bProp - aProp;
      return (b.dateMs ?? -Infinity) - (a.dateMs ?? -Infinity);
    })
    .slice(0, maxN);

  const watchlistResults = WATCHLIST_MATCHERS.map((wl) => {
    const arts = sorted
      .filter((a) => a.watchlistHits[wl.key] && a.watchlistHits[wl.key].length > 0)
      .slice(0, maxN);
    return { key: wl.key, label: wl.label, description: wl.description, articles: arts };
  });

  log.push("");
  log.push(
    `Showing ${exec.length} executive, ${industry.length} industry, ${clientArticles.length} client, ` +
      watchlistResults.map((w) => `${w.articles.length} ${w.label}`).join(", ") +
      ` (of ${kept.length} unique fetched)`
  );

  const html = renderHTML({ exec, industry, clientArticles, watchlistResults });
  return {
    html,
    log: log.join("\n"),
    counts: {
      exec: exec.length,
      industry: industry.length,
      clients: clientArticles.length,
      ...Object.fromEntries(watchlistResults.map((w) => [w.key, w.articles.length])),
    },
  };
}

// ---------------------------------------------------------------------------
// Render HTML — same H2A branding/CSS as the original PowerShell build.
// ---------------------------------------------------------------------------
function renderCard(a, showClients, tagNames) {
  const when = a.dateMs
    ? new Date(a.dateMs).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : "";
  const sum = a.summary ? `<p class="sum">${esc(a.summary)}</p>` : "";
  let ctags = "";
  if (showClients && a.clients.length) {
    const pills = a.clients
      .map((c) => {
        const cls = CLIENT_TYPE[c] === "property" ? "ctag prop" : "ctag";
        return `<span class="${cls}">${esc(c)}</span>`;
      })
      .join("");
    ctags = `<div class="ctags">${pills}</div>`;
  } else if (tagNames && tagNames.length) {
    const pills = tagNames.map((n) => `<span class="ctag">${esc(n)}</span>`).join("");
    ctags = `<div class="ctags">${pills}</div>`;
  }
  return `
      <article class="card">
        <div class="meta"><span class="src">${esc(a.source)}</span><span class="dot">&middot;</span><span class="date">${when}</span></div>
        <h3><a href="${esc(a.link)}" target="_blank" rel="noopener">${esc(a.title)}</a></h3>
        ${ctags}
        ${sum}
      </article>`;
}

function renderHTML({ exec, industry, clientArticles, watchlistResults }) {
  const execCards = exec.map((a) => renderCard(a, false)).join("\n");
  const industryCards = industry.map((a) => renderCard(a, false)).join("\n");
  const clientCards = clientArticles.length
    ? clientArticles.map((a) => renderCard(a, true)).join("\n")
    : '<p class="empty">No client-related news today. This tab updates daily &mdash; check back tomorrow.</p>';

  const watchlistTabs = (watchlistResults || [])
    .map(
      (w) =>
        `  <button class="tab" data-tab="wl-${esc(w.key)}">${esc(w.label)}<span class="n">${w.articles.length}</span></button>`
    )
    .join("\n");

  const watchlistPanels = (watchlistResults || [])
    .map((w) => {
      const cards = w.articles.length
        ? w.articles.map((a) => renderCard(a, false, a.watchlistHits[w.key])).join("\n")
        : `<p class="empty">No ${esc(w.label)} news today. This tab updates daily &mdash; check back tomorrow.</p>`;
      return `  <section class="panel" id="wl-${esc(w.key)}">
    <div class="panel-head">
      <h2>${esc(w.label)}</h2>
      <p class="desc">${esc(w.description)}</p>
    </div>
    <div class="grid">
${cards}
    </div>
  </section>`;
    })
    .join("\n\n");

  const nowUtc = new Date();
  const stamp =
    nowUtc.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) +
    " at " +
    nowUtc.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" }) +
    " UTC";
  const year = nowUtc.getUTCFullYear();
  const sourceList = CONFIG.feeds.map((f) => esc(f.name)).join(" &middot; ");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(CONFIG.siteTitle)} | H2A Hospitality Consulting</title>
<meta name="description" content="${esc(CONFIG.siteSubtitle)}">
<style>
  :root{
    --teal:#29B9D3; --navy:#1A2B45; --ltteal:#D6F0F5;
    --dgray:#333333; --mgray:#666666; --lgray:#F2F2F2; --white:#FFFFFF;
  }
  *{box-sizing:border-box;}
  body{margin:0;background:var(--lgray);color:var(--dgray);
    font-family:Calibri,Arial,'Segoe UI',sans-serif;line-height:1.5;font-size:16px;}
  a{color:var(--navy);}
  header.site{background:var(--navy);color:#fff;padding:28px 20px 22px;}
  header.site .wrap{max-width:1100px;margin:0 auto;}
  .brand{font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:var(--teal);font-weight:700;}
  header.site h1{margin:6px 0 4px;font-size:30px;font-weight:700;line-height:1.15;}
  header.site p.sub{margin:0;color:#c8d2e0;font-size:16px;}
  .rule{height:4px;background:var(--teal);}
  .updated{max-width:1100px;margin:0 auto;padding:12px 20px;color:var(--mgray);font-size:13px;
    display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;}
  .updated .pill{background:var(--ltteal);color:var(--navy);border-radius:20px;padding:2px 12px;font-weight:600;}
  .tabs{max-width:1100px;margin:0 auto;padding:0 20px;display:flex;gap:8px;flex-wrap:wrap;}
  .tab{cursor:pointer;border:none;background:#fff;color:var(--navy);font:inherit;font-weight:700;
    padding:10px 18px;border-radius:8px 8px 0 0;border:1px solid #dde3ea;border-bottom:none;
    box-shadow:0 -1px 0 #fff;}
  .tab.active{background:var(--navy);color:#fff;}
  .tab .n{font-weight:400;opacity:.8;font-size:13px;margin-left:6px;}
  main{max-width:1100px;margin:0 auto;padding:0 20px 60px;}
  .panel{display:none;background:#fff;border:1px solid #dde3ea;border-radius:0 8px 8px 8px;padding:8px 4px;}
  .panel.active{display:block;}
  .panel-head{padding:18px 18px 4px;}
  .panel-head h2{margin:0;color:var(--navy);font-size:20px;}
  .panel-head .desc{color:var(--mgray);font-size:14px;margin:2px 0 0;}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:2px;padding:12px;}
  .card{background:#fff;border-radius:8px;padding:16px 18px;border:1px solid transparent;
    transition:background .12s,border-color .12s;}
  .card:hover{background:var(--lgray);border-color:#e2e8ef;}
  .card .meta{font-size:12px;color:var(--mgray);text-transform:uppercase;letter-spacing:.04em;
    display:flex;gap:8px;align-items:center;margin-bottom:6px;}
  .card .src{color:var(--teal);font-weight:700;}
  .card .dot{color:#c3ccd6;}
  .card h3{margin:0;font-size:17px;line-height:1.3;font-weight:600;}
  .card h3 a{color:var(--navy);text-decoration:none;}
  .card h3 a:hover{color:var(--teal);text-decoration:underline;}
  .card .sum{margin:8px 0 0;color:var(--dgray);font-size:14px;}
  .card .ctags{margin:7px 0 0;display:flex;flex-wrap:wrap;gap:5px;}
  .card .ctag{background:var(--lgray);color:var(--mgray);font-size:11px;font-weight:700;
    border-radius:20px;padding:2px 10px;letter-spacing:.02em;border:1px solid #e2e8ef;}
  .card .ctag.prop{background:var(--teal);color:#fff;border-color:var(--teal);}
  .empty{padding:28px 20px;color:var(--mgray);font-size:15px;}
  footer{max-width:1100px;margin:0 auto;padding:24px 20px 50px;color:var(--mgray);font-size:13px;}
  footer .src-list{color:var(--mgray);margin-top:6px;}
  @media(max-width:560px){header.site h1{font-size:24px;}.grid{grid-template-columns:1fr;}}
</style>
</head>
<body>
<header class="site">
  <div class="wrap">
    <div class="brand">${esc(CONFIG.preparedBy)}</div>
    <h1>${esc(CONFIG.siteTitle)}</h1>
    <p class="sub">${esc(CONFIG.siteSubtitle)}</p>
  </div>
</header>
<div class="rule"></div>

<div class="updated">
  <span class="pill">Updated daily</span>
  <span>Last refreshed: ${stamp}</span>
</div>

<div class="tabs">
  <button class="tab active" data-tab="clients">H2A Clients<span class="n">${clientArticles.length}</span></button>
${watchlistTabs}
  <button class="tab" data-tab="exec">Executive Moves<span class="n">${exec.length}</span></button>
  <button class="tab" data-tab="industry">Industry News<span class="n">${industry.length}</span></button>
</div>

<main>
  <section class="panel active" id="clients">
    <div class="panel-head">
      <h2>H2A Clients</h2>
      <p class="desc">News mentioning H2A's active-implementation properties and ownership groups.</p>
    </div>
    <div class="grid">
${clientCards}
    </div>
  </section>

${watchlistPanels}

  <section class="panel" id="exec">
    <div class="panel-head">
      <h2>Executive Moves</h2>
      <p class="desc">Appointments, promotions, and leadership changes across the hotel industry.</p>
    </div>
    <div class="grid">
${execCards}
    </div>
  </section>

  <section class="panel" id="industry">
    <div class="panel-head">
      <h2>Industry News</h2>
      <p class="desc">Openings, brands, operations, deals, and market trends.</p>
    </div>
    <div class="grid">
${industryCards}
    </div>
  </section>
</main>

<footer>
  <strong>${esc(CONFIG.preparedBy)}</strong><br>
  Aggregated from publicly available hospitality news feeds. Headlines and summaries link to the original publishers; all rights remain with the respective sources.
  <div class="src-list">Sources: ${sourceList}</div>
  <div style="margin-top:8px;">&copy; ${year} ${esc(CONFIG.preparedBy)}. For internal and client reference.</div>
</footer>

<script>
  document.querySelectorAll('.tab').forEach(function(btn){
    btn.addEventListener('click', function(){
      document.querySelectorAll('.tab').forEach(function(b){b.classList.remove('active');});
      document.querySelectorAll('.panel').forEach(function(p){p.classList.remove('active');});
      btn.classList.add('active');
      document.getElementById(btn.dataset.tab).classList.add('active');
    });
  });
</script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Worker entrypoints
// ---------------------------------------------------------------------------
async function runBuildAndStore(env) {
  try {
    const { html, log, counts } = await buildSite();
    await env.NEWS_KV.put("site:html", html);
    await env.NEWS_KV.put("site:log", `Build succeeded at ${new Date().toISOString()}\n\n${log}`);
    return { ok: true, counts, log };
  } catch (err) {
    await env.NEWS_KV.put("site:log", `Build FAILED at ${new Date().toISOString()}\n\n${err.stack || err.message}`);
    return { ok: false, error: err.message };
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/refresh") {
      if (url.searchParams.get("key") !== env.REFRESH_KEY) return new Response("Unauthorized", { status: 401 });
      const result = await runBuildAndStore(env);
      return new Response(
        result.ok
          ? `Rebuilt OK — exec=${result.counts.exec} industry=${result.counts.industry} clients=${result.counts.clients}\n\n${result.log}`
          : `Build failed: ${result.error}`,
        { headers: { "content-type": "text/plain; charset=utf-8" }, status: result.ok ? 200 : 500 }
      );
    }

    if (url.pathname === "/log") {
      if (url.searchParams.get("key") !== env.REFRESH_KEY) return new Response("Unauthorized", { status: 401 });
      const log = (await env.NEWS_KV.get("site:log")) || "(no build log yet)";
      return new Response(log, { headers: { "content-type": "text/plain; charset=utf-8" } });
    }

    let html = await env.NEWS_KV.get("site:html");
    if (!html) {
      // First-ever request before any cron tick has run: build once inline.
      const result = await runBuildAndStore(env);
      html = result.ok ? await env.NEWS_KV.get("site:html") : `<h1>Build failed</h1><pre>${esc(result.error)}</pre>`;
    }
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runBuildAndStore(env));
  },
};
