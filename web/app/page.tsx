import { SignalPanel } from "@/components/SignalPanel";
import { DecisionFeed } from "@/components/DecisionFeed";
import { AgentIdentityCard } from "@/components/AgentIdentityCard";
import { ConvictionMeter } from "@/components/ConvictionMeter";
import { PnLPanel } from "@/components/PnLPanel";

export default function OverviewPage() {
  return (
    <div className="max-w-7xl mx-auto px-6 py-8">
      {/* Header */}
      <div className="mb-10">
        <div className="flex items-center gap-3 mb-2">
          <h1 className="text-4xl font-bold bg-gradient-to-r from-blue-400 via-violet-400 to-cyan-400 bg-clip-text text-transparent">
            NEXUS
          </h1>
          <span className="px-2 py-0.5 text-xs font-mono bg-blue-500/10 text-blue-400 border border-blue-500/20 rounded-md">
            Track 1
          </span>
        </div>
        <p className="text-gray-400 max-w-2xl">
          Verifiable multi-oracle signal-fusion trading on Mantle. Every decision
          cryptographically anchored before execution. Every reputation score backed
          by objective on-chain outcomes.
        </p>
      </div>

      {/* 3-column grid: signal + conviction + identity */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
        <SignalPanel />
        <ConvictionMeter />
        <AgentIdentityCard />
      </div>

      {/* 2-column: decision feed + PnL */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-3">
          <DecisionFeed />
        </div>
        <div className="lg:col-span-2">
          <PnLPanel />
        </div>
      </div>

      {/* Footer links */}
      <div className="mt-10 pt-6 border-t border-white/5 flex flex-wrap gap-4 text-xs text-gray-500">
        <a
          href="https://explorer.sepolia.mantle.xyz"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-gray-300 transition-colors"
        >
          Mantle Sepolia Explorer
        </a>
        <span>·</span>
        <a
          href="https://eips.ethereum.org/EIPS/eip-8004"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-gray-300 transition-colors"
        >
          ERC-8004 Spec
        </a>
        <span>·</span>
        <span>Chain ID 5003 · MNT gas token</span>
      </div>
    </div>
  );
}
