import fs from "node:fs";
import { chromium } from "playwright";

const tpl = fs.readFileSync(new URL("./pin-template.html", import.meta.url), "utf8");

// Opens one browser, hands you render(pin) -> JPEG buffer (1000x1500), then closes it.
export async function withRenderer(fn) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 1500 } });
    await page.setContent(tpl, { waitUntil: "networkidle" });
    const render = async pin => {
      await page.evaluate(p => window.drawPin(p), pin);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => [...document.images].every(i => i.complete));
      return page.screenshot({ type: "jpeg", quality: 88, clip: { x: 0, y: 0, width: 1000, height: 1500 } });
    };
    return await fn(render);
  } finally {
    await browser.close();
  }
}

export function imageFor(ym, id) {
  const f = `images/${ym}/${id}.jpg`;
  if (!fs.existsSync(f)) return "";
  const b = fs.readFileSync(f);
  const mime = b[0] === 0x89 ? "image/png" : b[0] === 0xff ? "image/jpeg" : "image/webp";
  return `data:${mime};base64,${b.toString("base64")}`;
}
