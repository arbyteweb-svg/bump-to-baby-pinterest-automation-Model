import fs from "node:fs";
import { withRenderer, imageFor } from "./renderlib.mjs";

const months = fs.readdirSync("plans").filter(f => /^\d{4}-\d{2}\.json$/.test(f)).map(f => f.slice(0, 7)).sort();
const ym = process.env.PLAN_MONTH || months[months.length - 1];
if (!ym) { console.error("No plan found. Run the plan workflow first."); process.exit(1); }
const plan = JSON.parse(fs.readFileSync(`plans/${ym}.json`, "utf8"));

// One pin from each style, then fill up to 8
const picked = [], seen = new Set();
for (const p of plan.pins) if (!seen.has(p.template)) { seen.add(p.template); picked.push(p); }
for (const p of plan.pins) if (picked.length < 8 && !picked.includes(p)) picked.push(p);

fs.rmSync("previews", { recursive: true, force: true });
fs.mkdirSync("previews", { recursive: true });
await withRenderer(async render => {
  for (const p of picked) {
    const buf = await render({ ...p, imageSrc: imageFor(ym, p.id) });
    fs.writeFileSync(`previews/${p.template}-${p.id}.jpg`, buf);
    console.log("Rendered", p.id, p.template, p.imageSrc ? "" : "(no AI image yet)");
  }
});
