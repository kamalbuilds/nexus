/**
 * viem public client for Mantle Sepolia.
 * Used for all on-chain reads (getLogs, readContract).
 *
 * Retry wrapper is defined here for use across all receipt/log queries.
 * Non-mainnet chains (Mantle) have known RPC lag — see KNOWN-RPC-ISSUES.md.
 */

import { createPublicClient, http, type PublicClient } from "viem";
import { mantleSepolia, mantleMainnet } from "./contracts";

const SEPOLIA_RPC = process.env.NEXT_PUBLIC_MANTLE_SEPOLIA_RPC ?? "https://rpc.sepolia.mantle.xyz";
const MAINNET_RPC = process.env.NEXT_PUBLIC_MANTLE_MAINNET_RPC ?? "https://rpc.mantle.xyz";

export const sepoliaClient: PublicClient = createPublicClient({
  chain: mantleSepolia as Parameters<typeof createPublicClient>[0]["chain"],
  transport: http(SEPOLIA_RPC, {
    timeout: 30_000,
    retryCount: 3,
    retryDelay: 1_500,
  }),
});

export const mainnetClient: PublicClient = createPublicClient({
  chain: mantleMainnet as Parameters<typeof createPublicClient>[0]["chain"],
  transport: http(MAINNET_RPC, {
    timeout: 30_000,
    retryCount: 3,
    retryDelay: 1_500,
  }),
});

export function getPublicClient(chainId?: number): PublicClient {
  if (chainId === 5000) return mainnetClient;
  return sepoliaClient;
}

/**
 * Retry wrapper for receipt/log reads on Mantle Sepolia.
 * Handles known indexer lag errors documented in KNOWN-RPC-ISSUES.md.
 */
export async function withRpcRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 5,
  delayMs = 2_000
): Promise<T> {
  const retryableMessages = [
    "no matching receipts found",
    "could not be found",
    "Transaction receipt with hash",
    "missing trie node",
    "execution reverted",
  ];

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRetryable = retryableMessages.some((m) => msg.includes(m));
      if (!isRetryable || attempt === maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, delayMs * attempt));
    }
  }
  throw lastError;
}
