import { SignalPanel } from "@/components/SignalPanel";
import { DecisionFeed } from "@/components/DecisionFeed";
import { ConvictionMeter } from "@/components/ConvictionMeter";
import { PnLPanel } from "@/components/PnLPanel";
import { AgentIdentityCard } from "@/components/AgentIdentityCard";

export default function DashboardPage() {
  return (
    <div className="max-w-7xl mx-auto px-6 py-10">
      <div className="mb-8">
        <h1 className="text-6xl font-semibold tracking-tight text-[#e2e8f0] leading-none mb-3">
          Dashboard
        </h1>
        <p className="text-[#64748b] text-sm leading-relaxed">
          Live on-chain reads from Mantle Sepolia. Auto-refreshes every 15-30s.
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-4 gap-5">
        {/* Left column: signal + conviction */}
        <div className="xl:col-span-1 space-y-5">
          <SignalPanel />
          <ConvictionMeter />
        </div>

        {/* Center: decision feed */}
        <div className="xl:col-span-2">
          <DecisionFeed />
        </div>

        {/* Right column: identity + PnL */}
        <div className="xl:col-span-1 space-y-5">
          <AgentIdentityCard />
          <PnLPanel />
        </div>
      </div>
    </div>
  );
}
