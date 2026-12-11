import fs from "node:fs";

const cfg = JSON.parse(fs.readFileSync("config.json", "utf8"));
const key = process.env.GEMINI_API_KEY;
if (!key) { console.error("Missing GEMINI_API_KEY secret"); process.exit(1); }
const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

const now = new Date();
const cur = now.toISOString().slice(0, 7);
const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
// Plan the rest of this month if it has no plan yet (before the 25th), otherwise plan next month
const ym = process.env.PLAN_MONTH || (!fs.existsSync(`plans/${cur}.json`) && now.getUTCDate() < 25 ? cur : next);
const [Y, M] = ym.split("-").map(Number);
const daysInMonth = new Date(Date.UTC(Y, M, 0)).getUTCDate();
const startDay = ym === cur ? now.getUTCDate() + 1 : 1; // current month starts tomorrow
const days = daysInMonth - startDay + 1;
if (days < 1) { console.error("No days left in this month to plan"); process.exit(1); }
const perDay = cfg.newPerDay, total = perDay * days;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const RULES = {
  icons: "4 to 6 short items (2-4 words each), a checklist",
  tiles: "exactly 9 short items (max 5 words each)",
  banner: "exactly 6 product or object names (1-3 words each)",
  steps: "exactly 5 short steps (max 6 words each)",
  cards: "exactly 4 short tips (max 6 words each)",
  photo: "no items; provide a detailed imagePrompt for a soft, realistic photo in blush pink and sage green"
};
const COUNT = { icons: [4, 6], tiles: [9, 9], banner: [6, 6], steps: [5, 5], cards: [4, 4], photo: [0, 0] };

async function ask(prompt) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.95 }
      })
    });
    if (r.status === 429 || r.status >= 500) { await sleep(30000 * attempt); continue; }
    if (!r.ok) throw new Error(`Gemini ${r.status}: ${await r.text()}`);
    const j = await r.json();
    return JSON.parse(j.candidates[0].content.parts[0].text);
  }
  throw new Error("Gemini kept failing, try again later");
}

function prompt(n, used, topic) {
  return `You write Pinterest pins for this brand: ${cfg.brand}
Create ${n} NEW, different pins. Focus topic: ${topic}.
Return ONLY a JSON array. Each object has:
- board: one of ${JSON.stringify(cfg.boards)}
- template: one of ${JSON.stringify(Object.keys(RULES))}
- title: the text printed on the pin image (max 8 words)
- items: array of strings. Rules by template: ${JSON.stringify(RULES)}
- pinTitle: SEO pin title, max 90 characters, keyword first
- description: SEO description, 250-400 characters, natural keywords, ends with a call to read more
- keyword: the main search keyword
- imagePrompt: ALWAYS required. A vivid 25-40 word description of a soft, realistic flat-lay photo or gentle watercolour illustration that fits this pin's topic, blush pink and sage green palette, with no text or letters in the image
Mix templates. Be accurate, reassuring, and never give medical dosing. Do not repeat or closely copy these titles: ${JSON.stringify(used.slice(-120))}`;
}

const ok = p => p && cfg.boards.includes(p.board) && RULES[p.template] && p.title && p.pinTitle && p.description && p.imagePrompt &&
  Array.isArray(p.items) && p.items.length >= COUNT[p.template][0] && p.items.length <= COUNT[p.template][1];

const old = fs.existsSync("plans")
  ? fs.readdirSync("plans").filter(f => /^\d{4}-\d{2}\.json$/.test(f) && f !== `${ym}.json`)
      .flatMap(f => JSON.parse(fs.readFileSync("plans/" + f, "utf8")).pins.map(p => p.title))
  : [];
const pins = [], seen = new Set(old.map(t => t.toLowerCase()));
let guard = 0;
while (pins.length < total && guard++ < 200) {
  const n = Math.min(cfg.batchSize, total - pins.length);
  const topic = cfg.topics[guard % cfg.topics.length];
  try {
    const batch = await ask(prompt(n, [...old, ...pins.map(p => p.title)], topic));
    for (const p of batch) {
      const k = p.title?.toLowerCase();
      if (ok(p) && !seen.has(k) && pins.length < total) { seen.add(k); pins.push(p); }
    }
    console.log(`${pins.length}/${total} pins`);
  } catch (e) { console.error(e.message); }
  await sleep(cfg.delayMs);
}
if (!pins.length) { console.error("No pins generated"); process.exit(1); }

const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
pins.forEach((p, i) => {
  const day = startDay + Math.floor(i / perDay), slot = i % perDay;
  p.id = `${ym}-${String(i + 1).padStart(4, "0")}`;
  p.date = `${ym}-${String(day).padStart(2, "0")}`;
  p.time = hhmm(360 + Math.floor(slot * (960 / perDay)));
  p.link = cfg.site;
  p.status = "pending";
});

// Repins: reuse older pins (this month and last) on a different board
let pool = [...pins];
const prevD = new Date(Date.UTC(Y, M - 2, 1)).toISOString().slice(0, 7);
if (fs.existsSync(`plans/${prevD}.json`)) pool = [...JSON.parse(fs.readFileSync(`plans/${prevD}.json`, "utf8")).pins, ...pool];
const repins = [];
let c = 0;
for (let d = startDay; d <= daysInMonth; d++) {
  const cutoff = new Date(Date.UTC(Y, M - 1, d - 3)).toISOString().slice(0, 10);
  const cand = pool.filter(p => p.date <= cutoff);
  if (!cand.length) continue;
  for (let r = 0; r < cfg.repinsPerDay; r++) {
    const src = cand[c++ % cand.length];
    const others = cfg.boards.filter(b => b !== src.board);
    repins.push({
      id: `${ym}-R${String(repins.length + 1).padStart(4, "0")}`,
      sourceId: src.id,
      board: others[c % others.length],
      date: `${ym}-${String(d).padStart(2, "0")}`,
      time: hhmm(420 + r * 180),
      status: "pending"
    });
  }
}

fs.mkdirSync("plans", { recursive: true });
fs.writeFileSync(`plans/${ym}.json`, JSON.stringify({ month: ym, pins, repins }, null, 2));
console.log(`Wrote plans/${ym}.json: ${pins.length} new pins, ${repins.length} repins`);
