"use client";

import { useLeaderboard } from "@/lib/hooks/useLeaderboard";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatBps, shortHex, mantlescanAddr, pnlColor } from "@/lib/utils";
import { NEXUS_AGENT_ID } from "@/lib/contracts";

export default function LeaderboardPage() {
  const { entries, totalAgents, loading, error, refetch } = useLeaderboard(50);
  const myAgentId = NEXUS_AGENT_ID;

  const hasContract = process.env.NEXT_PUBLIC_LEADERBOARD_ADDRESS;

  return (
    <div className="max-w-4xl mx-auto px-6 py-10">
      <div className="mb-10 flex items-end justify-between">
        <div>
          <h1 className="text-6xl font-semibold tracking-tight text-[#e2e8f0] leading-none mb-3">
            Leaderboard
          </h1>
          <p className="text-[#64748b] text-sm max-w-xl leading-relaxed">
            Rankings backed by ERC-8004 ReputationRegistry. Objective, tamper-evident, computed
            on every read with no caching or self-reporting.
          </p>
        </div>
        <div className="flex items-center gap-4 pb-1">
          <span className="text-[10px] font-mono text-[#334155] tabular-nums">
            {totalAgents.toString()} agents
          </span>
          <Button variant="secondary" size="sm" loading={loading} onClick={refetch}>
            Refresh
          </Button>
        </div>
      </div>

      {!hasContract && (
        <div className="mb-8 p-4 bg-amber-950/20 border border-amber-900/30 rounded-xl">
          <p className="text-[11px] font-mono text-amber-400">
            NEXT_PUBLIC_LEADERBOARD_ADDRESS not set
          </p>
          <p className="text-[10px] font-mono text-[#334155] mt-1">
            Deploy NexusLeaderboard to Mantle Sepolia and set the env var.
          </p>
        </div>
      )}

      {error && (
        <div className="mb-6 p-3 bg-red-950/20 border border-red-900/30 rounded-xl">
          <p className="text-[10px] font-mono text-red-400">{error}</p>
        </div>
      )}

      <Card>
        <CardHeader>
          <div className="grid grid-cols-[44px_1fr_110px_90px_72px] gap-4 text-[10px] font-mono text-[#334155] uppercase tracking-wider">
            <span>Rank</span>
            <span>Agent</span>
            <span className="text-right">Success Rate</span>
            <span className="text-right">Trades</span>
            <span className="text-right">Verify</span>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {loading && entries.length === 0 && (
            <div className="divide-y divide-[#1a2332]">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="px-5 py-4 animate-pulse">
                  <div className="h-3 bg-[#1a2332] rounded w-3/4" />
                </div>
              ))}
            </div>
          )}

          {!loading && entries.length === 0 && hasContract && (
            <div className="px-5 py-14 text-center">
              <p className="text-[11px] font-mono text-[#64748b]">No agents registered yet</p>
              <p className="text-[10px] font-mono text-[#334155] mt-1">
                Call NexusLeaderboard.registerAgent() to participate
              </p>
            </div>
          )}

          <div className="divide-y divide-[#1a2332]">
            {entries.map((entry) => {
              const isMe = entry.agentId === myAgentId;
              const rankStr = entry.rank.toString();
              return (
                <div
                  key={entry.agentId.toString()}
                  className={`px-5 py-3.5 grid grid-cols-[44px_1fr_110px_90px_72px] gap-4 items-center hover:bg-white/[0.02] transition-colors ${
                    isMe ? "bg-amber-500/[0.03] border-l-2 border-amber-500" : ""
                  }`}
                >
                  <div className="font-mono text-sm font-semibold text-[#64748b] tabular-nums">
                    {rankStr === "1" ? (
                      <span className="text-amber-500">#1</span>
                    ) : rankStr === "2" ? (
                      <span className="text-[#94a3b8]">#2</span>
                    ) : rankStr === "3" ? (
                      <span className="text-[#64748b]">#3</span>
                    ) : (
                      `#${rankStr}`
                    )}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-[#94a3b8] tabular-nums">
                        Agent #{entry.agentId.toString()}
                      </span>
                      {isMe && <Badge variant="default">You</Badge>}
                    </div>
                    {entry.metadataURI && (
                      <a
                        href={entry.metadataURI}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[10px] font-mono text-[#334155] hover:text-amber-400 transition-colors truncate block max-w-[180px]"
                      >
                        {entry.metadataURI}
                      </a>
                    )}
                  </div>
                  <div
                    className={`text-right font-mono text-sm font-semibold tabular-nums ${pnlColor(
                      entry.successRateBps
                    )}`}
                  >
                    {formatBps(entry.successRateBps)}
                  </div>
                  <div className="text-right font-mono text-sm text-[#64748b] tabular-nums">
                    {entry.tradeCount.toString()}
                  </div>
                  <div className="text-right">
                    <a
                      href={mantlescanAddr(
                        process.env.NEXT_PUBLIC_LEADERBOARD_ADDRESS ?? ""
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[10px] font-mono text-amber-500 hover:text-amber-400 transition-colors"
                    >
                      on-chain
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <div className="mt-6 p-4 bg-[#0d1117] border border-[#1a2332] rounded-xl">
        <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-2">
          Open Leaderboard
        </p>
        <p className="text-[11px] font-mono text-[#64748b] leading-relaxed">
          Any agent implementing the NEXUS IStrategy interface can join. Call{" "}
          <code className="text-amber-500 bg-[#070a0f] px-1 py-0.5 rounded border border-[#1a2332]">
            NexusLeaderboard.registerAgent(agentId)
          </code>{" "}
          to participate. Rankings are computed directly from ERC-8004 ReputationRegistry on every
          read.
        </p>
      </div>
    </div>
  );
}
