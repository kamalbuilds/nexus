import { SignalPanel } from "@/components/SignalPanel";
import { DecisionFeed } from "@/components/DecisionFeed";
import { AgentIdentityCard } from "@/components/AgentIdentityCard";
import { ConvictionMeter } from "@/components/ConvictionMeter";
import { PnLPanel } from "@/components/PnLPanel";
import Link from "next/link";

export default function OverviewPage() {
  return (
    <div className="max-w-7xl mx-auto px-6 py-10">
      {/* Header */}
      <div className="mb-10">
        <div className="flex items-baseline gap-4 mb-3">
          <h1 className="text-6xl font-semibold tracking-tight text-[#e2e8f0] leading-none">
            NEXUS
          </h1>
          <span className="text-sm font-mono text-amber-500 tracking-wider">
            v1
          </span>
        </div>
        <p className="text-[#64748b] max-w-xl text-sm leading-relaxed">
          Verifiable multi-oracle signal fusion on Mantle. Every decision
          cryptographically anchored before execution. Every reputation score
          backed by objective on-chain outcomes.
        </p>
        <div className="flex items-center gap-4 mt-4 text-[10px] font-mono text-[#334155]">
          <span>chain 5003</span>
          <span className="text-[#1a2332]">|</span>
          <span>ERC-8004 reputation</span>
          <span className="text-[#1a2332]">|</span>
          <span>commit-reveal provenance</span>
        </div>
      </div>

      {/* 3-column grid: signal + conviction + identity */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-5">
        <SignalPanel />
        <ConvictionMeter />
        <AgentIdentityCard />
      </div>

      {/* 2-column: decision feed + PnL */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        <div className="lg:col-span-3">
          <DecisionFeed />
        </div>
        <div className="lg:col-span-2">
          <PnLPanel />
        </div>
      </div>

      {/* Footer */}
      <div className="mt-10 pt-5 border-t border-[#1a2332] flex flex-wrap gap-5 text-[11px] font-mono text-[#334155]">
        <a
          href="https://explorer.sepolia.mantle.xyz"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-[#64748b] transition-colors"
        >
          Mantle Sepolia Explorer
        </a>
        <span className="text-[#1a2332]">|</span>
        <a
          href="https://eips.ethereum.org/EIPS/eip-8004"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-[#64748b] transition-colors"
        >
          ERC-8004 Spec
        </a>
        <span className="text-[#1a2332]">|</span>
        <Link href="/verifiers" className="hover:text-amber-500 transition-colors">
          Verifier Swarm
        </Link>
        <span className="text-[#1a2332]">|</span>
        <Link href="/proof" className="hover:text-[#64748b] transition-colors">
          Proof Explorer
        </Link>
      </div>
    </div>
  );
}
