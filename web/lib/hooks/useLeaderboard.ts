/**
 * useLeaderboard — reads NexusLeaderboard rankings from chain.
 * Augments each entry with ERC-8004 metadata URI from AgentIdentity.
 */
"use client";

import { useState, useEffect, useCallback } from "react";
import { sepoliaClient, withRpcRetry } from "../viem";
import {
  NEXUS_ADDRESSES,
  LEADERBOARD_ABI,
  AGENT_IDENTITY_ABI,
} from "../contracts";

export type LeaderboardEntry = {
  rank: bigint;
  agentId: bigint;
  successRateBps: bigint;
  tradeCount: bigint;
  metadataURI: string;
};

export function useLeaderboard(limit = 20) {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [totalAgents, setTotalAgents] = useState<bigint>(0n);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lbAddr = NEXUS_ADDRESSES.leaderboard;
  const idAddr = NEXUS_ADDRESSES.agentIdentity;
  const hasAddress = !!lbAddr;

  const fetch = useCallback(async () => {
    if (!hasAddress) return;
    setLoading(true);
    setError(null);

    try {
      const [total, rankings] = await withRpcRetry(() =>
        Promise.all([
          sepoliaClient.readContract({
            address: lbAddr,
            abi: LEADERBOARD_ABI,
            functionName: "getTotalAgents",
          }),
          sepoliaClient.readContract({
            address: lbAddr,
            abi: LEADERBOARD_ABI,
            functionName: "getRankings",
            args: [0n, BigInt(limit)],
          }),
        ])
      );

      setTotalAgents(total as bigint);

      // Fetch metadata URIs for each agent
      const rankArray = rankings as ReadonlyArray<{
        agentId: bigint;
        successRateBps: bigint;
        tradeCount: bigint;
        rank: bigint;
      }>;

      const enriched: LeaderboardEntry[] = await Promise.all(
        rankArray.map(async (r) => {
          let metadataURI = "";
          if (idAddr) {
            try {
              metadataURI = (await sepoliaClient.readContract({
                address: idAddr,
                abi: AGENT_IDENTITY_ABI,
                functionName: "getMetadataURI",
                args: [r.agentId],
              })) as string;
            } catch {
              // metadata fetch failure is non-fatal
            }
          }
          return {
            rank: r.rank,
            agentId: r.agentId,
            successRateBps: r.successRateBps,
            tradeCount: r.tradeCount,
            metadataURI,
          };
        })
      );

      setEntries(enriched);
    } catch (err) {
      console.error("[useLeaderboard] fetch failed:", err);
      setError(err instanceof Error ? err.message : "Failed to fetch leaderboard");
    } finally {
      setLoading(false);
    }
  }, [lbAddr, idAddr, limit, hasAddress]);

  useEffect(() => {
    fetch();
    const interval = setInterval(fetch, 30_000);
    return () => clearInterval(interval);
  }, [fetch]);

  return { entries, totalAgents, loading, error, refetch: fetch };
}
