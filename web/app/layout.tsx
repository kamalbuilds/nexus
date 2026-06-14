import type { Metadata } from "next";
import { Providers } from "@/components/Providers";
import { Nav } from "@/components/Nav";
import "../styles/globals.css";

export const metadata: Metadata = {
  title: "NEXUS | Verifiable Multi-Oracle Trading on Mantle",
  description:
    "Multi-agent AI trading with ERC-8004 reputation, commit-reveal provenance, and attribution-weighted signal fusion on Mantle Network.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="bg-[#070a0f] text-[#e2e8f0] min-h-screen antialiased">
        <Providers>
          <Nav />
          <main>{children}</main>
        </Providers>
      </body>
    </html>
  );
}
