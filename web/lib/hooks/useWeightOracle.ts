/**
 * useWeightOracle — reads live signal weights from NexusWeightOracle on-chain.
 * Falls back to equal-weight defaults when the oracle is not yet deployed
 * (NEXT_PUBLIC_WEIGHT_ORACLE_ADDRESS is blank) so the UI never shows fake data.
 */
"use client";

import { useState, useEffect, useCallback } from "react";
import { sepoliaClient, withRpcRetry } from "../viem";
import { NEXUS_ADDRESSES, NEXUS_AGENT_ID, WEIGHT_ORACLE_ABI } from "../contracts";

export type OracleWeights = {
  alloraBps: number;
  nansenBps: number;
  elfaBps: number;
  totalTrades: bigint;
  successfulTrades: bigint;
  lastUpdateTime: bigint;
  /** true when weights come from the on-chain oracle; false when undeployed fallback */
  live: boolean;
};

/** Default equal-weight distribution shown when oracle is undeployed. */
const UNDEPLOYED_DEFAULTS: OracleWeights = {
  alloraBps: 3333,
  nansenBps: 3333,
  elfaBps: 3334,
  totalTrades: 0n,
  successfulTrades: 0n,
  lastUpdateTime: 0n,
  live: false,
};

export function useWeightOracle(agentId: bigint = NEXUS_AGENT_ID) {
  const [weights, setWeights] = useState<OracleWeights>(UNDEPLOYED_DEFAULTS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const oracleAddr = NEXUS_ADDRESSES.weightOracle;
  const hasAddress = !!oracleAddr;

  const fetchWeights = useCallback(async () => {
    if (!hasAddress) {
      // Not deployed yet — display explicit default state, never fake numbers
      setWeights(UNDEPLOYED_DEFAULTS);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const result = await withRpcRetry(() =>
        sepoliaClient.readContract({
          address: oracleAddr,
          abi: WEIGHT_ORACLE_ABI,
          functionName: "getWeights",
          args: [agentId],
        })
      );

      // result is a SignalWeights struct:
      // { alloraWeight, nansenWeight, elfaWeight, lastUpdateTime, totalTrades, successfulTrades }
      const w = result as {
        alloraWeight: number;
        nansenWeight: number;
        elfaWeight: number;
        lastUpdateTime: bigint;
        totalTrades: bigint;
        successfulTrades: bigint;
      };

      setWeights({
        alloraBps: w.alloraWeight,
        nansenBps: w.nansenWeight,
        elfaBps: w.elfaWeight,
        lastUpdateTime: w.lastUpdateTime,
        totalTrades: w.totalTrades,
        successfulTrades: w.successfulTrades,
        live: true,
      });
    } catch (err) {
      console.error("[useWeightOracle] fetch failed:", err);
      setError(err instanceof Error ? err.message : "Failed to fetch oracle weights");
      // On error keep previous weights rather than showing fake defaults
    } finally {
      setLoading(false);
    }
  }, [oracleAddr, agentId, hasAddress]);

  useEffect(() => {
    fetchWeights();
    const interval = setInterval(fetchWeights, 30_000);
    return () => clearInterval(interval);
  }, [fetchWeights]);

  return { weights, loading, error, refetch: fetchWeights, isDeployed: hasAddress };
}
