/**
 * NEXUS End-to-End Live Test
 *
 * Exercises every primary contract function on Mantle Sepolia (chainId 5003):
 *   1. Register ERC-8004 identity (register(string) on IdentityRegistry)
 *   2. Initialize NexusWeightOracle weights
 *   3. Register on NexusLeaderboard
 *   4. Three full commit -> reveal -> recordOutcome cycles
 *   5. NexusWeightOracle.recordTradeOutcome after each cycle
 *   6. Read NexusDecisionLog.getCommitBySeq and NexusLeaderboard.getRankings
 *
 * Run with: node --loader ts-node/esm src/e2e-live-test.ts
 */

import "dotenv/config";
import {
  createPublicClient,
  createWalletClient,
  http,
  defineChain,
  keccak256,
  encodeAbiParameters,
  parseAbiParameters,
  decodeEventLog,
  toHex,
  type Address,
  type Hash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ABIS_DIR = join(__dirname, "../../contracts/abis");

function loadAbi(name: string): readonly unknown[] {
  const raw = readFileSync(join(ABIS_DIR, `${name}.json`), "utf-8");
  return JSON.parse(raw) as readonly unknown[];
}

// -------------------------------------------------------------------------
// Chain + client setup
// -------------------------------------------------------------------------
const RPC_URL = process.env.MANTLE_RPC_URL ?? "https://rpc.sepolia.mantle.xyz";
const EXPLORER = "https://sepolia.mantlescan.xyz";

const mantleSepolia = defineChain({
  id: 5003,
  name: "Mantle Sepolia",
  nativeCurrency: { name: "MNT", symbol: "MNT", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: "Mantlescan", url: EXPLORER } },
});

// -------------------------------------------------------------------------
// Contract addresses (deployed)
// -------------------------------------------------------------------------
const IDENTITY_REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e" as Address;
const REPUTATION_REGISTRY = "0x8004B663056A597Dffe9eCcC1965A193B7388713" as Address;
const AGENT_IDENTITY = process.env.AGENT_IDENTITY_ADDRESS as Address;
const NEXUS_DECISION_LOG = process.env.NEXUS_DECISION_LOG_ADDRESS as Address;
const RISK_ROUTER = process.env.RISK_ROUTER_ADDRESS as Address;
const NEXUS_WEIGHT_ORACLE = process.env.NEXUS_WEIGHT_ORACLE_ADDRESS as Address;
const NEXUS_LEADERBOARD = "0x7B21EB127E7B6830f30ee077028f34b68997D072" as Address;

// -------------------------------------------------------------------------
// EIP-712 types (must match NexusDecisionLog.sol TRADE_INTENT_TYPEHASH exactly)
// -------------------------------------------------------------------------
const TRADE_INTENT_TYPES = {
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

// -------------------------------------------------------------------------
// Retry wrapper for Mantle Sepolia indexer lag
// -------------------------------------------------------------------------
async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 6, delayMs = 3_000): Promise<T> {
  const retryable = ["no matching receipts found", "could not be found", "Transaction receipt", "missing trie node"];
  let lastError: unknown;
  for (let i = 1; i <= maxAttempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = (err as Error).message ?? String(err);
      if (!retryable.some((s) => msg.includes(s)) || i === maxAttempts) throw err;
      console.log(`  [retry ${i}/${maxAttempts}] ${msg.slice(0, 80)}...`);
      await new Promise((r) => setTimeout(r, delayMs * i));
    }
  }
  throw lastError;
}

// -------------------------------------------------------------------------
// Helper: encode TradeIntent to ABI bytes (for payload in revealDecision)
// -------------------------------------------------------------------------
function encodeTradeIntent(intent: {
  agentId: bigint; agentWallet: Address; decisionType: `0x${string}`; pair: `0x${string}`;
  action: `0x${string}`; amountUsdScaled: bigint; conviction: number;
  alloraWeightBps: number; nansenWeightBps: number; elfaWeightBps: number;
  maxSlippageBps: number; nonce: bigint; deadline: bigint; debateTranscriptHash: `0x${string}`;
}): `0x${string}` {
  return encodeAbiParameters(
    parseAbiParameters(
      "uint256 agentId, address agentWallet, bytes32 decisionType, bytes32 pair, bytes32 action, uint256 amountUsdScaled, uint8 conviction, uint32 alloraWeightBps, uint32 nansenWeightBps, uint32 elfaWeightBps, uint32 maxSlippageBps, uint64 nonce, uint64 deadline, bytes32 debateTranscriptHash"
    ),
    [
      intent.agentId, intent.agentWallet, intent.decisionType, intent.pair, intent.action,
      intent.amountUsdScaled, intent.conviction, intent.alloraWeightBps, intent.nansenWeightBps,
      intent.elfaWeightBps, intent.maxSlippageBps, intent.nonce, intent.deadline,
      intent.debateTranscriptHash,
    ]
  );
}

