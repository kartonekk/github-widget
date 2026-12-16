// Browser-side download fetching for the live counter page (the homepage, components/LiveCounter.tsx).
// Everything here runs in the viewer's browser — no API route, no server work.
//
// - Modrinth: the public Modrinth API (CORS-enabled, no key).
// - CurseForge: curseforge.com itself blocks requests from other sites, so two
//   CORS-friendly sources are combined and the higher number wins per project
//   (download counts only go up):
//     1. this repo's `curseforge-data` release notes, which the scrape workflow
//        fills with the same JSON the badges use (read through the GitHub API,
//        at most every 5 minutes: it allows 60 requests an hour per visitor)
//     2. api.cfwidget.com, a public CurseForge mirror

export interface ModrinthTarget {
  kind: "user" | "project";
  name: string;
}

export interface CurseForgeTarget {
  category: string; // URL segment, e.g. "mc-mods", "texture-packs"
  slug: string;
}

export interface SourceResult {
  total: number;
  ratePerDay?: number; // rough downloads/day, used to tick the counter between updates
  error?: string;
}

const DAY = 86_400_000;

/** Accepts a Modrinth link (user or project page) or a bare username / project slug. */
export function parseModrinth(input: string): ModrinthTarget | null {
  const s = input.trim();
  if (!s) return null;
  const m = s.match(/modrinth\.com\/(user|mod|plugin|datapack|resourcepack|shader|modpack|project)\/([^/?#\s]+)/i);
  if (m) return { kind: m[1].toLowerCase() === "user" ? "user" : "project", name: decodeURIComponent(m[2]) };
  return { kind: "user", name: s.replace(/^@/, "") }; // bare name: tried as a user first, then a project
}

/** Accepts curseforge.com project links, one per line (or comma-separated). */
export function parseCurseForge(input: string): CurseForgeTarget[] {
  const out: CurseForgeTarget[] = [];
  const seen = new Set<string>();
  for (const m of input.matchAll(/curseforge\.com\/minecraft\/([a-z0-9-]+)\/([a-z0-9-]+)/gi)) {
    const t = { category: m[1].toLowerCase(), slug: m[2].toLowerCase() };
    const key = `${t.category}/${t.slug}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(t);
    }
  }
  return out;
}

const MR = "https://api.modrinth.com/v2";

// Modrinth is always asked fresh. cfwidget only refreshes every few hours, so
// those requests use the browser's normal HTTP cache and are answered locally
// for as long as cfwidget says its copy is fresh.
async function getJson(url: string, signal?: AbortSignal, fresh = false): Promise<{ status: number; data: unknown }> {
  const res = await fetch(url, { signal, cache: fresh ? "no-store" : "default" });
  const data = res.ok ? await res.json() : null;
  return { status: res.status, data };
}

interface MrProject {
  downloads: number;
  published?: string;
}

// Modrinth's public API has no per-day numbers, so the rate is each project's
// lifetime average (downloads / days since it was published).
function mrResult(projects: MrProject[]): SourceResult {
  let total = 0, ratePerDay = 0;
  for (const p of projects) {
    total += p.downloads || 0;
    const age = p.published ? (Date.now() - Date.parse(p.published)) / DAY : NaN;
    if (age > 1) ratePerDay += (p.downloads || 0) / age;
  }
  return { total, ratePerDay };
}

export async function fetchModrinthTotal(target: ModrinthTarget, signal?: AbortSignal): Promise<SourceResult> {
  const enc = encodeURIComponent(target.name);
  if (target.kind === "user") {
    const r = await getJson(`${MR}/user/${enc}/projects`, signal, true);
    if (r.status === 200) return mrResult(r.data as MrProject[]);
    if (r.status !== 404) throw new Error(`Modrinth error ${r.status}`);
    // not a user — fall through and try it as a project slug
  }
  const r = await getJson(`${MR}/project/${enc}`, signal, true);
  if (r.status === 200) return mrResult([r.data as MrProject]);
  if (r.status === 404) throw new Error(`"${target.name}" not found on Modrinth`);
  throw new Error(`Modrinth error ${r.status}`);
}

async function fetchCfWidget(t: CurseForgeTarget, signal?: AbortSignal): Promise<{ total: number; monthly: number } | null> {
  try {
    const r = await getJson(`https://api.cfwidget.com/minecraft/${t.category}/${t.slug}`, signal);
    // 202 = cfwidget hasn't seen this project yet and queued it; try again next tick
    if (r.status !== 200) return null;
    const d = (r.data as { downloads?: { total?: number; monthly?: number } })?.downloads;
    return typeof d?.total === "number" ? { total: d.total, monthly: d.monthly ?? 0 } : null;
  } catch {
    return null;
  }
}

type ReleaseData = Record<string, { downloads: number }>;
let release: { at: number; data: ReleaseData } | null = null;
let releaseInFlight: Promise<ReleaseData> | null = null;

async function loadRelease(repo: string): Promise<ReleaseData> {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/curseforge-data`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!res.ok) return release?.data ?? {};
    const body: string = (await res.json())?.body ?? "";
    const m = body.match(/```json\s*([\s\S]*?)```/);
    return m ? (JSON.parse(m[1]) as ReleaseData) : release?.data ?? {};
  } catch {
    return release?.data ?? {};
  }
}

async function fetchReleaseData(repo: string): Promise<ReleaseData> {
  if (release && Date.now() - release.at < 5 * 60_000) return release.data;
  releaseInFlight ??= loadRelease(repo).finally(() => (releaseInFlight = null));
  const data = await releaseInFlight;
  release = { at: Date.now(), data };
  return data;
}

export async function fetchCurseForgeTotal(
  targets: CurseForgeTarget[],
  dataRepo: string,
  signal?: AbortSignal
): Promise<SourceResult> {
  if (!targets.length) return { total: 0 };
  const [scraped, counts] = await Promise.all([
    fetchReleaseData(dataRepo),
    Promise.all(targets.map((t) => fetchCfWidget(t, signal))),
  ]);
  let total = 0, ratePerDay = 0;
  const missing: string[] = [];
  targets.forEach((t, i) => {
    const w = counts[i];
    const r = scraped[`${t.category}/${t.slug}`]?.downloads;
    const best = Math.max(w?.total ?? -1, typeof r === "number" ? r : -1);
    if (best < 0) missing.push(t.slug);
    else {
      total += best;
      ratePerDay += (w?.monthly ?? 0) / 30; // cfwidget gives last month's downloads
    }
  });
  const res: SourceResult = { total, ratePerDay };
  if (missing.length) res.error = `No CurseForge data yet for: ${missing.join(", ")}`;
  return res;
}
