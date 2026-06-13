import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Format basis points (int128) as a percentage string. e.g. 150 -> "+1.50%" */
export function formatBps(bps: bigint | number): string {
  const n = typeof bps === "bigint" ? Number(bps) : bps;
  const sign = n >= 0 ? "+" : "";
  return `${sign}${(n / 100).toFixed(2)}%`;
}

/** Short hex: 0x1234...abcd */
export function shortHex(hex: string, chars = 6): string {
  if (!hex || hex.length <= chars * 2 + 2) return hex;
  return `${hex.slice(0, chars + 2)}...${hex.slice(-chars)}`;
}

/** Format a Unix timestamp (seconds) to a readable string */
export function formatTs(ts: bigint | number): string {
  const t = typeof ts === "bigint" ? Number(ts) : ts;
  if (t === 0) return "—";
  return new Date(t * 1000).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Mantlescan URL for a tx hash */
export function mantlescanTx(hash: string, chainId: number = 5003): string {
  const base =
    chainId === 5000
      ? "https://explorer.mantle.xyz"
      : "https://explorer.sepolia.mantle.xyz";
  return `${base}/tx/${hash}`;
}

/** Mantlescan URL for an address */
export function mantlescanAddr(addr: string, chainId: number = 5003): string {
  const base =
    chainId === 5000
      ? "https://explorer.mantle.xyz"
      : "https://explorer.sepolia.mantle.xyz";
  return `${base}/address/${addr}`;
}

/** Determine signal direction text */
export function signalLabel(value: number): "BULLISH" | "BEARISH" | "NEUTRAL" {
  if (value > 0.05) return "BULLISH";
  if (value < -0.05) return "BEARISH";
  return "NEUTRAL";
}

/** Color class for PnL basis points */
export function pnlColor(bps: bigint | number): string {
  const n = typeof bps === "bigint" ? Number(bps) : bps;
  if (n > 0) return "text-emerald-400";
  if (n < 0) return "text-red-400";
  return "text-gray-400";
}

/** Conviction color gradient */
export function convictionColor(score: number): string {
  if (score >= 75) return "text-emerald-400";
  if (score >= 50) return "text-yellow-400";
  return "text-red-400";
}
