"use client";

import { useEffect, useState, useCallback } from "react";
import { Card, CardHeader, CardTitle, CardContent } from "./ui/card";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { convictionColor } from "@/lib/utils";

type DebateResult = {
  conviction: number | null;
  referee: { content: string };
  bull: { content: string };
  bear: { content: string };
  completedAt: number;
};

export function ConvictionMeter() {
  const [result, setResult] = useState<DebateResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh] = useState(true);

  const fetchDebate = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/debate");
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const data = await res.json();
      setResult(data);
    } catch (err) {
      console.error("[ConvictionMeter] fetch failed:", err);
      setError(err instanceof Error ? err.message : "Debate failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    fetchDebate();
    const interval = setInterval(fetchDebate, 5 * 60_000);
    return () => clearInterval(interval);
  }, [fetchDebate, autoRefresh]);

  const conviction = result?.conviction ?? null;
  const angle = conviction !== null ? (conviction / 100) * 180 : 0;

  // Needle color: amber for high conviction, red for low
  const needleColor =
    conviction !== null
      ? conviction >= 65
        ? "#f59e0b"
        : conviction >= 40
        ? "#f59e0b"
        : "#ef4444"
      : "#1a2332";

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle>Conviction Meter</CardTitle>
          <Button
            variant="ghost"
            size="sm"
            loading={loading}
            onClick={fetchDebate}
            disabled={loading}
          >
            {loading ? "Computing" : "Refresh"}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {error && !loading && (
          <div className="mb-3 p-2.5 bg-red-950/30 border border-red-900/40 rounded-lg">
            <p className="text-[11px] font-mono text-red-400">{error}</p>
          </div>
        )}

        {/* Semicircle gauge */}
        <div className="flex flex-col items-center py-2">
          <div className="relative w-52 h-[100px] overflow-hidden">
            <svg viewBox="0 0 200 100" className="w-full h-full">
              {/* Background track */}
              <path
                d="M 14 100 A 86 86 0 0 1 186 100"
                fill="none"
                stroke="#1a2332"
                strokeWidth="12"
                strokeLinecap="round"
              />
              {/* Low zone 0-40: red dim */}
              <path
                d="M 14 100 A 86 86 0 0 1 83 14"
                fill="none"
                stroke="#ef4444"
                strokeWidth="12"
                strokeLinecap="round"
                opacity="0.2"
              />
              {/* Mid zone 40-65: amber dim */}
              <path
                d="M 83 14 A 86 86 0 0 1 148 14"
                fill="none"
                stroke="#f59e0b"
                strokeWidth="12"
                strokeLinecap="round"
                opacity="0.2"
              />
              {/* High zone 65-100: amber */}
              <path
                d="M 148 14 A 86 86 0 0 1 186 100"
                fill="none"
                stroke="#f59e0b"
                strokeWidth="12"
                strokeLinecap="round"
                opacity="0.35"
              />
              {/* Needle */}
              {conviction !== null && (
                <line
                  x1="100"
                  y1="100"
                  x2={100 + 66 * Math.cos(((180 - angle) * Math.PI) / 180)}
                  y2={100 - 66 * Math.sin(((180 - angle) * Math.PI) / 180)}
                  stroke={needleColor}
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              )}
              <circle cx="100" cy="100" r="4" fill="#0d1117" stroke="#1a2332" strokeWidth="1.5" />
            </svg>
          </div>

          {loading ? (
            <div className="mt-1 text-center">
              <p className="text-3xl font-mono font-semibold text-[#334155] tabular-nums">--</p>
              <p className="text-[10px] font-mono text-[#334155] mt-1">deliberating</p>
            </div>
          ) : conviction !== null ? (
            <div className="mt-1 text-center">
              <p className={`text-4xl font-mono font-semibold tabular-nums ${convictionColor(conviction)}`}>
                {conviction}
              </p>
              <p className="text-[10px] font-mono text-[#334155] mt-0.5">/ 100</p>
              <Badge
                variant={conviction >= 65 ? "default" : conviction >= 40 ? "warning" : "danger"}
                className="mt-2"
              >
                {conviction >= 65 ? "EXECUTE" : conviction >= 40 ? "BORDERLINE" : "HOLD"}
              </Badge>
            </div>
          ) : (
            <div className="mt-1 text-center">
              <p className="text-3xl font-mono font-semibold text-[#334155] tabular-nums">--</p>
              <p className="text-[10px] font-mono text-[#334155] mt-1">no active debate</p>
            </div>
          )}

          {result && (
            <p className="text-[10px] font-mono text-[#334155] mt-2 tabular-nums">
              {new Date(result.completedAt).toLocaleTimeString("en-US", { hour12: false })}
            </p>
          )}
        </div>

        {/* Referee output */}
        {result?.referee.content && (
          <div className="mt-3 border-t border-[#1a2332] pt-3">
            <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-2">
              Referee Verdict
            </p>
            <pre className="text-[10px] text-[#64748b] whitespace-pre-wrap font-mono leading-5 bg-[#070a0f] rounded-lg p-3 max-h-28 overflow-y-auto border border-[#1a2332]">
              {result.referee.content}
            </pre>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
