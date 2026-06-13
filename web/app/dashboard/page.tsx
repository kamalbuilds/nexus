import { SignalPanel } from "@/components/SignalPanel";
import { DecisionFeed } from "@/components/DecisionFeed";
import { ConvictionMeter } from "@/components/ConvictionMeter";
import { PnLPanel } from "@/components/PnLPanel";
import { AgentIdentityCard } from "@/components/AgentIdentityCard";

export default function DashboardPage() {
  return (
    <div className="max-w-7xl mx-auto px-6 py-8">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-100">Agent Dashboard</h1>
        <p className="text-sm text-gray-500 mt-1">
          Live on-chain reads from Mantle Sepolia — auto-refreshing every 15-30s
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-4 gap-6">
        {/* Left column: signal + conviction */}
        <div className="xl:col-span-1 space-y-6">
          <SignalPanel />
          <ConvictionMeter />
        </div>

        {/* Center: decision feed */}
        <div className="xl:col-span-2">
          <DecisionFeed />
        </div>

        {/* Right column: identity + PnL */}
        <div className="xl:col-span-1 space-y-6">
          <AgentIdentityCard />
          <PnLPanel />
        </div>
      </div>
    </div>
  );
}
