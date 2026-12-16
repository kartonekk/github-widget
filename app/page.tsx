import type { Metadata } from "next";
import LiveCounter from "@/components/LiveCounter";

export const metadata: Metadata = {
  title: "Live downloads — Modrinth + CurseForge",
  description: "A live, animated total of Modrinth and CurseForge downloads, with confetti at a milestone.",
};

export default function Home() {
  return <LiveCounter />;
}
