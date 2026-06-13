/**
 * NEXUS Contract Interactions
 *
 * Wraps viem read/write calls to all deployed NEXUS contracts:
 *   - AgentIdentity (ERC-8004 identity registration)
 *   - NexusDecisionLog (commit-reveal cycle)
 *   - RiskRouter (trade validation)
 *   - ReputationHelper (on-chain outcome posting)
 *
 * All contract ABIs loaded from contracts/abis/*.json
 * All contract addresses loaded from .env
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  defineChain,
  keccak256,
  encodeAbiParameters,
  parseAbiParameters,
  decodeEventLog,
  type Hash,
  type Address,
  type WalletClient,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";
import type { TradeIntent, CommitRecord } from "../types/index.js";
import { randomSalt } from "../utils/encoding.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ABIS_DIR = join(__dirname, "../../../../contracts/abis");

function loadAbi(name: string): readonly unknown[] {
  const filePath = join(ABIS_DIR, `${name}.json`);
  const raw = readFileSync(filePath, "utf-8");
  return JSON.parse(raw) as readonly unknown[];
}

// Mantle Sepolia chain definition
export const mantleSepolia = defineChain({
  id: 5003,
  name: "Mantle Sepolia",
  nativeCurrency: { name: "MNT", symbol: "MNT", decimals: 18 },
  rpcUrls: {
    default: { http: [config.mantle.sepolia.rpcUrl()] },
  },
  blockExplorers: {
    default: { name: "Mantle Sepolia Explorer", url: "https://sepolia.mantlescan.xyz" },
  },
});

// Mantle Mainnet chain definition
export const mantleMainnet = defineChain({
  id: 5000,
  name: "Mantle",
  nativeCurrency: { name: "MNT", symbol: "MNT", decimals: 18 },
  rpcUrls: {
    default: { http: [config.mantle.mainnet.rpcUrl()] },
  },
  blockExplorers: {
    default: { name: "Mantle Explorer", url: "https://mantlescan.xyz" },
  },
});

// The active chain follows config.network so swaps and writes target the same network
// the RPC and registries point at (fixes the mainnet-address-on-Sepolia split-brain).
export const activeChain = config.network === "mainnet" ? mantleMainnet : mantleSepolia;
const activeRpcUrl = config.network === "mainnet"
  ? config.mantle.mainnet.rpcUrl()
  : config.mantle.sepolia.rpcUrl();

/**
 * Retry wrapper for receipt/log reads on Mantle. Mantle's indexer lags briefly after a
 * tx is mined; bare waitForTransactionReceipt then throws "no matching receipts found" /
 * "could not be found" and crashes the cycle mid-flight. See KNOWN-RPC-ISSUES.md.
 */
export async function withRpcRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 5,
  delayMs = 2_000
): Promise<T> {
  const retryable = [
    "no matching receipts found",
    "could not be found",
    "Transaction receipt with hash",
    "missing trie node",
  ];
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRetryable = retryable.some((m) => msg.includes(m));
      if (!isRetryable || attempt === maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, delayMs * attempt));
    }
  }
  throw lastError;
}

// Lazy-initialized clients (only created when needed)
let _publicClient: PublicClient | null = null;
let _agentWalletClient: WalletClient | null = null;

export function getPublicClient(): PublicClient {
  if (!_publicClient) {
    _publicClient = createPublicClient({
      chain: activeChain,
      transport: http(activeRpcUrl),
    }) as PublicClient;
  }
  return _publicClient;
}

export function getAgentWalletClient(): WalletClient {
  if (!_agentWalletClient) {
    const account = privateKeyToAccount(config.wallets.agentPrivateKey());
    _agentWalletClient = createWalletClient({
      account,
      chain: activeChain,
      transport: http(activeRpcUrl),
    });
  }
  return _agentWalletClient;
}

export function getAgentAddress(): Address {
  const account = privateKeyToAccount(config.wallets.agentPrivateKey());
  return account.address;
}

/**
 * EIP-712 TradeIntent types for viem signTypedData
 * Must match NexusDecisionLog.sol TRADE_INTENT_TYPEHASH exactly
 */
