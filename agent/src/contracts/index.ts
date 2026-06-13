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
  encodePacked,
  keccak256,
  encodeAbiParameters,
  parseAbiParameters,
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
    default: { http: ["https://rpc.mantle.xyz"] },
  },
  blockExplorers: {
    default: { name: "Mantle Explorer", url: "https://mantlescan.xyz" },
  },
});

// Lazy-initialized clients (only created when needed)
let _publicClient: PublicClient | null = null;
let _agentWalletClient: WalletClient | null = null;

export function getPublicClient(): PublicClient {
  if (!_publicClient) {
    _publicClient = createPublicClient({
      chain: mantleSepolia,
      transport: http(config.mantle.sepolia.rpcUrl()),
    }) as PublicClient;
  }
  return _publicClient;
}

export function getAgentWalletClient(): WalletClient {
  if (!_agentWalletClient) {
    const account = privateKeyToAccount(config.wallets.agentPrivateKey());
    _agentWalletClient = createWalletClient({
      account,
      chain: mantleSepolia,
      transport: http(config.mantle.sepolia.rpcUrl()),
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
  const chainId = mantleSepolia.id;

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
  return encodeAbiParameters(
    parseAbiParameters([
      "uint256 agentId",
      "address agentWallet",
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
 * Build the commitHash from encoded payload + blockNumber + salt.
 * commitHash = keccak256(abi.encode(keccak256(payload), blockNumber, salt))
 * Must match NexusDecisionLog.sol reveal verification.
 */
export function buildCommitHash(
  encodedPayload: `0x${string}`,
  blockNumber: bigint,
  salt: `0x${string}`
): `0x${string}` {
  const payloadHash = keccak256(encodedPayload);
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters("bytes32 payloadHash, uint256 blockNumber, bytes32 salt"),
      [payloadHash, blockNumber, salt]
    )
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

  // Encode the payload and compute hashes
  const encodedPayload = encodeTradeIntent(intent);
  const payloadHash = keccak256(encodedPayload);
  const salt = randomSalt();

  // We need the current block number to build the commitHash
  const currentBlock = await client.getBlockNumber();
  // Note: actual blockNumber used in contract is block.number at tx execution
  // We'll recompute after the tx is mined
  const commitHash = buildCommitHash(encodedPayload, currentBlock, salt);

  // DECISION_TYPE: keccak256("TRADE")
  const decisionType = keccak256(encodePacked(["string"], ["TRADE"]));

  console.log(`[Contracts] Submitting commitDecision for agent ${intent.agentId}...`);
  console.log(`[Contracts] commitHash: ${commitHash}`);

  const hash = await walletClient.writeContract({
    account,
    chain: mantleSepolia,
    address: contractAddress,
    abi,
    functionName: "commitDecision",
    args: [
      intent.agentId,
      decisionType,
      commitHash,
      payloadHash,
      payloadURI,
      agentSig,
      {
        agentId: intent.agentId,
        agentWallet: intent.agentWallet,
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

  const receipt = await client.waitForTransactionReceipt({ hash });

  // Get seq from event logs
  let seq = 1n;
  for (const log of receipt.logs) {
    // DecisionCommitted(agentId, commitHash, payloadHash, seq, decisionType, payloadURI, blockNumber, timestamp)
    if (log.topics.length >= 4) {
      try {
        seq = BigInt(log.topics[3] ?? "0x1");
      } catch {
        // ignore parsing errors
      }
      break;
    }
  }

  const txBlock = receipt.blockNumber;

  // Recompute commitHash with actual block number from tx
  const actualCommitHash = buildCommitHash(encodedPayload, txBlock, salt);

  console.log(`[Contracts] Committed at block ${txBlock} seq=${seq}`);

  return {
    commitHash: actualCommitHash,
    payloadHash,
    seq,
    blockNumber: txBlock,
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
    chain: mantleSepolia,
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

  await client.waitForTransactionReceipt({ hash });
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
    chain: mantleSepolia,
    address: contractAddress,
    abi,
    functionName: "recordOutcome",
    args: [agentId, seq, BigInt(score), exitTxHash, feedbackURI],
  });

  await client.waitForTransactionReceipt({ hash });
  console.log(`[Contracts] recordOutcome confirmed: ${hash}`);
  return hash;
}

/**
 * Validate a trade intent against the RiskRouter policies.
 * Returns { approved, reason }.
 */
export async function validateTrade(
  intent: TradeIntent,
  agentSig: Hash
): Promise<{ approved: boolean; reason: string }> {
  const client = getPublicClient();
  const abi = loadAbi("RiskRouter");

  try {
    const result = await client.readContract({
      address: config.contracts.riskRouter() as Address,
      abi,
      functionName: "validateTrade",
      args: [
        intent.agentId,
        {
          agentId: intent.agentId,
          agentWallet: intent.agentWallet,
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
        agentSig,
      ],
    }) as [boolean, string];

    return { approved: result[0], reason: result[1] };
  } catch (error) {
    // If RiskRouter reverts (e.g., agent not registered), treat as validation failure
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
    chain: mantleSepolia,
    address: config.contracts.riskRouter() as Address,
    abi,
    functionName: "recordTrade",
    args: [agentId, positionUSD, BigInt(pnlBps)],
  });

  await client.waitForTransactionReceipt({ hash });
  console.log(`[Contracts] recordTrade in RiskRouter confirmed: ${hash}`);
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
