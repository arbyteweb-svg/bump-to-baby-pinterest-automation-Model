import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const cfg = JSON.parse(fs.readFileSync("config.json", "utf8"));
const key = process.env.GEMINI_API_KEY;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const months = fs.readdirSync("plans").filter(f => /^\d{4}-\d{2}\.json$/.test(f)).map(f => f.slice(0, 7)).sort();
const targets = process.env.PLAN_MONTH ? [process.env.PLAN_MONTH] : months;
if (!targets.length) { console.error("No plan found. Run the plan workflow first."); process.exit(1); }

// Keep the repo small: only keep image folders for the latest three plan months
const keepFrom = months[Math.max(0, months.length - 3)];
for (const d of fs.existsSync("images") ? fs.readdirSync("images") : []) {
  if (/^\d{4}-\d{2}$/.test(d) && d < keepFrom) fs.rmSync(`images/${d}`, { recursive: true, force: true });
}

async function pollinations(prompt, seed) {
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=768&height=1152&seed=${seed}&model=flux&nologo=true`;
  const r = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!r.ok || !(r.headers.get("content-type") || "").startsWith("image/")) throw new Error(`Pollinations ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length < 5000) throw new Error("Image too small");
  return b;
}

async function gemini(prompt) {
  if (!key) throw new Error("No Gemini key for fallback");
  const model = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["IMAGE"] } }),
    signal: AbortSignal.timeout(120000)
  });
  if (!r.ok) throw new Error(`Gemini image ${r.status}`);
  const j = await r.json();
  const part = j.candidates?.[0]?.content?.parts?.find(p => p.inlineData);
  if (!part) throw new Error("Gemini returned no image");
  return Buffer.from(part.inlineData.data, "base64");
}

function commit(msg) {
  try {
    execSync(`git add images && (git diff --cached --quiet || git commit -m "${msg}") && git pull --rebase -q && git push -q`, { stdio: "inherit" });
  } catch (e) { console.error("Commit step failed:", e.message); }
}

let made = 0, failed = 0, sinceCommit = 0;
for (const ym of targets) {
  const plan = JSON.parse(fs.readFileSync(`plans/${ym}.json`, "utf8"));
  const dir = `images/${ym}`;
  fs.mkdirSync(dir, { recursive: true });
  for (const [i, p] of plan.pins.entries()) {
    const out = path.join(dir, `${p.id}.jpg`);
    if (fs.existsSync(out)) continue;
    const prompt = `${p.imagePrompt || `${p.keyword || p.title}, pregnancy and newborn theme`}. ${cfg.imageStyle}`;
    let buf = null;
    for (let a = 1; a <= 3 && !buf; a++) {
      try { buf = await pollinations(prompt, i + a); }
      catch (e) {
        try { buf = await gemini(prompt); }
        catch (e2) { console.error(`${p.id} attempt ${a}: ${e.message} / ${e2.message}`); await sleep(5000 * a); }
      }
    }
    if (buf) { fs.writeFileSync(out, buf); made++; sinceCommit++; } else failed++;
    console.log(`${ym}: ${made} made, ${failed} failed`);
    if (sinceCommit >= 40) { commit(`Add pin images for ${ym}`); sinceCommit = 0; }
    await sleep(cfg.imageDelayMs);
  }
  commit(`Add pin images for ${ym}`); sinceCommit = 0;
}
console.log(`Done: ${made} new images, ${failed} failed. Re-run to retry any that failed.`);
if (failed && !made) process.exit(1);
