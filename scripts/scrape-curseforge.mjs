// Gets CurseForge download counts for every project in
// data/curseforge-projects.json and writes data/curseforge-downloads.json.
//
// Each project is tried against these sources in order; the first that
// answers wins:
//   1. the official CurseForge API — only when CURSEFORGE_API_KEY is set
//      (free key from https://console.curseforge.com). Exact and reliable.
//   2. the project page on curseforge.com, read with a real headless browser
//      (Cloudflare blocks plain HTTP requests there).
//   3. api.cfwidget.com, a public CurseForge mirror.
// A project that fails everywhere keeps its previous number.
//
// Run manually: node scripts/scrape-curseforge.mjs
// Run on a schedule via .github/workflows/scrape-curseforge.yml.

import { chromium } from "playwright";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECTS_PATH = path.join(__dirname, "..", "data", "curseforge-projects.json");
const OUTPUT_PATH = path.join(__dirname, "..", "data", "curseforge-downloads.json");
const DEBUG_DIR = path.join(__dirname, "..", "scrape-debug");

const API_KEY = process.env.CURSEFORGE_API_KEY?.trim();
const MINECRAFT = 432;
// CurseForge "class" ids for the URL categories
const CLASS_IDS = { "mc-mods": 6, "texture-packs": 12, modpacks: 4471, worlds: 17, customization: 4546, "data-packs": 6945, shaders: 6552, "bukkit-plugins": 5 };

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const toNumber = (text) => {
  const n = Number(String(text).replace(/[^\d]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
};

async function fromApi({ slug, category }) {
  if (!API_KEY) return null;
  const params = new URLSearchParams({ gameId: String(MINECRAFT), slug });
  if (CLASS_IDS[category]) params.set("classId", String(CLASS_IDS[category]));
  const res = await fetch(`https://api.curseforge.com/v1/mods/search?${params}`, {
    headers: { "x-api-key": API_KEY, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`API ${res.status}`);
  const { data } = await res.json();
  const mod = data?.find((m) => m.slug === slug) ?? data?.[0];
  return typeof mod?.downloadCount === "number" ? mod.downloadCount : null;
}

async function fromPage(page, { slug, category }) {
  const url = `https://www.curseforge.com/minecraft/${category}/${slug}`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
  // Cloudflare's "Just a moment…" check can sit in front of the page for a
  // few seconds, so wait for the stat to appear instead of reading at once.
  try {
    await page.waitForFunction(
      () => /downloads/i.test(document.body?.innerText ?? "") && !/just a moment/i.test(document.title),
      null,
      { timeout: 30000 }
    );
  } catch {
    // fall through and try to read whatever is there
  }
  const text = await page.evaluate(() => {
    // the stats list: <dt>Downloads</dt><dd>12,345</dd>
    const dt = [...document.querySelectorAll("dt")].find((el) => /^\s*downloads\s*$/i.test(el.textContent ?? ""));
    if (dt?.nextElementSibling) return dt.nextElementSibling.textContent;
    // any element labelled "Downloads" followed by a number
    const m = (document.body?.innerText ?? "").match(/downloads\s*[:\n]?\s*([\d.,\s]{1,20}\d)/i);
    return m?.[1] ?? null;
  });
  const n = text ? toNumber(text) : null;
  if (n === null) {
    await mkdir(DEBUG_DIR, { recursive: true });
    await page.screenshot({ path: path.join(DEBUG_DIR, `${category}-${slug}.png`), fullPage: true }).catch(() => {});
  }
  return n;
}

async function fromCfWidget({ slug, category }) {
  const res = await fetch(`https://api.cfwidget.com/minecraft/${category}/${slug}`, {
    headers: { Accept: "application/json" },
  });
  if (res.status !== 200) return null; // 202 = queued on their side
  const data = await res.json();
  return typeof data?.downloads?.total === "number" ? data.downloads.total : null;
}

async function loadExisting() {
  try {
    return JSON.parse(await readFile(OUTPUT_PATH, "utf8"));
  } catch {
    return {};
  }
}

async function main() {
  const projects = JSON.parse(await readFile(PROJECTS_PATH, "utf8"));
  const results = { ...(await loadExisting()) };
  console.log(API_KEY ? "CurseForge API key found" : "no CURSEFORGE_API_KEY — using the page and cfwidget");

  let browser = null;
  let page = null;
  const getPage = async () => {
    if (!page) {
      browser = await chromium.launch({ headless: true, args: ["--disable-blink-features=AutomationControlled"] });
      const context = await browser.newContext({ userAgent: USER_AGENT, locale: "en-US", viewport: { width: 1366, height: 900 } });
      page = await context.newPage();
    }
    return page;
  };

  let failures = 0;
  for (const project of projects) {
    const key = `${project.category}/${project.slug}`;
    const attempts = [
      ["api", () => fromApi(project)],
      ["page", async () => fromPage(await getPage(), project)],
      ["cfwidget", () => fromCfWidget(project)],
    ];
    let done = false;
    for (const [source, attempt] of attempts) {
      try {
        const downloads = await attempt();
        if (downloads === null) continue;
        const before = results[key]?.downloads;
        if (typeof before === "number" && downloads < before) {
          console.warn(`skip ${key} from ${source}: ${downloads} is lower than the saved ${before}`);
          continue; // counts only go up; a lower number means a stale source
        }
        results[key] = { ...project, downloads, updatedAt: new Date().toISOString(), source };
        console.log(`ok   ${key}: ${downloads} downloads (${source})`);
        done = true;
        break;
      } catch (err) {
        console.warn(`     ${key} via ${source}: ${err.message}`);
      }
    }
    if (!done) {
      failures++;
      console.error(`fail ${key}: no source answered, keeping the previous number`);
    }
  }

  await browser?.close();
  await writeFile(OUTPUT_PATH, JSON.stringify(results, null, 2) + "\n");
  console.log(`wrote ${OUTPUT_PATH} (${projects.length - failures}/${projects.length} updated)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
