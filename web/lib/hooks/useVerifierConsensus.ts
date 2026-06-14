/**
 * useVerifierConsensus — reads the live staked verifier-swarm consensus state from the
 * VerifierConsensus contract on Mantle Sepolia.
 *
 * Surfaces, all from real on-chain reads (no mocks):
 *   - swarm config (supermajority threshold, minVoters, minBond, slashBps)
 *   - the most recent verification rounds with per-verifier signed votes
 *   - settlement results (slashing) scanned from RoundSettled / VerifierSlashed events
 *
 * All getLogs are bounded from VERIFIER_DEPLOY_BLOCK (never block 0).
 */
"use client";

import { useEffect, useState, useCallback } from "react";
import { parseAbiItem } from "viem";
import { sepoliaClient, withRpcRetry } from "../viem";
import {
  NEXUS_ADDRESSES,
  VERIFIER_CONSENSUS_ABI,
  VERIFIER_DEPLOY_BLOCK,
  MAX_BLOCKS_PER_SCAN,
  ROUND_STATUS,
} from "../contracts";

export type VerifierVote = {
  verifierAgentId: bigint;
  verifier: `0x${string}`;
  approve: boolean;
  rationaleHash: `0x${string}`;
};

export type ConsensusRound = {
  roundId: bigint;
  tradeAgentId: bigint;
  commitHash: `0x${string}`;
  seq: bigint;
  openedAt: bigint;
  deadline: bigint;
  opener: `0x${string}`;
  approvals: number;
  rejections: number;
  status: string; // Open | Approved | Rejected | Settled
  settled: boolean;
  votes: VerifierVote[];
  realizedProfitable?: boolean;
  totalSlashed?: bigint;
};

export type SwarmConfig = {
  supermajorityBps: number;
  minVoters: number;
  minBondWei: bigint;
  slashBps: number;
  roundCount: bigint;
};

const SETTLED_TOPIC = parseAbiItem(
  "event RoundSettled(uint256 indexed roundId, bytes32 indexed commitHash, bool realizedProfitable, uint256 totalSlashed)"
);

export function useVerifierConsensus(maxRounds = 6) {
  const [config, setConfig] = useState<SwarmConfig | null>(null);
  const [rounds, setRounds] = useState<ConsensusRound[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFetched, setLastFetched] = useState(0);

  const addr = NEXUS_ADDRESSES.verifierConsensus;
  const hasAddress = !!addr;

  const fetchData = useCallback(async () => {
    if (!hasAddress || !addr) return;
    setLoading(true);
    setError(null);

    try {
      // 1. Read swarm config.
      const [supermajorityBps, minVoters, minBondWei, slashBps, roundCount] =
        await withRpcRetry(() =>
          Promise.all([
            sepoliaClient.readContract({ address: addr, abi: VERIFIER_CONSENSUS_ABI, functionName: "supermajorityBps" }),
            sepoliaClient.readContract({ address: addr, abi: VERIFIER_CONSENSUS_ABI, functionName: "minVoters" }),
            sepoliaClient.readContract({ address: addr, abi: VERIFIER_CONSENSUS_ABI, functionName: "minBond" }),
            sepoliaClient.readContract({ address: addr, abi: VERIFIER_CONSENSUS_ABI, functionName: "slashBps" }),
            sepoliaClient.readContract({ address: addr, abi: VERIFIER_CONSENSUS_ABI, functionName: "roundCount" }),
          ])
        );

      setConfig({
        supermajorityBps: Number(supermajorityBps),
        minVoters: Number(minVoters),
        minBondWei: minBondWei as bigint,
        slashBps: Number(slashBps),
        roundCount: roundCount as bigint,
      });

      const total = roundCount as bigint;
      if (total === 0n) {
        setRounds([]);
        setLastFetched(Date.now());
        return;
      }

      // 2. Settlement results via bounded getLogs (commitHash -> {profitable, slashed}).
      const currentBlock = await withRpcRetry(() => sepoliaClient.getBlockNumber());
      const fromBlock =
        VERIFIER_DEPLOY_BLOCK > 0n
          ? VERIFIER_DEPLOY_BLOCK
          : currentBlock > MAX_BLOCKS_PER_SCAN
          ? currentBlock - MAX_BLOCKS_PER_SCAN
          : 0n;

      const settledLogs = await withRpcRetry(() =>
        sepoliaClient.getLogs({
          address: addr,
          event: SETTLED_TOPIC,
          fromBlock,
          toBlock: currentBlock,
        })
      );
      const settledByRound = new Map<string, { profitable: boolean; slashed: bigint }>();
      for (const log of settledLogs) {
        if (!log.args || log.args.roundId === undefined) continue;
        settledByRound.set((log.args.roundId as bigint).toString(), {
          profitable: log.args.realizedProfitable ?? false,
          slashed: log.args.totalSlashed ?? 0n,
        });
      }

      // 3. Read the most recent rounds (descending) with their votes.
      const start = total;
      const end = total > BigInt(maxRounds) ? total - BigInt(maxRounds) + 1n : 1n;
      const out: ConsensusRound[] = [];
      for (let id = start; id >= end; id--) {
        const [round, votes] = await withRpcRetry(() =>
          Promise.all([
            sepoliaClient.readContract({
              address: addr,
              abi: VERIFIER_CONSENSUS_ABI,
              functionName: "getRound",
              args: [id],
            }),
            sepoliaClient.readContract({
              address: addr,
              abi: VERIFIER_CONSENSUS_ABI,
              functionName: "getVotes",
              args: [id],
            }),
          ])
        );

        const r = round as {
          tradeAgentId: bigint;
          commitHash: `0x${string}`;
          seq: bigint;
          openedAt: bigint;
          deadline: bigint;
          opener: `0x${string}`;
          approvals: number;
          rejections: number;
          status: number;
          settled: boolean;
        };

        // Skip empty placeholder rounds (never opened).
        if (r.openedAt === 0n) continue;

        const settlement = settledByRound.get(id.toString());
        out.push({
          roundId: id,
          tradeAgentId: r.tradeAgentId,
          commitHash: r.commitHash,
          seq: r.seq,
          openedAt: r.openedAt,
          deadline: r.deadline,
          opener: r.opener,
          approvals: Number(r.approvals),
          rejections: Number(r.rejections),
          status: ROUND_STATUS[r.status] ?? `status-${r.status}`,
          settled: r.settled,
          votes: (votes as VerifierVote[]).map((v) => ({
            verifierAgentId: v.verifierAgentId,
            verifier: v.verifier,
            approve: v.approve,
            rationaleHash: v.rationaleHash,
          })),
          realizedProfitable: settlement?.profitable,
          totalSlashed: settlement?.slashed,
        });
      }

      setRounds(out);
      setLastFetched(Date.now());
    } catch (err) {
      console.error("[useVerifierConsensus] fetch failed:", err);
      setError(err instanceof Error ? err.message : "Failed to fetch verifier consensus");
    } finally {
      setLoading(false);
    }
  }, [addr, hasAddress, maxRounds]);

  useEffect(() => {
    fetchData();
    const interval = setInterval(fetchData, 15_000);
    return () => clearInterval(interval);
  }, [fetchData]);

  return { config, rounds, loading, error, lastFetched, hasAddress, refetch: fetchData };
}
