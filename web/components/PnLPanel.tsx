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

  // Build chart data from trade history (cumulative PnL over time)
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
          <CardTitle>PnL + Trade History</CardTitle>
          <div className="flex items-center gap-2">
            {isPaused && <Badge variant="danger">PAUSED</Badge>}
            {policy?.active && !isPaused && <Badge variant="success">ACTIVE</Badge>}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {!hasAgent && (
          <div className="text-center py-4">
            <p className="text-sm text-yellow-400 font-medium mb-1">RiskRouter not deployed</p>
            <p className="text-xs text-gray-500">Set NEXT_PUBLIC_RISK_ROUTER_ADDRESS</p>
          </div>
        )}

        {hasAgent && loading && (
          <div className="space-y-3 animate-pulse">
            <div className="h-20 bg-gray-800 rounded" />
            <div className="h-4 bg-gray-800 rounded w-3/4" />
          </div>
        )}

        {hasAgent && error && (
          <p className="text-xs text-red-400">{error}</p>
        )}

        {hasAgent && !loading && (
          <div className="space-y-5">
            {/* Cumulative PnL */}
            <div className="grid grid-cols-3 gap-4">
              <div>
                <p className="text-xs text-gray-500 mb-1">Cumulative PnL</p>
                <p className={`font-mono text-2xl font-bold ${pnlColor(cumulativePnL)}`}>
                  {formatBps(cumulativePnL)}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-500 mb-1">Total Trades</p>
                <p className="font-mono text-2xl font-bold text-gray-200">
                  {tradeHistory.length}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-500 mb-1">Today</p>
                <p className="font-mono text-2xl font-bold text-gray-200">
                  {todayTradeCount}
                  {policy && (
                    <span className="text-sm text-gray-500">
                      /{policy.maxDailyTradeCount}
                    </span>
                  )}
                </p>
              </div>
            </div>

            {/* Chart */}
            {chartData.length > 1 && (
              <div className="h-36">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1f2937" />
                    <XAxis
                      dataKey="trade"
                      tick={{ fill: "#6b7280", fontSize: 10 }}
                      tickLine={false}
                      axisLine={false}
                    />
                    <YAxis
                      tick={{ fill: "#6b7280", fontSize: 10 }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) => `${v}bps`}
                    />
                    <Tooltip
                      contentStyle={{
                        background: "#111827",
                        border: "1px solid #374151",
                        borderRadius: "8px",
                        fontSize: "11px",
                      }}
                      labelStyle={{ color: "#9ca3af" }}
                      formatter={(value: number) => [`${value}bps`, "Cumulative PnL"]}
                    />
                    <Line
                      type="monotone"
                      dataKey="cumulativeBps"
                      stroke="#3b82f6"
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}

            {chartData.length === 0 && (
              <div className="h-24 flex items-center justify-center border border-dashed border-white/10 rounded-lg">
                <p className="text-xs text-gray-500">No trades recorded yet</p>
              </div>
            )}

            {/* Risk Policy */}
            {policy && (
              <div className="border-t border-white/5 pt-4 space-y-2">
                <p className="text-xs text-gray-500 uppercase tracking-wider">Risk Policy</p>
                <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-gray-500">Max Position</span>
                    <span className="text-gray-300 font-mono">${Number(policy.maxPositionUSD).toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">Max Drawdown</span>
                    <span className="text-gray-300 font-mono">{Number(policy.maxDrawdownBps) / 100}%</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">Min Conviction</span>
                    <span className="text-gray-300 font-mono">{policy.minConvictionThreshold}/100</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">Daily Limit</span>
                    <span className="text-gray-300 font-mono">{policy.maxDailyTradeCount} trades</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
