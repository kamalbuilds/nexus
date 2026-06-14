"use client";

import { useRiskPolicy } from "@/lib/hooks/useRiskPolicy";
import { NEXUS_AGENT_ID } from "@/lib/contracts";
import { Card, CardHeader, CardTitle, CardContent } from "./ui/card";
import { Badge } from "./ui/badge";
import { formatBps, pnlColor } from "@/lib/utils";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

export function PnLPanel() {
  const agentId = NEXUS_AGENT_ID;
  const { policy, cumulativePnL, tradeHistory, todayTradeCount, isPaused, loading, error } =
    useRiskPolicy(agentId);

  const hasAgent = agentId > 0n && process.env.NEXT_PUBLIC_RISK_ROUTER_ADDRESS;

  const chartData = tradeHistory.map((t, i) => ({
    trade: i + 1,
    cumulativeBps: Number(
      tradeHistory.slice(0, i + 1).reduce((acc, tr) => acc + tr.pnlBps, 0n)
    ),
    tradeBps: Number(t.pnlBps),
  }));

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle>PnL / Risk</CardTitle>
          <div className="flex items-center gap-2">
            {isPaused && <Badge variant="danger">PAUSED</Badge>}
            {policy?.active && !isPaused && <Badge variant="success">ACTIVE</Badge>}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {!hasAgent && (
          <div className="text-center py-6">
            <p className="text-[11px] font-mono text-amber-500 mb-1">risk router not deployed</p>
            <p className="text-[10px] font-mono text-[#334155]">
              Set NEXT_PUBLIC_RISK_ROUTER_ADDRESS
            </p>
          </div>
        )}

        {hasAgent && loading && (
          <div className="space-y-3">
            <div className="h-16 bg-[#1a2332] rounded animate-pulse" />
            <div className="h-3 bg-[#1a2332] rounded animate-pulse w-3/4" />
          </div>
        )}

        {hasAgent && error && (
          <p className="text-[11px] font-mono text-red-400">{error}</p>
        )}

        {hasAgent && !loading && (
          <div className="space-y-5">
            {/* Stats grid */}
            <div className="grid grid-cols-3 gap-4">
              <div>
                <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-1">
                  Cumulative PnL
                </p>
                <p className={`font-mono text-xl font-semibold tabular-nums ${pnlColor(cumulativePnL)}`}>
                  {formatBps(cumulativePnL)}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-1">
                  Trades
                </p>
                <p className="font-mono text-xl font-semibold text-[#94a3b8] tabular-nums">
                  {tradeHistory.length}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-1">
                  Today
                </p>
                <p className="font-mono text-xl font-semibold text-[#94a3b8] tabular-nums">
                  {todayTradeCount}
                  {policy && (
                    <span className="text-sm text-[#334155]">
                      /{policy.maxDailyTradeCount}
                    </span>
                  )}
                </p>
              </div>
            </div>

            {/* Chart */}
            {chartData.length > 1 && (
              <div className="h-32">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="2 4" stroke="#1a2332" />
                    <XAxis
                      dataKey="trade"
                      tick={{ fill: "#334155", fontSize: 9, fontFamily: "monospace" }}
                      tickLine={false}
                      axisLine={false}
                    />
                    <YAxis
                      tick={{ fill: "#334155", fontSize: 9, fontFamily: "monospace" }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) => `${v}bp`}
                    />
                    <Tooltip
                      contentStyle={{
                        background: "#0d1117",
                        border: "1px solid #1a2332",
                        borderRadius: "8px",
                        fontSize: "10px",
                        fontFamily: "monospace",
                      }}
                      labelStyle={{ color: "#64748b" }}
                      formatter={(value: number) => [`${value}bps`, "Cumulative"]}
                    />
                    <Line
                      type="monotone"
                      dataKey="cumulativeBps"
                      stroke="#f59e0b"
                      strokeWidth={1.5}
                      dot={false}
                      activeDot={{ r: 3, fill: "#f59e0b", stroke: "#0d1117", strokeWidth: 1.5 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}

            {chartData.length === 0 && (
              <div className="h-20 flex items-center justify-center border border-dashed border-[#1a2332] rounded-lg">
                <p className="text-[10px] font-mono text-[#334155]">no trades recorded</p>
              </div>
            )}

            {/* Risk Policy */}
            {policy && (
              <div className="border-t border-[#1a2332] pt-3 space-y-2">
                <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider">
                  Risk Policy
                </p>
                <div className="grid grid-cols-2 gap-x-6 gap-y-1.5">
                  <PolicyRow label="Max Position" value={`$${Number(policy.maxPositionUSD).toLocaleString()}`} />
                  <PolicyRow label="Max Drawdown" value={`${Number(policy.maxDrawdownBps) / 100}%`} />
                  <PolicyRow label="Min Conviction" value={`${policy.minConvictionThreshold}/100`} />
                  <PolicyRow label="Daily Limit" value={`${policy.maxDailyTradeCount} trades`} />
                </div>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function PolicyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between items-center">
      <span className="text-[10px] font-mono text-[#334155]">{label}</span>
      <span className="text-[10px] font-mono text-[#64748b] tabular-nums">{value}</span>
    </div>
  );
}
