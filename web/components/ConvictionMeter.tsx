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
    // Refresh every 5 minutes (debate cycle)
    const interval = setInterval(fetchDebate, 5 * 60_000);
    return () => clearInterval(interval);
  }, [fetchDebate, autoRefresh]);

  const conviction = result?.conviction ?? null;
  const angle = conviction !== null ? (conviction / 100) * 180 : 0;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle>Debate Conviction</CardTitle>
          <Button
            variant="ghost"
            size="sm"
            loading={loading}
            onClick={fetchDebate}
            disabled={loading}
          >
            {loading ? "Debating..." : "Refresh"}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {error && !loading && (
          <div className="mb-3 p-2 bg-red-900/20 border border-red-800/40 rounded-lg">
            <p className="text-xs text-red-400">{error}</p>
          </div>
        )}

        {/* Semicircle gauge */}
        <div className="flex flex-col items-center py-4">
          <div className="relative w-48 h-24 overflow-hidden">
            <svg viewBox="0 0 200 100" className="w-full h-full">
              {/* Background arc */}
              <path
                d="M 10 100 A 90 90 0 0 1 190 100"
                fill="none"
                stroke="#1f2937"
                strokeWidth="16"
                strokeLinecap="round"
              />
              {/* Red zone 0-40 */}
              <path
                d="M 10 100 A 90 90 0 0 1 84 12"
                fill="none"
                stroke="#ef4444"
                strokeWidth="16"
                strokeLinecap="round"
                opacity="0.3"
              />
              {/* Yellow zone 40-65 */}
              <path
                d="M 84 12 A 90 90 0 0 1 150 12"
                fill="none"
                stroke="#f59e0b"
                strokeWidth="16"
                strokeLinecap="round"
                opacity="0.3"
              />
              {/* Green zone 65-100 */}
              <path
                d="M 150 12 A 90 90 0 0 1 190 100"
                fill="none"
                stroke="#10b981"
                strokeWidth="16"
                strokeLinecap="round"
                opacity="0.3"
              />
              {/* Needle */}
              {conviction !== null && (
                <line
                  x1="100"
                  y1="100"
                  x2={100 + 70 * Math.cos(((180 - angle) * Math.PI) / 180)}
                  y2={100 - 70 * Math.sin(((180 - angle) * Math.PI) / 180)}
                  stroke={conviction >= 65 ? "#10b981" : conviction >= 40 ? "#f59e0b" : "#ef4444"}
                  strokeWidth="3"
                  strokeLinecap="round"
                />
              )}
              <circle cx="100" cy="100" r="6" fill="#374151" />
            </svg>
          </div>

          {loading ? (
            <div className="mt-2 text-center">
              <p className="text-3xl font-bold text-gray-600 animate-pulse">—</p>
              <p className="text-xs text-gray-500 mt-1">Agents deliberating...</p>
            </div>
          ) : conviction !== null ? (
            <div className="mt-2 text-center">
              <p className={`text-4xl font-bold font-mono ${convictionColor(conviction)}`}>
                {conviction}
              </p>
              <p className="text-xs text-gray-500 mt-1">/ 100</p>
              <Badge
                variant={conviction >= 65 ? "success" : conviction >= 40 ? "warning" : "danger"}
                className="mt-2"
              >
                {conviction >= 65 ? "EXECUTE" : conviction >= 40 ? "BORDERLINE" : "HOLD"}
              </Badge>
            </div>
          ) : (
            <div className="mt-2 text-center">
              <p className="text-3xl font-bold text-gray-500">—</p>
              <p className="text-xs text-gray-500 mt-1">No active debate</p>
            </div>
          )}

          {result && (
            <p className="text-xs text-gray-600 mt-2">
              {new Date(result.completedAt).toLocaleTimeString()}
            </p>
          )}
        </div>

        {/* Referee output */}
        {result?.referee.content && (
          <div className="mt-2 border-t border-white/5 pt-3">
            <p className="text-xs text-gray-500 mb-2">Referee Verdict</p>
            <pre className="text-xs text-gray-300 whitespace-pre-wrap font-mono leading-5 bg-gray-950/60 rounded-lg p-3 max-h-32 overflow-y-auto">
              {result.referee.content}
            </pre>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
