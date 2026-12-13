// Sets each book's Genre in Notion to the reviewed genre in data/genres.json.
// Run once from the "Apply reviewed genres" workflow.
import fs from "node:fs";
import { notion } from "./reading-session.mjs";

const map = JSON.parse(fs.readFileSync("data/genres.json", "utf8"));
let changed = 0, same = 0, failed = 0;
for (const [id, { title, genre }] of Object.entries(map)) {
  try {
    const page = await notion("GET", `/pages/${id}`);
    const now = (page.properties.Genre?.multi_select || []).map((o) => o.name);
    if (now.length === 1 && now[0] === genre) { same++; continue; }
    await notion("PATCH", `/pages/${id}`, { properties: { Genre: { multi_select: [{ name: genre }] } } });
    changed++;
    console.log(`${title}: ${now.join(", ") || "—"} → ${genre}`);
  } catch (e) {
    failed++;
    console.warn(`${title}: ${e.message}`);
  }
}
console.log(`Changed ${changed}, already right ${same}, failed ${failed}`);
if (failed) process.exit(1);
