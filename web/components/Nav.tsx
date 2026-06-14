"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ConnectButton } from "./ConnectButton";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { href: "/", label: "Overview" },
  { href: "/dashboard", label: "Dashboard" },
  { href: "/debate", label: "Debate" },
  { href: "/leaderboard", label: "Leaderboard" },
  { href: "/verifiers", label: "Verifiers" },
  { href: "/proof", label: "Proof" },
];

export function Nav() {
  const pathname = usePathname();

  return (
    <nav className="sticky top-0 z-50 border-b border-[#1a2332] bg-[#070a0f]/95 backdrop-blur-xl">
      <div className="max-w-7xl mx-auto px-6 h-12 flex items-center justify-between gap-6">
        <div className="flex items-center gap-8">
          <Link href="/" className="flex items-center gap-2.5">
            {/* Terminal-style monogram */}
            <span className="text-[10px] font-mono font-semibold text-black bg-amber-500 px-1.5 py-0.5 rounded tracking-wider">
              NX
            </span>
            <span className="text-sm font-semibold text-[#e2e8f0] tracking-[0.05em]">
              NEXUS
            </span>
            <span className="text-[10px] text-[#334155] font-mono hidden sm:block">
              mantle-sepolia
            </span>
          </Link>

          <div className="hidden md:flex items-center gap-0.5">
            {NAV_ITEMS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "px-3 py-1.5 rounded-md text-xs font-medium tracking-wide transition-all",
                  pathname === item.href
                    ? "text-amber-400 bg-amber-500/8"
                    : "text-[#64748b] hover:text-[#94a3b8] hover:bg-white/[0.04]"
                )}
              >
                {item.label}
              </Link>
            ))}
          </div>
        </div>

        <ConnectButton />
      </div>
    </nav>
  );
}
