import type { Metadata } from "next";

// Badge previews and copy/paste snippets. Not linked from the homepage and
// kept out of search results — open /widgets directly.
export const metadata: Metadata = {
  title: "github-mc-widget — Modrinth & CurseForge download badges",
  robots: { index: false, follow: false },
};

export default function WidgetsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
