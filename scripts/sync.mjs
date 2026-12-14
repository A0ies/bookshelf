// Reads the Reading database from Notion, fills in what is missing
// (cover, page count, dates) and writes site/books.json for the bookshelf page.
//
// Env:
//   NOTION_TOKEN      Notion internal integration secret (required)
//   NOTION_DS         Reading data source id (optional, defaults below)
//   GOODREADS_SEED    JSON {goodreadsId: [dateAdded, dateRead, pages]} (optional)
//   CACHE_FILE        where enrichment results are remembered between runs
//   WRITE_BACK        "0" to never write to Notion

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { fromOrderedGenres, fromSubjects } from "./genre.mjs";

const TOKEN = process.env.NOTION_TOKEN;
if (!TOKEN) {
  console.error("NOTION_TOKEN is not set");
  process.exit(1);
}
const DS = process.env.NOTION_DS || "419f0343-76c6-8193-98f6-000b6f093925";
const CACHE_FILE = process.env.CACHE_FILE || ".cache/enrich.json";
const OUT = process.env.OUT_FILE || "site/books.json";
const WRITE_BACK = process.env.WRITE_BACK !== "0";
const SEED = (() => {
  try { return JSON.parse(process.env.GOODREADS_SEED || "{}"); } catch { return {}; }
})();

const UA = "Mozilla/5.0 (compatible; bookshelf-sync/1.0)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Notion ----------
async function notion(method, url, body) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch("https://api.notion.com/v1" + url, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Notion-Version": "2025-09-03",
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 || res.status >= 500) {
      const wait = Number(res.headers.get("retry-after") || 2) * 1000;
      await sleep(wait * (attempt + 1));
      continue;
    }
    const json = await res.json();
    if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${json.message}`);
    await sleep(350); // stay under ~3 requests per second
    return json;
  }
  throw new Error(`${method} ${url}: gave up after retries`);
}

async function allPages() {
  const pages = [];
  let cursor;
  do {
    const r = await notion("POST", `/data_sources/${DS}/query`, {
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    pages.push(...r.results);
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor);
  return pages;
}

const text = (p) => (p?.title || p?.rich_text || []).map((t) => t.plain_text).join("").trim();
const prop = (page, name) => page.properties?.[name];

function readPage(page) {
  const title = text(Object.values(page.properties).find((p) => p.type === "title"));
  const gr = prop(page, "Goodreads link")?.url || null;
  return {
    id: page.id,
    url: page.url,
    title,
    author: text(prop(page, "Author")),
    shelf: prop(page, "Shelf")?.select?.name || "Want to read",
    read: prop(page, "Date read")?.date?.start || null,
    added: prop(page, "Date added")?.date?.start || null,
    pages: prop(page, "Pages")?.number ?? null,
    rating: prop(page, "My rating")?.select?.name || null,
    genres: (prop(page, "Genre")?.multi_select || []).map((o) => o.name),
    goodreads: gr,
    goodreadsId: gr ? (gr.match(/book\/show\/(\d+)/) || [])[1] || null : null,
    cover: page.cover?.external?.url || null,
    hasCover: !!page.cover,
    created: page.created_time?.slice(0, 10) || null,
  };
}

// ---------- Enrichment ----------
async function fromGoodreads(url) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (!res.ok) return {};
    const html = await res.text();
    const cover = (html.match(/property="og:image" content="([^"]+)"/) || [])[1];
    const pages = Number((html.match(/"numberOfPages":(\d+)/) || [])[1]) || null;
    return { cover: cover && !/nophoto/.test(cover) ? cover : null, pages };
  } catch {
    return {};
  }
}

async function fromOpenLibrary(title, author) {
  try {
    const q = new URLSearchParams({
      title: title.replace(/\s*\(.*?\)\s*$/, ""),
      limit: "1",
      fields: "cover_i,number_of_pages_median",
    });
    if (author) q.set("author", author);
    const res = await fetch(`https://openlibrary.org/search.json?${q}`, { headers: { "User-Agent": UA } });
    if (!res.ok) return {};
    const doc = (await res.json()).docs?.[0];
    if (!doc) return {};
    return {
      cover: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg` : null,
      pages: doc.number_of_pages_median || null,
    };
  } catch {
    return {};
  }
}

async function genreFromGoodreads(url) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (!res.ok) return null;
    const html = await res.text();
    const names = [...html.matchAll(/"genre":\{"__typename":"Genre","name":"([^"]+)"/g)].map((m) => m[1]);
    return fromOrderedGenres([...new Set(names)]);
  } catch { return null; }
}

async function genreFromOpenLibrary(title, author) {
  try {
    const q = new URLSearchParams({ title: title.replace(/\s*\(.*?\)\s*$/, ""), limit: "3", fields: "subject" });
    if (author) q.set("author", author);
    const res = await fetch(`https://openlibrary.org/search.json?${q}`, { headers: { "User-Agent": UA } });
    if (!res.ok) return null;
    const subjects = ((await res.json()).docs || []).flatMap((d) => d.subject || []);
    return fromSubjects(subjects);
  } catch { return null; }
}

