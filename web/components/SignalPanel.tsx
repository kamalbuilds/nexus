"use client";

import { useEffect, useState } from "react";
import { Card, CardHeader, CardTitle, CardContent } from "./ui/card";
import { Badge } from "./ui/badge";
import { useWeightOracle } from "../lib/hooks/useWeightOracle";
import { NEXUS_AGENT_ID } from "../lib/contracts";

type SignalData = {
  allora: {
    btcInference: number | null;
    ethInference: number | null;
    direction: "bullish" | "bearish" | "neutral";
  };
  nansen: {
    netFlow24h: number | null;
    smartMoneyBuying: boolean;
  };
  elfa: {
    topNarrative: string | null;
    sentiment: "positive" | "negative" | "neutral";
  };
  mevShield: {
    arbRevertRatio: number | null;
    mevStress: boolean;
  };
  fetchedAt: number;
};


function directionBadge(dir: string) {
  if (dir === "bullish") return <Badge variant="success">BULLISH</Badge>;
  if (dir === "bearish") return <Badge variant="danger">BEARISH</Badge>;
  return <Badge variant="muted">NEUTRAL</Badge>;
}

function WeightBar({ label, bps, color }: { label: string; bps: number; color: string }) {
  const pct = bps / 100;
  return (
    <div>
      <div className="flex justify-between text-xs mb-1">
        <span className="text-gray-400">{label}</span>
        <span className={color}>{pct.toFixed(0)}%</span>
      </div>
      <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-700 ${color.replace("text-", "bg-")}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export function SignalPanel() {
  const [signals, setSignals] = useState<SignalData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live oracle weights from NexusWeightOracle; shows "not deployed" state when blank
  const { weights, isDeployed: oracleDeployed } = useWeightOracle(NEXUS_AGENT_ID);

  async function fetchSignals() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/signals");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setSignals(data);
    } catch (err) {
      console.error("[SignalPanel] fetch failed:", err);
      setError(err instanceof Error ? err.message : "Failed to fetch signals");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchSignals();
    const interval = setInterval(fetchSignals, 30_000);
    return () => clearInterval(interval);
  }, []);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle>Signal Fusion</CardTitle>
          <div className="flex items-center gap-2">
            {loading && (
              <span className="text-xs text-gray-500 animate-pulse">Refreshing...</span>
            )}
            {signals && (
              <span className="text-xs text-gray-600">
                {new Date(signals.fetchedAt).toLocaleTimeString()}
              </span>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {error && (
          <p className="text-xs text-red-400">{error}</p>
        )}

        {/* Allora */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-200">Allora Network</p>
              <p className="text-xs text-gray-500">Price ML inference (BTC/ETH)</p>
            </div>
            {signals ? directionBadge(signals.allora.direction) : <Badge variant="muted">—</Badge>}
          </div>
          {signals?.allora.btcInference !== null && (
            <div className="font-mono text-xs text-gray-500 grid grid-cols-2 gap-2">
              <span>BTC: {signals?.allora.btcInference?.toFixed(4)}</span>
              <span>ETH: {signals?.allora.ethInference?.toFixed(4) ?? "—"}</span>
            </div>
          )}
        </div>

        <div className="border-t border-white/5" />

        {/* Nansen */}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-gray-200">Nansen Smart Money</p>
            <p className="text-xs text-gray-500">
              {signals?.nansen.netFlow24h !== null
                ? `24h netflow: $${signals?.nansen.netFlow24h?.toLocaleString()}`
                : "Mantle chain netflow"}
            </p>
          </div>
          {signals ? (
            <Badge variant={signals.nansen.smartMoneyBuying ? "success" : "danger"}>
              {signals.nansen.smartMoneyBuying ? "BUYING" : "SELLING"}
            </Badge>
          ) : (
            <Badge variant="muted">—</Badge>
          )}
        </div>

        <div className="border-t border-white/5" />

        {/* Elfa */}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-gray-200">Elfa Narratives</p>
            <p className="text-xs text-gray-500 max-w-[180px] truncate">
              {signals?.elfa.topNarrative ?? "4h trending narratives"}
            </p>
          </div>
          {signals ? (
            <Badge
              variant={
                signals.elfa.sentiment === "positive"
                  ? "success"
                  : signals.elfa.sentiment === "negative"
                  ? "danger"
                  : "muted"
              }
            >
              {signals.elfa.sentiment.toUpperCase()}
            </Badge>
          ) : (
            <Badge variant="muted">—</Badge>
          )}
        </div>

        <div className="border-t border-white/5" />

        {/* MEV Shield */}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-gray-200">Silicon DNA MEV Shield</p>
            <p className="text-xs text-gray-500">
              arb_revert_ratio:{" "}
              {signals?.mevShield.arbRevertRatio !== null
                ? `${((signals?.mevShield.arbRevertRatio ?? 0) * 100).toFixed(1)}%`
                : "—"}
            </p>
          </div>
          {signals ? (
            <Badge variant={signals.mevShield.mevStress ? "danger" : "success"}>
              {signals.mevShield.mevStress ? "HIGH STRESS" : "NORMAL"}
            </Badge>
          ) : (
            <Badge variant="muted">—</Badge>
          )}
        </div>

        <div className="border-t border-white/5" />

        {/* Signal Weights — live from NexusWeightOracle */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <p className="text-xs text-gray-500 uppercase tracking-wider">Oracle Weights</p>
            {oracleDeployed ? (
              <span className="text-xs text-green-500">live on-chain</span>
            ) : (
              <span className="text-xs text-yellow-600">contracts not deployed</span>
            )}
          </div>
          <WeightBar label="Allora" bps={weights.alloraBps} color="text-blue-400" />
          <WeightBar label="Nansen" bps={weights.nansenBps} color="text-violet-400" />
          <WeightBar label="Elfa" bps={weights.elfaBps} color="text-cyan-400" />
          {!oracleDeployed && (
            <p className="text-xs text-gray-600">
              Showing equal-weight defaults. Deploy contracts and set NEXT_PUBLIC_WEIGHT_ORACLE_ADDRESS to see live weights.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
