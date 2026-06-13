/**
 * useDecisionFeed — reads DecisionCommitted + DecisionRevealed events from
 * NexusDecisionLog on Mantle Sepolia. Bounded getLogs (never from block 0).
 */
"use client";

import { useEffect, useState, useCallback } from "react";
import { type Log, parseAbiItem } from "viem";
import { sepoliaClient, withRpcRetry } from "../viem";
import {
  NEXUS_ADDRESSES,
  DECISION_LOG_ABI,
  DEPLOY_BLOCK,
  MAX_BLOCKS_PER_SCAN,
} from "../contracts";

const COMMITTED_TOPIC = parseAbiItem(
  "event DecisionCommitted(uint256 indexed agentId, bytes32 indexed commitHash, bytes32 indexed payloadHash, uint64 seq, bytes32 decisionType, string payloadURI, uint256 blockNumber, uint256 timestamp)"
);
const REVEALED_TOPIC = parseAbiItem(
  "event DecisionRevealed(uint256 indexed agentId, bytes32 indexed commitHash, bytes32 indexed intentHash, uint64 seq, bytes32 exitTxHash, int128 realizedPnlBps, uint64 holdingBlocks, uint256 blockNumber, uint256 timestamp)"
);
const OUTCOME_TOPIC = parseAbiItem(
  "event OutcomeRecorded(uint256 indexed agentId, uint64 indexed seq, bytes32 feedbackHash, int128 score)"
);

export type CommitEvent = {
  type: "commit";
  agentId: bigint;
  commitHash: `0x${string}`;
  payloadHash: `0x${string}`;
  seq: bigint;
  decisionType: `0x${string}`;
  payloadURI: string;
  blockNumber: bigint;
  timestamp: bigint;
  txHash: `0x${string}`;
};

export type RevealEvent = {
  type: "reveal";
  agentId: bigint;
  commitHash: `0x${string}`;
  intentHash: `0x${string}`;
  seq: bigint;
  exitTxHash: `0x${string}`;
  realizedPnlBps: bigint;
  holdingBlocks: bigint;
  blockNumber: bigint;
  timestamp: bigint;
  txHash: `0x${string}`;
};

export type OutcomeEvent = {
  type: "outcome";
  agentId: bigint;
  seq: bigint;
  feedbackHash: `0x${string}`;
  score: bigint;
  txHash: `0x${string}`;
};

export type DecisionEvent = CommitEvent | RevealEvent | OutcomeEvent;

export function useDecisionFeed(agentId?: bigint, limit = 20) {
  const [events, setEvents] = useState<DecisionEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFetched, setLastFetched] = useState<number>(0);

  const contractAddr = NEXUS_ADDRESSES.decisionLog;
  const hasAddress = !!contractAddr;

  const fetchEvents = useCallback(async () => {
    if (!hasAddress) return;
    setLoading(true);
    setError(null);

    try {
      const currentBlock = await withRpcRetry(() => sepoliaClient.getBlockNumber());

      // Bounded: scan last MAX_BLOCKS_PER_SCAN blocks or from deploy block,
      // whichever is larger (closer to current)
      const fromBlock =
        DEPLOY_BLOCK > 0n
          ? DEPLOY_BLOCK
          : currentBlock > MAX_BLOCKS_PER_SCAN
          ? currentBlock - MAX_BLOCKS_PER_SCAN
          : 0n;

      const agentFilter = agentId !== undefined ? [agentId] : undefined;

      const [commitLogs, revealLogs, outcomeLogs] = await withRpcRetry(() =>
        Promise.all([
          sepoliaClient.getLogs({
            address: contractAddr,
            event: COMMITTED_TOPIC,
            args: agentFilter ? { agentId: agentFilter } : undefined,
            fromBlock,
            toBlock: currentBlock,
          }),
          sepoliaClient.getLogs({
            address: contractAddr,
            event: REVEALED_TOPIC,
            args: agentFilter ? { agentId: agentFilter } : undefined,
            fromBlock,
            toBlock: currentBlock,
          }),
          sepoliaClient.getLogs({
            address: contractAddr,
            event: OUTCOME_TOPIC,
            args: agentFilter ? { agentId: agentFilter } : undefined,
            fromBlock,
            toBlock: currentBlock,
          }),
        ])
      );

      const parsed: DecisionEvent[] = [];

      for (const log of commitLogs) {
        if (!log.args || !log.transactionHash) continue;
        parsed.push({
          type: "commit",
          agentId: log.args.agentId ?? 0n,
          commitHash: log.args.commitHash ?? "0x",
          payloadHash: log.args.payloadHash ?? "0x",
          seq: log.args.seq ?? 0n,
          decisionType: (log.args.decisionType as `0x${string}`) ?? "0x",
          payloadURI: log.args.payloadURI ?? "",
          blockNumber: log.args.blockNumber ?? 0n,
          timestamp: log.args.timestamp ?? 0n,
          txHash: log.transactionHash,
        });
      }

      for (const log of revealLogs) {
        if (!log.args || !log.transactionHash) continue;
        parsed.push({
          type: "reveal",
          agentId: log.args.agentId ?? 0n,
          commitHash: log.args.commitHash ?? "0x",
          intentHash: log.args.intentHash ?? "0x",
          seq: log.args.seq ?? 0n,
          exitTxHash: (log.args.exitTxHash as `0x${string}`) ?? "0x",
          realizedPnlBps: log.args.realizedPnlBps ?? 0n,
          holdingBlocks: log.args.holdingBlocks ?? 0n,
          blockNumber: log.args.blockNumber ?? 0n,
          timestamp: log.args.timestamp ?? 0n,
          txHash: log.transactionHash,
        });
      }

      for (const log of outcomeLogs) {
        if (!log.args || !log.transactionHash) continue;
        parsed.push({
          type: "outcome",
          agentId: log.args.agentId ?? 0n,
          seq: log.args.seq ?? 0n,
          feedbackHash: (log.args.feedbackHash as `0x${string}`) ?? "0x",
          score: log.args.score ?? 0n,
          txHash: log.transactionHash,
        });
      }

      // Sort by blockNumber descending, limit
      parsed.sort((a, b) => {
        const aBlock = "blockNumber" in a ? a.blockNumber : 0n;
        const bBlock = "blockNumber" in b ? b.blockNumber : 0n;
        return bBlock > aBlock ? 1 : bBlock < aBlock ? -1 : 0;
      });

      setEvents(parsed.slice(0, limit));
      setLastFetched(Date.now());
    } catch (err) {
      console.error("[useDecisionFeed] fetch failed:", err);
      setError(err instanceof Error ? err.message : "Failed to fetch events");
    } finally {
      setLoading(false);
    }
  }, [contractAddr, agentId, limit, hasAddress]);

  useEffect(() => {
    fetchEvents();
    const interval = setInterval(fetchEvents, 15_000);
    return () => clearInterval(interval);
  }, [fetchEvents]);

  return { events, loading, error, lastFetched, refetch: fetchEvents };
}
