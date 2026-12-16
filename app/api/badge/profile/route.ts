import { getAuthorStats } from "@/lib/stats";
import { renderProfileCard } from "@/lib/profile-card";
import { imageDataUri } from "@/lib/images";
import { errorBadge } from "@/lib/svg";
import { AUTHOR_CONFIG } from "@/lib/projects.config";

export const dynamic = "force-dynamic";

function svgResponse(body: string, cacheSeconds: number) {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": `public, max-age=0, s-maxage=${cacheSeconds}, stale-while-revalidate=86400`,
    },
  });
}

function formatMonth(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { month: "short", year: "numeric" });
}

// Profile card: total downloads with the Modrinth/CurseForge split, all
// config-driven (see lib/projects.config.ts) — no query params required.
export async function GET() {
  try {
    const stats = await getAuthorStats();

    const avatarDataUri = await imageDataUri(`https://github.com/${AUTHOR_CONFIG.githubUser}.png?size=96`, {
      width: 96,
      height: 96,
      format: "png",
    });

    const svg = renderProfileCard({
      name: AUTHOR_CONFIG.displayName,
      subtitle: `since ${formatMonth(stats.memberSince)}`,
      accent: AUTHOR_CONFIG.accent,
      avatarDataUri,
      totalDownloads: stats.totalDownloads,
      modrinthDownloads: stats.modrinthDownloads,
      curseforgeDownloads: stats.curseforgeDownloads,
      seed: AUTHOR_CONFIG.modrinthUser,
    });

    return svgResponse(svg, 1800);
  } catch {
    return svgResponse(errorBadge("unavailable"), 60);
  }
}