export const TRADE_INTENT_TYPES = {
  TradeIntent: [
    { name: "agentId", type: "uint256" },
    { name: "agentWallet", type: "address" },
    { name: "decisionType", type: "bytes32" },
    { name: "pair", type: "bytes32" },
    { name: "action", type: "bytes32" },
    { name: "amountUsdScaled", type: "uint256" },
    { name: "conviction", type: "uint8" },
    { name: "alloraWeightBps", type: "uint32" },
    { name: "nansenWeightBps", type: "uint32" },
    { name: "elfaWeightBps", type: "uint32" },
    { name: "maxSlippageBps", type: "uint32" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint64" },
    { name: "debateTranscriptHash", type: "bytes32" },
  ],
} as const;

/**
 * Sign a TradeIntent with EIP-712 using the agent wallet.
 * Domain must match NexusDecisionLog.sol (name="NexusDecisionLog", version="1")
 */
export async function signTradeIntent(
  intent: TradeIntent,
  nexusDecisionLogAddress: Address
): Promise<Hash> {
  const walletClient = getAgentWalletClient();
  const chainId = activeChain.id;

  const account = privateKeyToAccount(config.wallets.agentPrivateKey());

  const signature = await walletClient.signTypedData({
    account,
    domain: {
      name: "NexusDecisionLog",
      version: "1",
      chainId,
      verifyingContract: nexusDecisionLogAddress,
    },
    types: TRADE_INTENT_TYPES,
    primaryType: "TradeIntent",
    message: {
      agentId: intent.agentId,
      agentWallet: intent.agentWallet,
      decisionType: intent.decisionType,
      pair: intent.pair,
      action: intent.action,
      amountUsdScaled: intent.amountUsdScaled,
      conviction: intent.conviction,
      alloraWeightBps: intent.alloraWeightBps,
      nansenWeightBps: intent.nansenWeightBps,
      elfaWeightBps: intent.elfaWeightBps,
      maxSlippageBps: intent.maxSlippageBps,
      nonce: intent.nonce,
      deadline: intent.deadline,
      debateTranscriptHash: intent.debateTranscriptHash,
    },
  });

  return signature;
}

/**
 * ABI-encode a TradeIntent to bytes (matches abi.encode(TradeIntent) in Solidity)
 */
export function encodeTradeIntent(intent: TradeIntent): `0x${string}` {
  // NOTE: field order MUST match NexusDecisionLog.TradeIntent exactly so the contract's
  // abi.decode(payload, (TradeIntent)) in revealDecision reproduces the same struct.
  return encodeAbiParameters(
    parseAbiParameters([
      "uint256 agentId",
      "address agentWallet",
      "bytes32 decisionType",
      "bytes32 pair",
      "bytes32 action",
      "uint256 amountUsdScaled",
      "uint8 conviction",
      "uint32 alloraWeightBps",
      "uint32 nansenWeightBps",
      "uint32 elfaWeightBps",
      "uint32 maxSlippageBps",
      "uint64 nonce",
      "uint64 deadline",
      "bytes32 debateTranscriptHash",
    ].join(", ")),
    [
      intent.agentId,
      intent.agentWallet,
      intent.decisionType,
      intent.pair,
      intent.action,
      intent.amountUsdScaled,
      intent.conviction,
      intent.alloraWeightBps,
      intent.nansenWeightBps,
      intent.elfaWeightBps,
      intent.maxSlippageBps,
      intent.nonce,
      intent.deadline,
      intent.debateTranscriptHash,
    ]
  );
}

/**
 * Get the current nonce for an agent from NexusDecisionLog
 */
export async function getAgentNonce(agentId: bigint, decisionType: `0x${string}`): Promise<bigint> {
  const client = getPublicClient();
  const abi = loadAbi("NexusDecisionLog");

  const nonce = await client.readContract({
    address: config.contracts.nexusDecisionLog() as Address,
    abi,
    functionName: "nonces",
    args: [agentId, decisionType],
  }) as bigint;

  return nonce;
}

/**
 * Submit a commit to NexusDecisionLog on-chain.
 * Called by agentWallet before executing the swap.
 *
 * Returns: { seq, txHash }
 */
export async function commitDecision(
  intent: TradeIntent,
  agentSig: Hash,
  payloadURI: string
): Promise<CommitRecord> {
  const client = getPublicClient();
  const walletClient = getAgentWalletClient();
  const account = privateKeyToAccount(config.wallets.agentPrivateKey());
  const abi = loadAbi("NexusDecisionLog");
  const contractAddress = config.contracts.nexusDecisionLog() as Address;

  // Encode the payload (must equal the bytes the contract abi.decodes at reveal).
  const encodedPayload = encodeTradeIntent(intent);
  const payloadHash = keccak256(encodedPayload);
  const salt = randomSalt();

  // The commitHash is now derived ON-CHAIN as keccak256(eip712IntentHash, salt) — no block
  // number. The agent does NOT compute or supply it; it reads it back from the event.
  const decisionType = intent.decisionType;

  console.log(`[Contracts] Submitting commitDecision for agent ${intent.agentId}...`);

  const hash = await walletClient.writeContract({
    account,
    chain: activeChain,
    address: contractAddress,
    abi,
    functionName: "commitDecision",
    args: [
      intent.agentId,
      decisionType,
      salt,
      payloadURI,
      agentSig,
      {
        agentId: intent.agentId,
        agentWallet: intent.agentWallet,
        decisionType: intent.decisionType,
        pair: intent.pair,
        action: intent.action,
        amountUsdScaled: intent.amountUsdScaled,
        conviction: intent.conviction,
        alloraWeightBps: intent.alloraWeightBps,
        nansenWeightBps: intent.nansenWeightBps,
        elfaWeightBps: intent.elfaWeightBps,
        maxSlippageBps: intent.maxSlippageBps,
        nonce: intent.nonce,
        deadline: intent.deadline,
        debateTranscriptHash: intent.debateTranscriptHash,
      },
    ],
  });

  console.log(`[Contracts] commitDecision tx submitted: ${hash}`);

  const receipt = await withRpcRetry(() =>
    client.waitForTransactionReceipt({ hash, timeout: 60_000 })
  );

  // Decode the canonical seq + commitHash from the DecisionCommitted event rather than
  // guessing from raw topic positions (seq is a non-indexed data field, not topics[3]).
  let seq = 0n;
  let commitHash: `0x${string}` | null = null;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== contractAddress.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({ abi, data: log.data, topics: log.topics });
      if (decoded.eventName === "DecisionCommitted") {
        const args = decoded.args as unknown as { seq: bigint; commitHash: `0x${string}` };
        seq = args.seq;
        commitHash = args.commitHash;
        break;
      }
    } catch {
      // not the event we want — keep scanning
    }
  }

  if (commitHash === null || seq === 0n) {
    throw new Error("[Contracts] commitDecision: DecisionCommitted event not found in receipt");
  }

  console.log(`[Contracts] Committed at block ${receipt.blockNumber} seq=${seq} commitHash=${commitHash}`);

  return {
    commitHash,
    payloadHash,
    seq,
    blockNumber: receipt.blockNumber,
    salt,
    timestamp: Date.now(),
    encodedPayload,
  };
}