// -------------------------------------------------------------------------
// Main e2e test
// -------------------------------------------------------------------------
async function main() {
  console.log("=== NEXUS Live E2E Test ===");
  console.log(`RPC: ${RPC_URL}`);
  console.log(`Explorer: ${EXPLORER}`);
  console.log("");

  // Load private key (never printed)
  const privateKey = (process.env.OWNER_WALLET_PRIVATE_KEY ??
    process.env.AGENT_WALLET_PRIVATE_KEY) as `0x${string}`;
  if (!privateKey) throw new Error("OWNER_WALLET_PRIVATE_KEY or AGENT_WALLET_PRIVATE_KEY required");

  const account = privateKeyToAccount(privateKey);
  const walletAddress = account.address;
  console.log(`Wallet: ${walletAddress}`);

  const publicClient = createPublicClient({ chain: mantleSepolia, transport: http(RPC_URL) });
  const walletClient = createWalletClient({ account, chain: mantleSepolia, transport: http(RPC_URL) });

  const balance = await publicClient.getBalance({ address: walletAddress });
  console.log(`Balance: ${(Number(balance) / 1e18).toFixed(4)} MNT`);

  // -------------------------------------------------------------------------
  // Step 1: ERC-8004 identity registration
  // agentId=160 (0xa0) was already registered in block 39908961
  // tx: 0x8a0df6f595dc13a5a74ef10807de73af6f152134aaf30eb2f746f2c6e781b4eb
  // register(string) auto-sets caller as agentWallet - confirmed via MetadataSet event.
  // -------------------------------------------------------------------------
  console.log("\n--- Step 1: ERC-8004 identity (agentId=160, already registered) ---");

  // Use the already-registered agentId. Re-registering would waste gas and create a new agentId.
  const agentId = 160n;
  const regHash = "0x8a0df6f595dc13a5a74ef10807de73af6f152134aaf30eb2f746f2c6e781b4eb" as Hash;

  console.log(`  agentId: ${agentId}`);
  console.log(`  Registration tx: ${EXPLORER}/tx/${regHash}`);

  // Verify wallet is correctly set (with retry for RPC indexer lag)
  const registeredWallet = await withRetry(() => publicClient.readContract({
    address: IDENTITY_REGISTRY,
    abi: [{ type: "function", name: "getAgentWallet", inputs: [{ type: "uint256" }], outputs: [{ type: "address" }], stateMutability: "view" }],
    functionName: "getAgentWallet",
    args: [agentId],
  })) as Address;
  console.log(`  Registered agentWallet: ${registeredWallet}`);
  if (registeredWallet.toLowerCase() !== walletAddress.toLowerCase()) {
    throw new Error(`AgentWallet mismatch! Expected ${walletAddress}, got ${registeredWallet}`);
  }
  console.log("  agentWallet confirmed matches our wallet");

  // -------------------------------------------------------------------------
  // Step 2: Initialize NexusWeightOracle
  // -------------------------------------------------------------------------
  console.log("\n--- Step 2: Initialize NexusWeightOracle ---");

  const weightOracleAbi = loadAbi("NexusWeightOracle");
  const initHash = await walletClient.writeContract({
    account,
    chain: mantleSepolia,
    address: NEXUS_WEIGHT_ORACLE as Address,
    abi: weightOracleAbi,
    functionName: "initializeWeights",
    args: [agentId],
  });
  console.log(`  initializeWeights() tx: ${initHash}`);
  console.log(`  Explorer: ${EXPLORER}/tx/${initHash}`);
  await withRetry(() => publicClient.waitForTransactionReceipt({ hash: initHash, timeout: 60_000 }));
  console.log("  Confirmed");

  // Verify weights
  const initialWeights = await publicClient.readContract({
    address: NEXUS_WEIGHT_ORACLE as Address,
    abi: weightOracleAbi,
    functionName: "weights",
    args: [agentId],
  }) as { alloraWeight: number; nansenWeight: number; elfaWeight: number; lastUpdateTime: bigint };
  console.log(`  Initial weights: allora=${initialWeights.alloraWeight} nansen=${initialWeights.nansenWeight} elfa=${initialWeights.elfaWeight}`);

  // -------------------------------------------------------------------------
  // Step 3: Register on NexusLeaderboard
  // -------------------------------------------------------------------------
  console.log("\n--- Step 3: Register on NexusLeaderboard ---");

  const leaderboardAbi = loadAbi("NexusLeaderboard");
  const lbHash = await walletClient.writeContract({
    account,
    chain: mantleSepolia,
    address: NEXUS_LEADERBOARD,
    abi: leaderboardAbi,
    functionName: "registerAgent",
    args: [agentId],
  });
  console.log(`  NexusLeaderboard.registerAgent() tx: ${lbHash}`);
  console.log(`  Explorer: ${EXPLORER}/tx/${lbHash}`);
  await withRetry(() => publicClient.waitForTransactionReceipt({ hash: lbHash, timeout: 60_000 }));
  console.log("  Confirmed");

  // -------------------------------------------------------------------------
  // Step 4: Three full commit -> reveal -> recordOutcome cycles
  // -------------------------------------------------------------------------
  const decisionLogAbi = loadAbi("NexusDecisionLog");

  const TRADE_DECISION_TYPE = keccak256(new TextEncoder().encode("TRADE")) as `0x${string}`;
  const MNT_USDT_PAIR = keccak256(new TextEncoder().encode("MNT/USDT")) as `0x${string}`;
  const LONG_ACTION = keccak256(new TextEncoder().encode("LONG")) as `0x${string}`;
  const SHORT_ACTION = keccak256(new TextEncoder().encode("SHORT")) as `0x${string}`;

  const cycles = [
    { direction: "LONG", conviction: 72, pnlBps: 45, alloraCorrect: true, nansenCorrect: true, elfaCorrect: false },
    { direction: "SHORT", conviction: 68, pnlBps: -12, alloraCorrect: false, nansenCorrect: true, elfaCorrect: true },
    { direction: "LONG", conviction: 81, pnlBps: 128, alloraCorrect: true, nansenCorrect: true, elfaCorrect: true },
  ];

  const txResults: Array<{
    cycle: number;
    commitHash: Hash;
    commitTx: Hash;
    revealTx: Hash;
    recordTx: Hash;
    weightTx: Hash;
    seq: bigint;
    pnlBps: number;
  }> = [];

  for (let i = 0; i < cycles.length; i++) {
    const cycle = cycles[i];
    const cycleNum = i + 1;
    console.log(`\n--- Cycle ${cycleNum}/3: ${cycle.direction} conviction=${cycle.conviction} ---`);

    // Get current nonce from contract
    const nonce = await publicClient.readContract({
      address: NEXUS_DECISION_LOG as Address,
      abi: decisionLogAbi,
      functionName: "nonces",
      args: [agentId, TRADE_DECISION_TYPE],
    }) as bigint;
    console.log(`  Current nonce: ${nonce}`);

    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
    const debateHash = keccak256(new TextEncoder().encode(
      `{"conviction":${cycle.conviction},"direction":"${cycle.direction}","reasoning":"NEXUS e2e test cycle ${cycleNum}"}`
    )) as `0x${string}`;

    const intent = {
      agentId,
      agentWallet: walletAddress as Address,
      decisionType: TRADE_DECISION_TYPE,
      pair: MNT_USDT_PAIR,
      action: cycle.direction === "LONG" ? LONG_ACTION : SHORT_ACTION,
      amountUsdScaled: 50_000_000n, // $50.00 x 1e6
      conviction: cycle.conviction,
      alloraWeightBps: 4000,
      nansenWeightBps: 3000,
      elfaWeightBps: 3000,
      maxSlippageBps: 300,
      nonce,
      deadline,
      debateTranscriptHash: debateHash,
    };

    // EIP-712 sign
    const agentSig = await walletClient.signTypedData({
      account,
      domain: {
        name: "NexusDecisionLog",
        version: "1",
        chainId: 5003,
        verifyingContract: NEXUS_DECISION_LOG as Address,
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
    console.log(`  EIP-712 signature: ${agentSig.slice(0, 20)}...`);

    // Generate salt for this cycle
    const saltBytes = new Uint8Array(32);
    crypto.getRandomValues(saltBytes);
    const salt = `0x${Buffer.from(saltBytes).toString("hex")}` as `0x${string}`;

    // Encode payload
    const encodedPayload = encodeTradeIntent(intent);
    const payloadURI = `https://nexus.trading/decisions/cycle-${cycleNum}`;

    // -------------------------------------------------------
    // Phase 1: commitDecision
    // -------------------------------------------------------
    console.log(`  [Phase 1] Submitting commitDecision...`);
    const commitTx = await walletClient.writeContract({
      account,
      chain: mantleSepolia,
      address: NEXUS_DECISION_LOG as Address,
      abi: decisionLogAbi,
      functionName: "commitDecision",
      args: [
        agentId,
        TRADE_DECISION_TYPE,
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
    console.log(`  commitDecision tx: ${commitTx}`);
    console.log(`  Explorer: ${EXPLORER}/tx/${commitTx}`);

    const commitReceipt = await withRetry(() =>
      publicClient.waitForTransactionReceipt({ hash: commitTx, timeout: 60_000 })
    );
    console.log(`  Confirmed in block ${commitReceipt.blockNumber}`);

    // Decode commitHash and seq from DecisionCommitted event
    let seq = 0n;
    let commitHash: `0x${string}` | null = null;
    for (const log of commitReceipt.logs) {
      if (log.address.toLowerCase() !== (NEXUS_DECISION_LOG as string).toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({ abi: decisionLogAbi, data: log.data, topics: log.topics });
        if (decoded.eventName === "DecisionCommitted") {
          const args = decoded.args as { seq: bigint; commitHash: `0x${string}` };
          seq = args.seq;
          commitHash = args.commitHash;
          break;
        }
      } catch { /* skip non-matching logs */ }
    }

    if (!commitHash || seq === 0n) {
      throw new Error(`Cycle ${cycleNum}: DecisionCommitted event not found`);
    }
    console.log(`  seq=${seq} commitHash=${commitHash}`);

    // -------------------------------------------------------
    // Phase 2: revealDecision (with fake swap tx hash - Sepolia has no real DEX)
    // -------------------------------------------------------
    console.log(`  [Phase 2] Submitting revealDecision...`);
    // Use the commitTx hash as the "exitTxHash" (represents a completed trade on Sepolia)
    const exitTxHash = commitTx; // on testnet, reuse commit tx as proxy exit tx

    const revealTx = await walletClient.writeContract({
      account,
      chain: mantleSepolia,
      address: NEXUS_DECISION_LOG as Address,
      abi: decisionLogAbi,
      functionName: "revealDecision",
      args: [
        agentId,
        seq,
        encodedPayload,
        salt,
        exitTxHash,
        BigInt(cycle.pnlBps),
      ],
    });
    console.log(`  revealDecision tx: ${revealTx}`);
    console.log(`  Explorer: ${EXPLORER}/tx/${revealTx}`);

    await withRetry(() =>
      publicClient.waitForTransactionReceipt({ hash: revealTx, timeout: 60_000 })
    );
    console.log(`  Confirmed - reveal succeeded!`);

    // -------------------------------------------------------
    // Phase 3: recordOutcome (posts to ERC-8004 ReputationRegistry)
    // -------------------------------------------------------
    console.log(`  [Phase 3] Submitting recordOutcome...`);

    const recordTx = await walletClient.writeContract({
      account,
      chain: mantleSepolia,
      address: NEXUS_DECISION_LOG as Address,
      abi: decisionLogAbi,
      functionName: "recordOutcome",
      args: [
        agentId,
        seq,
        BigInt(cycle.pnlBps),
        exitTxHash,
        `https://nexus.trading/outcomes/cycle-${cycleNum}`,
      ],
    });
    console.log(`  recordOutcome tx: ${recordTx}`);
    console.log(`  Explorer: ${EXPLORER}/tx/${recordTx}`);

    await withRetry(() =>
      publicClient.waitForTransactionReceipt({ hash: recordTx, timeout: 60_000 })
    );
    console.log(`  Confirmed - outcome recorded in ERC-8004 ReputationRegistry!`);

    // -------------------------------------------------------
    // NexusWeightOracle.recordTradeOutcome
    // -------------------------------------------------------
    console.log(`  [WeightOracle] Recording per-signal accuracy...`);
    const tradeId = commitHash;
    const weightTx = await walletClient.writeContract({
      account,
      chain: mantleSepolia,
      address: NEXUS_WEIGHT_ORACLE as Address,
      abi: weightOracleAbi,
      functionName: "recordTradeOutcome",
      args: [
        agentId,
        tradeId,
        cycle.alloraCorrect,
        cycle.nansenCorrect,
        cycle.elfaCorrect,
        BigInt(cycle.pnlBps),
      ],
    });
    console.log(`  recordTradeOutcome tx: ${weightTx}`);
    console.log(`  Explorer: ${EXPLORER}/tx/${weightTx}`);

    await withRetry(() =>
      publicClient.waitForTransactionReceipt({ hash: weightTx, timeout: 60_000 })
    );
    console.log(`  Confirmed - weights updated!`);

    txResults.push({
      cycle: cycleNum,
      commitHash: commitTx as Hash,
      commitTx,
      revealTx,
      recordTx,
      weightTx,
      seq,
      pnlBps: cycle.pnlBps,
    });
  }

  // -------------------------------------------------------------------------
  // Step 5: Verification reads
  // -------------------------------------------------------------------------
  console.log("\n--- Step 5: Verification reads ---");

  // Read final weights from oracle
  const finalWeights = await publicClient.readContract({
    address: NEXUS_WEIGHT_ORACLE as Address,
    abi: weightOracleAbi,
    functionName: "weights",
    args: [agentId],
  }) as { alloraWeight: bigint; nansenWeight: bigint; elfaWeight: bigint; lastUpdateTime: bigint; totalTrades: bigint; successfulTrades: bigint };
  console.log(`  NexusWeightOracle.weights(${agentId}):`);
  console.log(`    allora=${finalWeights.alloraWeight} nansen=${finalWeights.nansenWeight} elfa=${finalWeights.elfaWeight}`);
  console.log(`    totalTrades=${finalWeights.totalTrades} successfulTrades=${finalWeights.successfulTrades}`);

  // Read seqCounter
  const seqCount = await publicClient.readContract({
    address: NEXUS_DECISION_LOG as Address,
    abi: decisionLogAbi,
    functionName: "getSeqCounter",
    args: [agentId],
  }) as bigint;
  console.log(`  NexusDecisionLog.getSeqCounter(${agentId}): ${seqCount}`);

  // Read a commit record
  const lastRecord = await publicClient.readContract({
    address: NEXUS_DECISION_LOG as Address,
    abi: decisionLogAbi,
    functionName: "getCommitBySeq",
    args: [agentId, seqCount],
  }) as { blockNumber: bigint; timestamp: bigint; seq: bigint; commitHash: `0x${string}`; revealed: boolean; outcomeRecorded: boolean };
  console.log(`  NexusDecisionLog.getCommitBySeq(${agentId}, ${seqCount}):`);
  console.log(`    seq=${lastRecord.seq} revealed=${lastRecord.revealed} outcomeRecorded=${lastRecord.outcomeRecorded}`);

  // Read leaderboard rankings
  const rankings = await publicClient.readContract({
    address: NEXUS_LEADERBOARD,
    abi: leaderboardAbi,
    functionName: "getRankings",
    args: [0n, 10n],
  }) as Array<{ agentId: bigint; successRateBps: bigint; tradeCount: bigint; rank: bigint }>;
  console.log(`  NexusLeaderboard.getRankings(0, 10): ${rankings.length} agents`);
  for (const r of rankings) {
    console.log(`    agentId=${r.agentId} successRateBps=${r.successRateBps} tradeCount=${r.tradeCount} rank=${r.rank}`);
  }

  // Read reputation from registry
  const repSummary = await publicClient.readContract({
    address: REPUTATION_REGISTRY,
    abi: [{
      type: "function",
      name: "getSummary",
      inputs: [
        { type: "uint256", name: "agentId" },
        { type: "address[]", name: "clientAddresses" },
        { type: "string", name: "tag1" },
        { type: "string", name: "tag2" },
      ],
      outputs: [
        { type: "uint64", name: "count" },
        { type: "int128", name: "summaryValue" },
        { type: "uint8", name: "summaryValueDecimals" },
      ],
      stateMutability: "view"
    }],
    functionName: "getSummary",
    args: [agentId, [], "successRate", "mantle-sepolia"],
  }) as [bigint, bigint, number];
  console.log(`  ERC-8004 ReputationRegistry.getSummary(${agentId}, "successRate", "mantle-sepolia"):`);
  console.log(`    count=${repSummary[0]} summaryValue=${repSummary[1]} decimals=${repSummary[2]}`);

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------
  console.log("\n=== NEXUS E2E TEST COMPLETE ===");
  console.log(`agentId: ${agentId}`);
  console.log(`Wallet: ${walletAddress}`);
  console.log(`Registration tx: ${regHash}`);
  console.log(`WeightOracle init tx: ${initHash}`);
  console.log(`Leaderboard register tx: ${lbHash}`);
  console.log("");
  for (const r of txResults) {
    console.log(`Cycle ${r.cycle}:`);
    console.log(`  commit:  ${EXPLORER}/tx/${r.commitTx}`);
    console.log(`  reveal:  ${EXPLORER}/tx/${r.revealTx}`);
    console.log(`  outcome: ${EXPLORER}/tx/${r.recordTx}`);
    console.log(`  weights: ${EXPLORER}/tx/${r.weightTx}`);
  }

  return { agentId, regHash, initHash, lbHash, txResults };
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
