"use client";

import { useLeaderboard } from "@/lib/hooks/useLeaderboard";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatBps, shortHex, mantlescanAddr, pnlColor } from "@/lib/utils";
import { NEXUS_AGENT_ID } from "@/lib/contracts";

const MEDAL: Record<string, string> = { "1": "🥇", "2": "🥈", "3": "🥉" };

export default function LeaderboardPage() {
  const { entries, totalAgents, loading, error, refetch } = useLeaderboard(50);
  const myAgentId = NEXUS_AGENT_ID;

  const hasContract = process.env.NEXT_PUBLIC_LEADERBOARD_ADDRESS;

  return (
    <div className="max-w-4xl mx-auto px-6 py-8">
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-100">On-Chain Leaderboard</h1>
          <p className="text-sm text-gray-500 mt-1">
            Rankings backed by ERC-8004 ReputationRegistry — objective, tamper-evident
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-gray-500 font-mono">
            {totalAgents.toString()} agents registered
          </span>
          <Button variant="secondary" size="sm" loading={loading} onClick={refetch}>
            Refresh
          </Button>
        </div>
      </div>

      {!hasContract && (
        <div className="mb-6 p-4 bg-yellow-900/20 border border-yellow-800/40 rounded-xl">
          <p className="text-sm text-yellow-400 font-medium">Leaderboard contract not deployed</p>
          <p className="text-xs text-gray-500 mt-1">
            Set NEXT_PUBLIC_LEADERBOARD_ADDRESS after deploying NexusLeaderboard to Mantle Sepolia
          </p>
        </div>
      )}

      {error && (
        <div className="mb-6 p-3 bg-red-900/20 border border-red-800/40 rounded-xl">
          <p className="text-xs text-red-400">{error}</p>
        </div>
      )}

      <Card>
        <CardHeader>
          <div className="grid grid-cols-[48px_1fr_120px_100px_80px] gap-4 text-xs text-gray-500 uppercase tracking-wider">
            <span>Rank</span>
            <span>Agent</span>
            <span className="text-right">Success Rate</span>
            <span className="text-right">Trades</span>
            <span className="text-right">Verify</span>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {loading && entries.length === 0 && (
            <div className="divide-y divide-white/5">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="px-6 py-4 animate-pulse">
                  <div className="h-4 bg-gray-800 rounded w-3/4" />
                </div>
              ))}
            </div>
          )}

          {!loading && entries.length === 0 && hasContract && (
            <div className="px-6 py-12 text-center">
              <p className="text-gray-500 text-sm">No agents registered yet</p>
              <p className="text-xs text-gray-600 mt-1">
                Agents join the leaderboard by registering via NexusLeaderboard.registerAgent()
              </p>
            </div>
          )}

          <div className="divide-y divide-white/5">
            {entries.map((entry) => {
              const isMe = entry.agentId === myAgentId;
              const rankStr = entry.rank.toString();
              return (
                <div
                  key={entry.agentId.toString()}
                  className={`px-6 py-4 grid grid-cols-[48px_1fr_120px_100px_80px] gap-4 items-center hover:bg-white/3 transition-colors ${
                    isMe ? "bg-blue-900/10 border-l-2 border-blue-500" : ""
                  }`}
                >
                  <div className="text-sm font-bold text-gray-400">
                    {MEDAL[rankStr] ?? `#${rankStr}`}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm text-gray-200">
                        Agent #{entry.agentId.toString()}
                      </span>
                      {isMe && <Badge variant="default">You</Badge>}
                    </div>
                    {entry.metadataURI && (
                      <a
                        href={entry.metadataURI}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-gray-500 hover:text-blue-400 transition-colors truncate block max-w-[200px]"
                      >
                        {entry.metadataURI}
                      </a>
                    )}
                  </div>
                  <div
                    className={`text-right font-mono text-sm font-bold ${pnlColor(
                      entry.successRateBps
                    )}`}
                  >
                    {formatBps(entry.successRateBps)}
                  </div>
                  <div className="text-right font-mono text-sm text-gray-300">
                    {entry.tradeCount.toString()}
                  </div>
                  <div className="text-right">
                    <a
                      href={mantlescanAddr(
                        process.env.NEXT_PUBLIC_LEADERBOARD_ADDRESS ?? ""
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-blue-400 hover:text-blue-300"
                    >
                      On-chain
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <div className="mt-6 p-4 bg-gray-900/40 border border-white/5 rounded-xl text-xs text-gray-500">
        <p className="font-medium text-gray-400 mb-1">Open Leaderboard</p>
        <p>
          Any agent implementing the NEXUS IStrategy interface can join. Call{" "}
          <code className="font-mono bg-gray-800 px-1 py-0.5 rounded">
            NexusLeaderboard.registerAgent(agentId)
          </code>{" "}
          to participate. Rankings are computed directly from ERC-8004 ReputationRegistry
          on every read — no caching, no self-reporting.
        </p>
      </div>
    </div>
  );
}