/**
 * Reveal a committed decision after trade exit.
 * Called by agentWallet after swap execution completes.
 */
export async function revealDecision(
  agentId: bigint,
  seq: bigint,
  encodedPayload: `0x${string}`,
  salt: `0x${string}`,
  exitTxHash: `0x${string}`,
  realizedPnlBps: number
): Promise<Hash> {
  const client = getPublicClient();
  const walletClient = getAgentWalletClient();
  const account = privateKeyToAccount(config.wallets.agentPrivateKey());
  const abi = loadAbi("NexusDecisionLog");
  const contractAddress = config.contracts.nexusDecisionLog() as Address;

  console.log(`[Contracts] Submitting revealDecision for agent ${agentId} seq=${seq}...`);
  console.log(`[Contracts] exitTxHash: ${exitTxHash} realizedPnlBps: ${realizedPnlBps}`);

  const hash = await walletClient.writeContract({
    account,
    chain: activeChain,
    address: contractAddress,
    abi,
    functionName: "revealDecision",
    args: [
      agentId,
      seq,
      encodedPayload,
      salt,
      exitTxHash,
      BigInt(realizedPnlBps),
    ],
  });

  await withRpcRetry(() => client.waitForTransactionReceipt({ hash, timeout: 60_000 }));
  console.log(`[Contracts] revealDecision confirmed: ${hash}`);
  return hash;
}