async function coverColor(url) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    // Use the left edge of the cover: it is the side that becomes the spine.
    const img = sharp(buf);
    const meta = await img.metadata();
    if (!meta.width || meta.width < 8) return null;
    const strip = await img
      .extract({ left: 0, top: 0, width: Math.max(4, Math.round(meta.width * 0.12)), height: meta.height })
      .stats();
    const { r, g, b } = strip.dominant;
    return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  } catch {
    return null;
  }
}

// ---------- Main ----------
const cache = fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")) : {};
const saveCache = () => {
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
};

const pages = (await allPages()).map(readPage).filter((b) => b.title);
console.log(`Notion: ${pages.length} books`);

let looked = 0, wrote = 0;
for (const b of pages) {
  const c = (cache[b.id] ||= {});

  // 1. Cover and page count: Notion first, then cache, then look it up once.
  if (b.cover) c.cover = b.cover;
  if (b.pages) c.pages = b.pages;
  if ((!c.cover || !c.pages) && !c.lookedUp) {
    let found = b.goodreads ? await fromGoodreads(b.goodreads) : {};
    if (!found.cover || !found.pages) {
      const ol = await fromOpenLibrary(b.title, b.author);
      found = { cover: found.cover || ol.cover, pages: found.pages || ol.pages };
    }
    c.cover ||= found.cover || null;
    c.pages ||= found.pages || null;
    c.lookedUp = true;
    looked++;
    await sleep(400);
  }
  if (b.genres.length) c.genre = b.genres[0];
  if (!c.genre && !c.genreLookedUp) {
    c.genre = (b.goodreads ? await genreFromGoodreads(b.goodreads) : null) || (await genreFromOpenLibrary(b.title, b.author));
    c.genreLookedUp = true;
    looked++;
    await sleep(300);
  }
  if (c.cover && (!c.color || c.colorFor !== c.cover)) {
    c.color = await coverColor(c.cover);
    c.colorFor = c.cover;
  }

  // 2. Dates: Goodreads seed, otherwise the day the page was created.
  const seed = b.goodreadsId ? SEED[b.goodreadsId] : null;
  const added = b.added || seed?.[0] || b.created;
  const read = b.read || (seed?.[1] ?? null);
  const pageCount = b.pages || seed?.[2] || c.pages || null;

  // 3. Write what was missing back to Notion, so the detail page shows it too.
  if (WRITE_BACK) {
    const properties = {};
    if (!b.added && added) properties["Date added"] = { date: { start: added } };
    if (!b.read && read && b.shelf === "Read") properties["Date read"] = { date: { start: read } };
    if (!b.pages && pageCount) properties["Pages"] = { number: pageCount };
    if (!b.genres.length && c.genre) properties["Genre"] = { multi_select: [{ name: c.genre }] };
    const body = {};
    if (Object.keys(properties).length) body.properties = properties;
    if (!b.hasCover && c.cover) body.cover = { type: "external", external: { url: c.cover } };
    if (Object.keys(body).length) {
      try {
        // The page was read minutes ago; another job (or you) may have set a
        // value since. Only fill fields that are still empty right now.
        const fresh = await notion("GET", `/pages/${b.id}`);
        const now = fresh.properties || {};
        for (const name of Object.keys(properties)) {
          const p = now[name];
          const filled = p && ((p.multi_select && p.multi_select.length) || p.date || p.number != null);
          if (filled) delete properties[name];
        }
        const freshGenres = (now["Genre"]?.multi_select || []).map((o) => o.name);
        if (freshGenres.length) b.genres = freshGenres;
        if (!Object.keys(properties).length) delete body.properties;
        if (fresh.cover) delete body.cover;
        if (Object.keys(body).length) {
          await notion("PATCH", `/pages/${b.id}`, body);
          wrote++;
        }
      } catch (e) {
        console.warn(`Could not update "${b.title}": ${e.message}`);
      }
    }
  }

  b.added = added;
  b.read = read;
  b.pages = pageCount;
  b.cover = c.cover || null;
  b.color = c.color || null;
  b.genre = b.genres[0] || c.genre || null;
  if (looked && looked % 25 === 0) saveCache();
}
saveCache();

const books = pages.map((b) => ({
  id: b.id.replace(/-/g, ""),
  url: b.url,
  title: b.title,
  author: b.author,
  shelf: b.shelf,
  added: b.added,
  read: b.shelf === "Read" ? b.read : null,
  pages: b.pages,
  rating: b.rating,
  genre: b.genre,
  cover: b.cover,
  color: b.color,
}));
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), books }));
console.log(`Looked up ${looked} books, updated ${wrote} Notion pages, wrote ${books.length} books to ${OUT}`);
