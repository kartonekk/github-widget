import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Live download counter — Modrinth + CurseForge",
  description: "A live, animated total of Modrinth and CurseForge downloads, with confetti at a milestone.",
};

export default function CounterLayout({ children }: { children: React.ReactNode }) {
  return children;
}