/**
 * Record the trade outcome on-chain (calls giveFeedback on ERC-8004 ReputationRegistry).
 * Called after reveal to anchor reputation to the verifiable trade outcome.
 */
export async function recordOutcome(
  agentId: bigint,
  seq: bigint,
  score: number,
  exitTxHash: `0x${string}`,
  feedbackURI: string
): Promise<Hash> {
  const client = getPublicClient();
  const walletClient = getAgentWalletClient();
  const account = privateKeyToAccount(config.wallets.agentPrivateKey());
  const abi = loadAbi("NexusDecisionLog");
  const contractAddress = config.contracts.nexusDecisionLog() as Address;

  console.log(`[Contracts] Recording outcome for agent ${agentId} seq=${seq} score=${score}...`);

  const hash = await walletClient.writeContract({
    account,
    chain: activeChain,
    address: contractAddress,
    abi,
    functionName: "recordOutcome",
    args: [agentId, seq, BigInt(score), exitTxHash, feedbackURI],
  });

  await withRpcRetry(() => client.waitForTransactionReceipt({ hash, timeout: 60_000 }));
  console.log(`[Contracts] recordOutcome confirmed: ${hash}`);
  return hash;
}

/**
 * Pre-flight RiskRouter check against the agent's policy.
 *
 * Uses the read-only `validateTradeParams` view (NOT the state-mutating `validateTrade`).
 * Calling the mutating `validateTrade` via eth_call would silently discard its state
 * changes (including the drawdown auto-pause) and emit no events on-chain, so the
 * guardrail it claims to enforce would never actually fire. The mutating gate belongs
 * to `recordTrade`, which the agent calls via writeContract after the swap.
 *
 * Returns { approved, reason }. Returns true when RiskRouter is not configured so a
 * pre-deployment run still exercises the rest of the pipeline (the on-chain commit path
 * remains the source of truth).
 */
export async function validateTrade(
  intent: TradeIntent,
  _agentSig: Hash
): Promise<{ approved: boolean; reason: string }> {
  const client = getPublicClient();
  const abi = loadAbi("RiskRouter");

  // Clamp conviction to the contract's 0-100 range (uint8 policy comparison).
  const conviction = Math.min(100, Math.max(0, Number(intent.conviction)));

  try {
    const result = await client.readContract({
      address: config.contracts.riskRouter() as Address,
      abi,
      functionName: "validateTradeParams",
      args: [intent.agentId, intent.amountUsdScaled, conviction],
    }) as readonly [boolean, string];

    return { approved: result[0], reason: result[1] };
  } catch (error) {
    // If RiskRouter reverts (e.g., agent not registered), treat as validation failure.
    const msg = (error as Error).message ?? "RiskRouter validation error";
    console.error("[Contracts] validateTrade error:", msg);
    return { approved: false, reason: msg };
  }
}

/**
 * Record the trade result in RiskRouter (for drawdown tracking).
 * Must be called by agentWallet after trade exit.
 */
