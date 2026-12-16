// CurseForge download counts, scraped by .github/workflows/scrape-curseforge.yml
// (see scripts/scrape-curseforge.mjs). The workflow uploads the result as an
// asset of one fixed GitHub release (tag `curseforge-data`), replacing it each
// run. No commits are made, so main stays clean and Vercel never redeploys for
// new numbers. This module reads that asset at request time.
//
// Where it reads from, first that answers wins:
//   1. CURSEFORGE_DATA_URL, if set (any URL serving the same JSON shape)
//   2. the release asset of AUTHOR_CONFIG.dataRepo
// and on top of that:
//   - results are cached in memory for CURSEFORGE_DATA_TTL seconds (default 300)
//   - if every source fails, the last good copy is kept
//   - the copy bundled with the build (data/curseforge-downloads.json) is the
//     floor, and per project the newest `updatedAt` wins

import bundled from "@/data/curseforge-downloads.json";
import { AUTHOR_CONFIG } from "./projects.config";

export interface ScrapedCurseForgeProject {
  slug: string;
  category: string;
  downloads: number;
  updatedAt: string;
}

type DataFile = Record<string, ScrapedCurseForgeProject>;

export const CURSEFORGE_RELEASE_TAG = "curseforge-data";
const ASSET = "curseforge-downloads.json";

function sources(): string[] {
  const list = [
    process.env.CURSEFORGE_DATA_URL,
    `https://github.com/${AUTHOR_CONFIG.dataRepo}/releases/download/${CURSEFORGE_RELEASE_TAG}/${ASSET}`,
  ];
  return list.filter((u): u is string => !!u);
}

const TTL_MS = (Number(process.env.CURSEFORGE_DATA_TTL) || 300) * 1000;

let cache: { at: number; data: DataFile } | null = null;
let lastGood: DataFile | null = null;
let inFlight: Promise<DataFile> | null = null;

function isDataFile(x: unknown): x is DataFile {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  return Object.values(x).every(
    (e) => e && typeof e === "object" && typeof (e as ScrapedCurseForgeProject).downloads === "number"
  );
}

// newest entry per project wins
function merge(a: DataFile, b: DataFile): DataFile {
  const out: DataFile = { ...a };
  for (const [key, entry] of Object.entries(b)) {
    const cur = out[key];
    if (!cur || Date.parse(entry.updatedAt) > Date.parse(cur.updatedAt)) out[key] = entry;
  }
  return out;
}

async function fetchRemote(): Promise<DataFile | null> {
  for (const url of sources()) {
    try {
      const res = await fetch(url, { cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      const json: unknown = await res.json();
      if (isDataFile(json)) return json;
    } catch {
      // try the next source
    }
  }
  return null;
}

async function load(): Promise<DataFile> {
  const remote = await fetchRemote();
  if (remote) lastGood = lastGood ? merge(lastGood, remote) : remote;
  return lastGood ? merge(bundled as DataFile, lastGood) : (bundled as DataFile);
}

async function getData(): Promise<DataFile> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data;
  inFlight ??= load().finally(() => (inFlight = null));
  const data = await inFlight;
  cache = { at: Date.now(), data };
  return data;
}

export async function getKnownCurseForgeProject(
  slug: string,
  category = "mc-mods"
): Promise<ScrapedCurseForgeProject | null> {
  return (await getData())[`${category}/${slug}`] ?? null;
}

export async function getAllKnownCurseForgeProjects(): Promise<ScrapedCurseForgeProject[]> {
  return Object.values(await getData());
}
