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
  if (dir === "bullish") return <Badge variant="success">BULL</Badge>;
  if (dir === "bearish") return <Badge variant="danger">BEAR</Badge>;
  return <Badge variant="muted">NEUTRAL</Badge>;
}

function WeightBar({ label, bps }: { label: string; bps: number }) {
  const pct = bps / 100;
  return (
    <div>
      <div className="flex justify-between text-[10px] mb-1">
        <span className="font-mono text-[#64748b] uppercase tracking-wider">{label}</span>
        <span className="font-mono text-amber-500 tabular-nums">{pct.toFixed(0)}%</span>
      </div>
      <div className="h-px bg-[#1a2332] rounded-full overflow-hidden">
        <div
          className="h-full bg-amber-500 rounded-full transition-all duration-700"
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
              <span className="text-[10px] font-mono text-[#334155] animate-pulse">syncing</span>
            )}
            {signals && !loading && (
              <span className="text-[10px] font-mono text-[#334155]">
                {new Date(signals.fetchedAt).toLocaleTimeString("en-US", { hour12: false })}
              </span>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 py-4">
        {error && (
          <p className="text-[11px] font-mono text-red-400">{error}</p>
        )}

        {/* Allora */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[11px] font-mono text-[#94a3b8]">ALLORA</p>
              <p className="text-[10px] text-[#334155]">price ML inference</p>
            </div>
            {signals ? directionBadge(signals.allora.direction) : <Badge variant="muted">--</Badge>}
          </div>
          {signals?.allora.btcInference !== null && (
            <div className="font-mono text-[10px] text-[#64748b] grid grid-cols-2 gap-2 tabular-nums">
              <span>BTC {signals?.allora.btcInference?.toFixed(4)}</span>
              <span>ETH {signals?.allora.ethInference?.toFixed(4) ?? "--"}</span>
            </div>
          )}
        </div>

        <div className="border-t border-[#1a2332]" />

        {/* Nansen */}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[11px] font-mono text-[#94a3b8]">NANSEN</p>
            <p className="text-[10px] text-[#334155] tabular-nums">
              {signals?.nansen.netFlow24h !== null
                ? `24h flow $${signals?.nansen.netFlow24h?.toLocaleString()}`
                : "smart money flow"}
            </p>
          </div>
          {signals ? (
            <Badge variant={signals.nansen.smartMoneyBuying ? "success" : "danger"}>
              {signals.nansen.smartMoneyBuying ? "BUY" : "SELL"}
            </Badge>
          ) : (
            <Badge variant="muted">--</Badge>
          )}
        </div>

        <div className="border-t border-[#1a2332]" />

        {/* Elfa */}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[11px] font-mono text-[#94a3b8]">ELFA</p>
            <p className="text-[10px] text-[#334155] max-w-[160px] truncate">
              {signals?.elfa.topNarrative ?? "4h narrative scan"}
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
            <Badge variant="muted">--</Badge>
          )}
        </div>

        <div className="border-t border-[#1a2332]" />

        {/* MEV Shield */}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[11px] font-mono text-[#94a3b8]">MEV SHIELD</p>
            <p className="text-[10px] text-[#334155] tabular-nums">
              arb_revert{" "}
              {signals?.mevShield.arbRevertRatio !== null
                ? `${((signals?.mevShield.arbRevertRatio ?? 0) * 100).toFixed(1)}%`
                : "--"}
            </p>
          </div>
          {signals ? (
            <Badge variant={signals.mevShield.mevStress ? "danger" : "success"}>
              {signals.mevShield.mevStress ? "HIGH" : "NORMAL"}
            </Badge>
          ) : (
            <Badge variant="muted">--</Badge>
          )}
        </div>

        <div className="border-t border-[#1a2332]" />

        {/* Oracle Weights */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider">
              Oracle Weights
            </p>
            {oracleDeployed ? (
              <span className="text-[10px] font-mono text-emerald-500">on-chain</span>
            ) : (
              <span className="text-[10px] font-mono text-[#334155]">default</span>
            )}
          </div>
          <WeightBar label="Allora" bps={weights.alloraBps} />
          <WeightBar label="Nansen" bps={weights.nansenBps} />
          <WeightBar label="Elfa" bps={weights.elfaBps} />
          {!oracleDeployed && (
            <p className="text-[10px] font-mono text-[#334155]">
              Equal-weight defaults. Set NEXT_PUBLIC_WEIGHT_ORACLE_ADDRESS for live weights.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
