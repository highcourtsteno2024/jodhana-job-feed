/* ============================================================================
   Jodhana Emitra & Accountancy — Zero-Secret 24x7 Recruitment Feed Generator
   Stores ONLY public government recruitment notice titles & official URLs.
   Zero customer data, zero passwords, zero API keys required.
   ============================================================================ */

const fs = require("fs");
const crypto = require("crypto");
const cheerio = require("cheerio");

const SOURCES_PATH = "./sources.json";
const ALERTS_PATH = "./alerts.json";
const MAX_NEW_PER_SOURCE = 15;
const MAX_TOTAL_ALERTS = 120;
const FETCH_TIMEOUT_MS = 20000;

const DEFAULT_KEYWORDS = [
  "recruit", "recruitment", "vacancy", "vacancies", "advt", "advertisement",
  "online form", "apply online", "bharti", "notification", "post", "exam",
  "agniveer", "ssc", "rpsc", "rssb", "rsmssb", "constable", "clerk", "ldc",
  "patwari", "railway", "rrb", "ibps", "bank", "police", "army", "navy", "air force"
];

function hashUrl(url) {
  return crypto.createHash("sha256").update(String(url).trim().toLowerCase()).digest("hex").slice(0, 20);
}

function cleanText(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

function resolveUrl(href, baseUrl) {
  if (!href) return "";
  const raw = href.trim();
  if (/^(javascript:|mailto:|tel:|#)/i.test(raw)) return "";
  try {
    const abs = new URL(raw, baseUrl);
    if (abs.protocol !== "http:" && abs.protocol !== "https:") return "";
    abs.hash = "";
    return abs.toString();
  } catch {
    return "";
  }
}

function matchesKeywords(title, customKeywords) {
  const low = title.toLowerCase();
  if (low.length < 10 || low.length > 220) return false;
  if (/^(home|login|register|contact|about|skip to|menu|read more|click here|download|view all|syllabus|privacy|terms|sitemap|latest jobs|admit card|result)$/i.test(low)) {
    return false;
  }
  const list = (Array.isArray(customKeywords) && customKeywords.length)
    ? customKeywords.map(k => String(k).trim().toLowerCase()).filter(Boolean)
    : DEFAULT_KEYWORDS;
  return list.some(kw => low.includes(kw));
}

function parseRssOrAtom(xmlText, baseUrl, customKeywords) {
  const $ = cheerio.load(xmlText, { xmlMode: true });
  const results = [];
  $("item, entry").each((_, el) => {
    const title = cleanText($(el).find("title").first().text());
    let link = cleanText($(el).find("link").first().text());
    if (!link) link = cleanText($(el).find("link").first().attr("href") || "");
    const absUrl = resolveUrl(link, baseUrl);
    if (!absUrl || !title) return;
    if (Array.isArray(customKeywords) && customKeywords.length) {
      if (!matchesKeywords(title, customKeywords)) return;
    } else if (title.length < 8) {
      return;
    }
    results.push({ title, url: absUrl });
  });
  return results;
}

function parseHtmlLinks(htmlText, baseUrl, customKeywords) {
  const $ = cheerio.load(htmlText);
  $("script, style, noscript").remove();
  const seen = new Set();
  const results = [];
  $("a[href]").each((_, el) => {
    const title = cleanText($(el).text());
    const absUrl = resolveUrl($(el).attr("href"), baseUrl);
    if (!absUrl || !title || absUrl === baseUrl || seen.has(absUrl)) return;
    if (!matchesKeywords(title, customKeywords)) return;
    seen.add(absUrl);
    results.push({ title, url: absUrl });
  });
  return results;
}

async function fetchPage(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; JodhanaEmitraJobFeed/1.0; +https://jodhanaemitra.web.app)",
        "Accept": "text/html,application/rss+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-IN,en;q=0.9,hi;q=0.8"
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentType = res.headers.get("content-type") || "";
    const text = await res.text();
    return { text, contentType };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const sources = JSON.parse(fs.readFileSync(SOURCES_PATH, "utf8"));
  const existingData = fs.existsSync(ALERTS_PATH)
    ? JSON.parse(fs.readFileSync(ALERTS_PATH, "utf8"))
    : { updatedAt: null, alerts: [] };

  const existingAlerts = Array.isArray(existingData.alerts) ? existingData.alerts : [];
  const knownIds = new Set(existingAlerts.map(a => a.id));
  const newlyFound = [];
  const nowIso = new Date().toISOString();

  for (const src of sources) {
    if (src.active === false) continue;
    try {
      const { text, contentType } = await fetchPage(src.url);
      const isFeed = /xml|rss|atom/i.test(contentType) || /<rss[\s>]|<feed[\s>]/i.test(text.slice(0, 400));
      const candidates = isFeed
        ? parseRssOrAtom(text, src.url, src.keywords)
        : parseHtmlLinks(text, src.url, src.keywords);

      let addedHere = 0;
      for (const item of candidates.slice(0, 80)) {
        if (addedHere >= MAX_NEW_PER_SOURCE) break;
        const id = `alt_${hashUrl(item.url)}`;
        if (knownIds.has(id)) continue;
        knownIds.add(id);
        newlyFound.push({
          id,
          sourceId: src.id,
          sourceName: src.name,
          title: item.title.slice(0, 180),
          url: item.url,
          detectedAt: nowIso
        });
        addedHere++;
      }

      src.lastCheckedAt = nowIso;
      src.lastStatus = `OK — ${candidates.length} scanned, ${addedHere} new`;
      console.log(`[OK] ${src.name}: scanned=${candidates.length}, new=${addedHere}`);
    } catch (err) {
      src.lastCheckedAt = nowIso;
      src.lastStatus = `Skipped (${err.message})`;
      console.warn(`[WARN] ${src.name}: ${err.message}`);
    }
  }

  const merged = [...newlyFound, ...existingAlerts].slice(0, MAX_TOTAL_ALERTS);
  fs.writeFileSync(SOURCES_PATH, JSON.stringify(sources, null, 2) + "\n", "utf8");
  fs.writeFileSync(ALERTS_PATH, JSON.stringify({ updatedAt: nowIso, alerts: merged }, null, 2) + "\n", "utf8");
  console.log(`Done! Added ${newlyFound.length} new alerts. Total stored: ${merged.length}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
