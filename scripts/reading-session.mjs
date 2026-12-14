// Handles one reading session sent by the CrossInk plugin on the Seeed Sticky.
// It logs the session in "Reading sessions" and updates the book in "Reading":
// Started (first session), Shelf (Currently reading / Read) and Date read.
//
// Env: NOTION_TOKEN, SESSION (the JSON client_payload), TZ (for dates)

const TOKEN = process.env.NOTION_TOKEN;
const READING = process.env.NOTION_DS || "419f0343-76c6-8193-98f6-000b6f093925";
const SESSIONS = process.env.NOTION_SESSIONS_DS || "435f0343-76c6-818e-b628-000b77a988e3";
const DEVICE = "CrossInk (Seeed sticky)";
const FINISHED_BP = 9800; // 98% counts as finished (end matter, notes, index)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function notion(method, url, body) {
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
      await sleep(Number(res.headers.get("retry-after") || 2) * 1000 * (attempt + 1));
      continue;
    }
    const json = await res.json();
    if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${json.message}`);
    return json;
  }
  throw new Error(`${method} ${url}: gave up`);
}

async function queryAll(ds, filter) {
  const out = [];
  let cursor;
  do {
    const r = await notion("POST", `/data_sources/${ds}/query`, {
      page_size: 100,
      ...(filter ? { filter } : {}),
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    out.push(...r.results);
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor);
  return out;
}

// ---------- Matching a file name to a book ----------
const STOP = new Set(["the", "a", "an", "de", "het", "een", "and", "of", "en", "van", "epub", "kepub", "z", "lib", "org"]);
export const words = (s) =>
  (s || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w.length > 1 && !STOP.has(w));

export function fileLabel(path) {
  const base = (path || "").split("/").pop().replace(/\.(k?epub|xtch?|txt|md|pdf)$/i, "");
  // Calibre writes "Title: Subtitle" as "Title_ Subtitle".
  return base.replace(/_+\s/g, ": ").replace(/_+/g, " ").trim();
}

// The file's own title: each " - " part (title or author side) up to the
// first ":", so "Butcher's Masquerade: Dungeon Crawler Carl Book 5" is
// "Butcher's Masquerade", not the series name.
// "Butcher's Masquerade: Dungeon Crawler Carl Book 5, The - Matt Dinniman"
// → ["The Butcher's Masquerade", "Matt Dinniman"]
export function splitLabel(label) {
  const i = label.lastIndexOf(" - ");
  let title = (i > 0 ? label.slice(0, i) : label).trim();
  const author = i > 0 ? label.slice(i + 3).trim() : "";
  const art = title.match(/^(.*?),\s*(The|A|An|De|Het|Een)$/i);
  if (art) title = `${art[2]} ${art[1]}`;
  if (/^[^:]+: .*\b(book|boek|deel)\s*\d+$/i.test(title)) title = title.split(":")[0];
  return [title, author];
}

const fileTitles = (file) => file.split(/\s+-\s+/).map((p) => p.split(":")[0]);

// Score: share of the title's words found in the file name, with a bonus
// when the author's last name is there too.
export function score(file, title, author) {
  const f = new Set(words(file));
  const main = title.replace(/\s*\(.*?\)\s*$/, "").split(":")[0];
  const t = words(main);
  if (!t.length) return 0;
  const hit = t.filter((w) => f.has(w)).length / t.length;
  const last = words(author).pop();
  // How much of the file name the title explains (author words left out),
  // so "Chapterhouse Dune" prefers "Chapterhouse: Dune" over "Dune".
  const a = new Set(words(author));
  const full = new Set(words(title));
  const rest = [...f].filter((w) => !a.has(w));
  const cover = rest.length ? rest.filter((w) => full.has(w)).length / rest.length : 0;
  // At least half of the file's own title must be in the book's title,
  // otherwise a series name alone ("Dungeon Crawler Carl") would match book 1.
  let own = -1;
  for (const p of fileTitles(file)) {
    const w = words(p).filter((x) => !a.has(x));
    if (w.length) own = Math.max(own, w.filter((x) => full.has(x)).length / w.length);
  }
  if (own >= 0 && own < 0.5) return 0;
  return hit + (last && f.has(last) ? 0.25 : 0) + 0.5 * cover;
}

export function bestMatch(file, books) {
  let best = null;
  for (const b of books) {
    const s = score(file, b.title, b.author);
    if (!best || s > best.s) best = { ...b, s };
  }
  return best && best.s >= 1 ? best : null;
}

const plain = (p) => (p?.title || p?.rich_text || []).map((t) => t.plain_text).join("");
const localDate = (unix) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: process.env.TZ || "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(unix * 1000));

export async function handle(s) {
  const id = String(s.id || "");
  const start = Number(s.start), end = Number(s.end) || start;
  const seconds = Number(s.seconds) || Math.max(0, end - start);
  const from = Number(s.from) || 0, to = Number(s.to) || 0;
  if (!start) throw new Error("Session has no start time");

  // 1. Skip duplicates: the reader delivers at least once.
  if (id) {
    const dup = await notion("POST", `/data_sources/${SESSIONS}/query`, {
      page_size: 1, filter: { property: "Event ID", rich_text: { equals: id } },
    });
    if (dup.results.length) return console.log(`Session ${id} was already logged`);
  }

  // 2. Find the book: an earlier session of the same file decides (so a
  //    corrected link sticks), otherwise match the file name against titles.
  const label = fileLabel(s.book);
  let bookId = null;
  if (s.document) {
    const prev = await notion("POST", `/data_sources/${SESSIONS}/query`, {
      page_size: 1,
      filter: { and: [
        { property: "Document", rich_text: { equals: s.document } },
        { property: "Book", relation: { is_not_empty: true } },
      ] },
    });
    bookId = prev.results[0]?.properties.Book.relation[0]?.id || null;
  }
  if (!bookId) {
    const pages = await queryAll(READING);
    const books = pages.map((p) => ({
      id: p.id,
      title: plain(Object.values(p.properties).find((x) => x.type === "title")),
      author: plain(p.properties.Author),
    }));
    const m = bestMatch(label, books);
    if (m) {
      bookId = m.id;
      console.log(`Matched "${label}" to "${m.title}" (${m.s.toFixed(2)})`);
    } else {
      // Not on any shelf yet: add it, so nothing read is lost.
      const [title, author] = splitLabel(label);
      const page = await notion("POST", "/pages", {
        parent: { type: "data_source_id", data_source_id: READING },
        properties: {
          Title: { title: [{ text: { content: title } }] },
          ...(author ? { Author: { rich_text: [{ text: { content: author } }] } } : {}),
          Shelf: { select: { name: "Currently reading" } },
          "Date added": { date: { start: localDate(start) } },
        },
      });
      bookId = page.id;
      console.log(`No match for "${label}": added it to Reading`);
    }
  }

  // 3. Log the session.
  const minutes = Math.round(seconds / 6) / 10;
  await notion("POST", "/pages", {
    parent: { type: "data_source_id", data_source_id: SESSIONS },
    properties: {
      Session: { title: [{ text: { content: `${splitLabel(label)[0]} · ${Math.round(minutes)} min` } }] },
      Book: { relation: [{ id: bookId }] },
      When: { date: { start: new Date(start * 1000).toISOString(), end: end > start ? new Date(end * 1000).toISOString() : null } },
      Minutes: { number: minutes },
      "From %": { number: Math.round(from / 10) / 10 },
      "To %": { number: Math.round(to / 10) / 10 },
      Device: { select: { name: DEVICE } },
      File: { rich_text: [{ text: { content: String(s.book || "").slice(0, 1900) } }] },
      Document: { rich_text: [{ text: { content: String(s.document || "") } }] },
      "Event ID": { rich_text: [{ text: { content: id } }] },
    },
  });

  // 4. Update the book.
  const book = await notion("GET", `/pages/${bookId}`);
  const shelf = book.properties.Shelf?.select?.name || "Want to read";
  const props = {};
  const startedAt = book.properties.Started?.date?.start;
  if (!startedAt || startedAt > localDate(start)) props.Started = { date: { start: localDate(start) } };
  if (to >= FINISHED_BP) {
    if (shelf !== "Read") props.Shelf = { select: { name: "Read" } };
    if (!book.properties["Date read"]?.date?.start || shelf !== "Read")
      props["Date read"] = { date: { start: localDate(end) } };
  } else if (shelf === "Want to read") {
    props.Shelf = { select: { name: "Currently reading" } };
  }
  if (Object.keys(props).length) await notion("PATCH", `/pages/${bookId}`, { properties: props });
  console.log(`Logged ${minutes} min, ${from / 100}% → ${to / 100}%; book updated: ${Object.keys(props).join(", ") || "nothing"}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!TOKEN) { console.error("NOTION_TOKEN is not set"); process.exit(1); }
  const session = JSON.parse(process.env.SESSION || "{}");
  handle(session).catch((e) => { console.error(e.message); process.exit(1); });
}
