/**
 * Encoding utilities for NEXUS agent runtime
 */

/**
 * Convert a Buffer or Uint8Array to a 0x-prefixed hex string (bytes32 compatible)
 */
export function encodeHex(bytes: Buffer | Uint8Array): `0x${string}` {
  const hex = Buffer.from(bytes).toString("hex");
  return `0x${hex.padStart(64, "0")}` as `0x${string}`;
}

/**
 * Convert a string to bytes32 (right-padded with zeros)
 */
export function stringToBytes32(str: string): `0x${string}` {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(str.slice(0, 32));
  const padded = new Uint8Array(32);
  padded.set(encoded);
  return `0x${Buffer.from(padded).toString("hex")}` as `0x${string}`;
}

/**
 * Generate a cryptographically random 32-byte salt
 */
export function randomSalt(): `0x${string}` {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${Buffer.from(bytes).toString("hex")}` as `0x${string}`;
}

/**
 * Format a bigint value as a human-readable USD amount from scaled (x1e6)
 */
export function formatUsdScaled(scaled: bigint): string {
  const whole = scaled / 1_000_000n;
  const frac = scaled % 1_000_000n;
  return `$${whole}.${frac.toString().padStart(6, "0").slice(0, 2)}`;
}

/**
 * Convert bps to percentage string
 */
export function bpsToPercent(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}
