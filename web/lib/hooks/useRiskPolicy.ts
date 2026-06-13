/**
 * useRiskPolicy — reads RiskRouter policy, cumulative PnL, and trade history
 * for a given agent.
 */
"use client";

import { useState, useEffect, useCallback } from "react";
import { sepoliaClient, withRpcRetry } from "../viem";
import { NEXUS_ADDRESSES, RISK_ROUTER_ABI } from "../contracts";

export type AgentPolicy = {
  maxPositionUSD: bigint;
  maxDrawdownBps: bigint;
  minConvictionThreshold: number;
  maxDailyTradeCount: number;
  minSignalWeightBps: number;
  lastPolicyUpdateTime: bigint;
  active: boolean;
  paused: boolean;
};

export type TradeRecord = {
  timestamp: bigint;
  positionUSD: bigint;
  pnlBps: bigint;
};

export function useRiskPolicy(agentId: bigint) {
  const [policy, setPolicy] = useState<AgentPolicy | null>(null);
  const [cumulativePnL, setCumulativePnL] = useState<bigint>(0n);
  const [tradeHistory, setTradeHistory] = useState<TradeRecord[]>([]);
  const [todayTradeCount, setTodayTradeCount] = useState<number>(0);
  const [isPaused, setIsPaused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addr = NEXUS_ADDRESSES.riskRouter;
  const hasAddress = !!addr;

  const fetch = useCallback(async () => {
    if (!hasAddress || agentId === 0n) return;
    setLoading(true);
    setError(null);

    try {
      const [p, pnl, history, todayCount, paused] = await withRpcRetry(() =>
        Promise.all([
          sepoliaClient.readContract({
            address: addr,
            abi: RISK_ROUTER_ABI,
            functionName: "getPolicy",
            args: [agentId],
          }),
          sepoliaClient.readContract({
            address: addr,
            abi: RISK_ROUTER_ABI,
            functionName: "getCumulativePnL",
            args: [agentId],
          }),
          sepoliaClient.readContract({
            address: addr,
            abi: RISK_ROUTER_ABI,
            functionName: "getTradeHistory",
            args: [agentId],
          }),
          sepoliaClient.readContract({
            address: addr,
            abi: RISK_ROUTER_ABI,
            functionName: "getTodayTradeCount",
            args: [agentId],
          }),
          sepoliaClient.readContract({
            address: addr,
            abi: RISK_ROUTER_ABI,
            functionName: "isAgentPaused",
            args: [agentId],
          }),
        ])
      );

      const policyData = p as AgentPolicy;
      setPolicy(policyData);
      setCumulativePnL(pnl as bigint);
      setTradeHistory(history as TradeRecord[]);
      setTodayTradeCount(Number(todayCount));
      setIsPaused(paused as boolean);
    } catch (err) {
      console.error("[useRiskPolicy] fetch failed:", err);
      setError(err instanceof Error ? err.message : "Failed to fetch risk policy");
    } finally {
      setLoading(false);
    }
  }, [addr, agentId, hasAddress]);

  useEffect(() => {
    fetch();
    const interval = setInterval(fetch, 20_000);
    return () => clearInterval(interval);
  }, [fetch]);

  return {
    policy,
    cumulativePnL,
    tradeHistory,
    todayTradeCount,
    isPaused,
    loading,
    error,
    refetch: fetch,
  };
}