export async function recordTradeInRiskRouter(
  agentId: bigint,
  positionUSD: bigint,
  pnlBps: number
): Promise<Hash> {
  const client = getPublicClient();
  const walletClient = getAgentWalletClient();
  const account = privateKeyToAccount(config.wallets.agentPrivateKey());
  const abi = loadAbi("RiskRouter");

  const hash = await walletClient.writeContract({
    account,
    chain: activeChain,
    address: config.contracts.riskRouter() as Address,
    abi,
    functionName: "recordTrade",
    args: [agentId, positionUSD, BigInt(pnlBps)],
  });

  await withRpcRetry(() => client.waitForTransactionReceipt({ hash, timeout: 60_000 }));
  console.log(`[Contracts] recordTrade in RiskRouter confirmed: ${hash}`);
  return hash;
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/**
 * Read on-chain signal weights from NexusWeightOracle for an agent.
 * Returns null when the oracle is not configured/initialized so the caller can fall back
 * to its defaults (never silently fabricate weights). Bps fields sum to 10_000.
 */
export async function getOnChainWeights(
  agentId: bigint
): Promise<{ alloraBps: number; nansenBps: number; elfaBps: number } | null> {
  const oracleAddr = config.contracts.nexusWeightOracle;
  if (!oracleAddr || oracleAddr.toLowerCase() === ZERO_ADDRESS) return null;

  try {
    const client = getPublicClient();
    const abi = loadAbi("NexusWeightOracle");
    const w = (await client.readContract({
      address: oracleAddr as Address,
      abi,
      functionName: "getWeights",
      args: [agentId],
    })) as { alloraWeight: number; nansenWeight: number; elfaWeight: number; lastUpdateTime: bigint };

    // lastUpdateTime == 0 means uninitialized -> fall back to defaults.
    if (!w || BigInt(w.lastUpdateTime) === 0n) return null;
    return {
      alloraBps: Number(w.alloraWeight),
      nansenBps: Number(w.nansenWeight),
      elfaBps: Number(w.elfaWeight),
    };
  } catch (error) {
    console.warn("[Contracts] getOnChainWeights failed:", (error as Error).message);
    return null;
  }
}

/**
 * Record per-signal accuracy for a closed trade on NexusWeightOracle so weights evolve
 * on-chain. No-op (returns null) when the oracle is not configured. Must be called by the
 * agent wallet (the contract enforces onlyAgentWallet).
 */
export async function recordWeightOutcome(
  agentId: bigint,
  tradeId: `0x${string}`,
  alloraCorrect: boolean,
  nansenCorrect: boolean,
  elfaCorrect: boolean,
  realizedPnlBps: number
): Promise<Hash | null> {
  const oracleAddr = config.contracts.nexusWeightOracle;
  if (!oracleAddr || oracleAddr.toLowerCase() === ZERO_ADDRESS) return null;

  const client = getPublicClient();
  const walletClient = getAgentWalletClient();
  const account = privateKeyToAccount(config.wallets.agentPrivateKey());
  const abi = loadAbi("NexusWeightOracle");

  const hash = await walletClient.writeContract({
    account,
    chain: activeChain,
    address: oracleAddr as Address,
    abi,
    functionName: "recordTradeOutcome",
    args: [agentId, tradeId, alloraCorrect, nansenCorrect, elfaCorrect, BigInt(realizedPnlBps)],
  });

  await withRpcRetry(() => client.waitForTransactionReceipt({ hash, timeout: 60_000 }));
  console.log(`[Contracts] NexusWeightOracle.recordTradeOutcome confirmed: ${hash}`);
  return hash;
}

/**
 * Get the registered agent wallet address from AgentIdentity contract.
 */
export async function getAgentWalletAddress(agentId: bigint): Promise<Address> {
  const client = getPublicClient();
  const abi = loadAbi("AgentIdentity");

  const wallet = await client.readContract({
    address: config.contracts.agentIdentity() as Address,
    abi,
    functionName: "getAgentWallet",
    args: [agentId],
  }) as Address;

  return wallet;
}

/**
 * Check if agent is paused in RiskRouter (drawdown cap hit).
 */
export async function isAgentPaused(agentId: bigint): Promise<boolean> {
  const client = getPublicClient();
  const abi = loadAbi("RiskRouter");

  const paused = await client.readContract({
    address: config.contracts.riskRouter() as Address,
    abi,
    functionName: "isAgentPaused",
    args: [agentId],
  }) as boolean;

  return paused;
}
