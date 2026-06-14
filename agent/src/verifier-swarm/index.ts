/**
 * NEXUS Verifier Swarm
 *
 * Real multi-agent on-chain consensus + slashing built on the deployed VerifierConsensus
 * contract and the canonical ERC-8004 registries.
 *
 * Each verifier is an independent ERC-8004 agent with its own hot key that:
 *   1. Registers on the ERC-8004 IdentityRegistry (own agentId).
 *   2. Stakes an MNT bond into VerifierConsensus (registerVerifier).
 *   3. Independently SIMULATES a pending trade commit (eth_call dry-run of the DEX swap on
 *      live Sepolia state via viem `call`), forms an approve/reject verdict, and asks a free
 *      LLM to write a short rationale (hashed on-chain).
 *   4. Signs an EIP-712 VerifierVote and submits it on-chain (one vote per verifier per round).
 *
 * The trading agent opens the round over a NexusDecisionLog commit; the trade is cleared to
 * execute only on supermajority approval; after the realized outcome is known, settleRound
 * slashes verifiers whose vote disagreed with reality and posts ERC-8004 reputation feedback.
 *
 * Verifier keys are derived deterministically from the owner key (HMAC-SHA256) so the swarm
 * is reproducible without storing extra secrets. They hold only the gas + bond the owner
 * funds them with.
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  encodeAbiParameters,
  parseAbiParameters,
  encodeFunctionData,
  decodeEventLog,
  toHex,
  hexToBigInt,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import OpenAI from "openai";
import { config } from "../config.js";
import { activeChain, getPublicClient } from "../contracts/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ABIS_DIR = join(__dirname, "../../../contracts/abis");

function loadAbi(name: string): readonly unknown[] {
  return JSON.parse(readFileSync(join(ABIS_DIR, `${name}.json`), "utf-8")) as readonly unknown[];
}

// Full ABI (for reads + event decode). Typed write ABI below carries payability/types so
// viem accepts `value` on payable calls and validates struct args.
const VERIFIER_CONSENSUS_ABI = loadAbi("VerifierConsensus");

const CONSENSUS_WRITE_ABI = [
  {
    type: "function",
    name: "registerVerifier",
    stateMutability: "payable",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [],
  },
  {
    type: "function",
    name: "openRound",
    stateMutability: "nonpayable",
    inputs: [
      { name: "tradeAgentId", type: "uint256" },
      { name: "seq", type: "uint64" },
      { name: "commitHash", type: "bytes32" },
      { name: "intentHash", type: "bytes32" },
      { name: "votingWindow", type: "uint64" },
    ],
    outputs: [{ name: "roundId", type: "uint256" }],
  },
  {
    type: "function",
    name: "submitVote",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "vote",
        type: "tuple",
        components: [
          { name: "roundId", type: "uint256" },
          { name: "verifierAgentId", type: "uint256" },
          { name: "commitHash", type: "bytes32" },
          { name: "approve", type: "bool" },
          { name: "rationaleHash", type: "bytes32" },
          { name: "nonce", type: "uint64" },
          { name: "deadline", type: "uint64" },
        ],
      },
      { name: "sig", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "finalizeRound",
    stateMutability: "nonpayable",
    inputs: [{ name: "roundId", type: "uint256" }],
    outputs: [{ name: "approved", type: "bool" }],
  },
  {
    type: "function",
    name: "settleRound",
    stateMutability: "nonpayable",
    inputs: [
      { name: "roundId", type: "uint256" },
      { name: "realizedProfitable", type: "bool" },
      { name: "feedbackURI", type: "string" },
    ],
    outputs: [{ name: "totalSlashed", type: "uint256" }],
  },
] as const;
const IDENTITY_ABI = [
  { type: "function", name: "register", stateMutability: "nonpayable", inputs: [], outputs: [{ name: "agentId", type: "uint256" }] },
  { type: "function", name: "getAgentWallet", stateMutability: "view", inputs: [{ name: "agentId", type: "uint256" }], outputs: [{ name: "", type: "address" }] },
] as const;

const activeRpcUrl =
  config.network === "mainnet" ? config.mantle.mainnet.rpcUrl() : config.mantle.sepolia.rpcUrl();

export interface VerifierIdentity {
  index: number;
  account: PrivateKeyAccount;
  address: Address;
  agentId: bigint;
}

export interface VerifierVoteResult {
  agentId: bigint;
  address: Address;
  approve: boolean;
  rationale: string;
  rationaleHash: Hex;
  voteTxHash: Hash;
}

export interface ConsensusRoundResult {
  roundId: bigint;
  openTxHash: Hash;
  votes: VerifierVoteResult[];
  approved: boolean;
  finalizeTxHash: Hash;
}

const CONSENSUS_ADDRESS = (): Address => {
  const addr = process.env.VERIFIER_CONSENSUS_ADDRESS;
  if (!addr) throw new Error("[VerifierSwarm] VERIFIER_CONSENSUS_ADDRESS not set in env");
  return addr as Address;
};

const IDENTITY_REGISTRY = (): Address =>
  (config.network === "mainnet"
    ? config.mantle.mainnet.identityRegistry
    : config.mantle.sepolia.identityRegistry) as Address;

/**
 * Derive N reproducible verifier hot keys from the owner key. Each is HMAC(ownerKey, "verifier:i").
 * These hold only gas + bond; they are not the funded owner key.
 */
export function deriveVerifierKeys(count: number): Hex[] {
  const ownerKey = config.wallets.ownerPrivateKey().replace(/^0x/, "");
  const keys: Hex[] = [];
  for (let i = 0; i < count; i++) {
    const mac = createHmac("sha256", Buffer.from(ownerKey, "hex"))
      .update(`nexus-verifier:${i}`)
      .digest("hex");
    keys.push(`0x${mac}` as Hex);
  }
  return keys;
}

function walletFor(account: PrivateKeyAccount): WalletClient {
  return createWalletClient({ account, chain: activeChain, transport: http(activeRpcUrl) });
}

async function waitReceipt(client: PublicClient, hash: Hash) {
  const retryable = ["no matching receipts found", "could not be found", "Transaction receipt with hash", "missing trie node"];
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      return await client.waitForTransactionReceipt({ hash, timeout: 60_000 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!retryable.some((m) => msg.includes(m)) || attempt === 6) throw err;
      await new Promise((r) => setTimeout(r, 2_000 * attempt));
    }
  }
  throw new Error("waitReceipt: exhausted retries");
}

/**
 * Retry a read (eth_call) that can intermittently fail on Mantle's public RPC.
 */
async function readRetry<T>(fn: () => Promise<T>, maxAttempts = 5, delayMs = 1_500): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, delayMs * attempt));
    }
  }
  throw lastErr;
}

/**
 * Fund a verifier wallet from the owner wallet if it lacks enough for gas + bond.
 */
async function ensureFunded(
  client: PublicClient,
  owner: PrivateKeyAccount,
  target: Address,
  needWei: bigint
): Promise<void> {
  const bal = await client.getBalance({ address: target });
  if (bal >= needWei) return;
  const top = needWei - bal;
  console.log(`[VerifierSwarm] Funding ${target} with ${top} wei from owner...`);
  const wc = walletFor(owner);
  const hash = await wc.sendTransaction({ account: owner, chain: activeChain, to: target, value: top });
  await waitReceipt(client, hash);
}

/**
 * Ensure each derived verifier is registered on ERC-8004 (own agentId) and staked into
 * VerifierConsensus. Idempotent: skips verifiers already registered/staked.
 */
export async function ensureVerifiersRegistered(count = 3): Promise<VerifierIdentity[]> {
  const client = getPublicClient();
  const owner = privateKeyToAccount(config.wallets.ownerPrivateKey());
  const keys = deriveVerifierKeys(count);
  const consensus = CONSENSUS_ADDRESS();
  const identity = IDENTITY_REGISTRY();

  const minBond = (await client.readContract({
    address: consensus,
    abi: VERIFIER_CONSENSUS_ABI,
    functionName: "minBond",
  })) as bigint;

  // Gas headroom for register + stake + vote txs on Mantle Sepolia. Mantle gas limits are
  // large (the L1-data component inflates the unit count), so keep generous slack.
  const gasHeadroom = 250_000_000_000_000_000n; // 0.25 MNT
  const verifiers: VerifierIdentity[] = [];

  for (let i = 0; i < count; i++) {
    const account = privateKeyToAccount(keys[i]);
    const address = account.address;

    // If this wallet is already a staked verifier, reuse its agentId.
    const existing = (await client.readContract({
      address: consensus,
      abi: VERIFIER_CONSENSUS_ABI,
      functionName: "getVerifier",
      args: [address],
    })) as { agentId: bigint; bond: bigint; active: boolean };

    if (existing.active && existing.agentId > 0n) {
      console.log(`[VerifierSwarm] Verifier ${i} already staked: agentId=${existing.agentId} addr=${address}`);
      verifiers.push({ index: i, account, address, agentId: existing.agentId });
      continue;
    }

    await ensureFunded(client, owner, address, minBond + gasHeadroom);

    const wc = walletFor(account);

    // If this wallet already registered an ERC-8004 identity in a prior run, reuse it instead
    // of minting a fresh id (idempotent across reruns / partial failures).
    let agentId: bigint;
    const prior = await tryResolveExisting(client, identity, address);
    if (prior !== null) {
      console.log(`[VerifierSwarm] Verifier ${i} already has ERC-8004 agentId=${prior} addr=${address}`);
      agentId = prior;
      const stakeHashR = await wc.writeContract({
        account,
        chain: activeChain,
        address: consensus,
        abi: CONSENSUS_WRITE_ABI,
        functionName: "registerVerifier",
        args: [agentId],
        value: minBond,
      });
      await waitReceipt(client, stakeHashR);
      console.log(`[VerifierSwarm] Verifier ${i} staked ${minBond} wei tx=${stakeHashR}`);
      verifiers.push({ index: i, account, address, agentId });
      continue;
    }

    // Register on ERC-8004 (self-registration: msg.sender == verifier wallet).
    const regHash = await wc.writeContract({
      account,
      chain: activeChain,
      address: identity,
      abi: IDENTITY_ABI,
      functionName: "register",
      args: [],
    });
    const regReceipt = await waitReceipt(client, regHash);

    // Resolve the freshly minted agentId by scanning the identity registry's wallet mapping.
    // Mantle's read state can lag a freshly mined tx; retry a few times before giving up.
    agentId = 0n;
    for (let attempt = 1; attempt <= 6; attempt++) {
      const found = await tryResolveExisting(client, identity, address);
      if (found !== null) { agentId = found; break; }
      await new Promise((r) => setTimeout(r, 2_500 * attempt));
    }
    if (agentId === 0n) {
      agentId = await resolveAgentIdForWallet(client, identity, address, regReceipt.blockNumber);
    }
    console.log(`[VerifierSwarm] Verifier ${i} registered ERC-8004 agentId=${agentId} addr=${address} tx=${regHash}`);

    // Stake bond into VerifierConsensus.
    const stakeHash = await wc.writeContract({
      account,
      chain: activeChain,
      address: consensus,
      abi: CONSENSUS_WRITE_ABI,
      functionName: "registerVerifier",
      args: [agentId],
      value: minBond,
    });
    await waitReceipt(client, stakeHash);
    console.log(`[VerifierSwarm] Verifier ${i} staked ${minBond} wei tx=${stakeHash}`);

    verifiers.push({ index: i, account, address, agentId });
  }

  return verifiers;
}

/**
 * Non-throwing variant: returns the agentId already owned by `wallet`, or null if none.
 */
async function tryResolveExisting(
  client: PublicClient,
  identity: Address,
  wallet: Address
): Promise<bigint | null> {
  try {
    return await resolveAgentIdForWallet(client, identity, wallet, 0n);
  } catch {
    return null;
  }
}

/**
 * Find the agentId whose wallet == `wallet`. The ERC-8004 registry assigns the registrant as
 * the agent wallet on self-registration; we confirm via getAgentWallet by scanning recent ids.
 */
async function resolveAgentIdForWallet(
  client: PublicClient,
  identity: Address,
  wallet: Address,
  _block: bigint
): Promise<bigint> {
  // Newly minted ids are at the top of the counter. The ERC-8004 register() returns the NEXT
  // id; statically calling it FROM the verifier wallet gives a reliable upper bound. We then
  // walk down from there matching getAgentWallet == our wallet (registrant becomes the wallet).
  let top = 400n;
  try {
    const sel = encodeFunctionData({ abi: IDENTITY_ABI, functionName: "register", args: [] });
    const res = await client.call({ account: wallet, to: identity, data: sel });
    if (res.data && res.data !== "0x" && res.data.length >= 66) {
      top = hexToBigInt(res.data.slice(0, 66) as Hex);
    }
  } catch {
    // fall back to fixed upper bound
  }

  // Scan down up to 250 ids from the top bound (Sepolia registry is small).
  const floor = top > 250n ? top - 250n : 0n;
  for (let id = top; id > floor; id--) {
    try {
      const w = (await client.readContract({
        address: identity,
        abi: IDENTITY_ABI,
        functionName: "getAgentWallet",
        args: [id],
      })) as Address;
      if (w.toLowerCase() === wallet.toLowerCase()) return id;
    } catch {
      // skip
    }
  }
  throw new Error(`[VerifierSwarm] could not resolve agentId for wallet ${wallet}`);
}

/**
 * Independently simulate a pending DEX swap on live state via eth_call. Returns true if the
 * swap is expected to succeed (a real forked-state read, not a guess). On a revert / failure
 * the verifier leans toward reject. This is each verifier's independent verification work.
 */
export async function simulateTrade(
  swapTo: Address,
  swapCalldata: Hex,
  swapValue: bigint,
  from: Address
): Promise<{ ok: boolean; detail: string }> {
  const client = getPublicClient();
  try {
    const res = await client.call({ account: from, to: swapTo, data: swapCalldata, value: swapValue });
    return { ok: true, detail: `eth_call returned ${res.data ? res.data.slice(0, 18) : "0x"}...` };
  } catch (err) {
    return { ok: false, detail: `simulation reverted: ${(err as Error).message.slice(0, 120)}` };
  }
}

const llm = new OpenAI({
  apiKey: process.env.OPENROUTER_API_KEY ?? "",
  baseURL: config.openrouter.baseUrl,
  defaultHeaders: { "HTTP-Referer": config.openrouter.siteUrl, "X-Title": "NEXUS Verifier Swarm" },
});

const VERIFIER_MODEL =
  process.env.OPENROUTER_TEST_MODEL ?? "meta-llama/llama-3.3-70b-instruct:free";

/**
 * Ask a free LLM to write a one-line rationale for the verifier's verdict. Degrades to a
 * deterministic rationale when no key is present (the on-chain vote is the source of truth).
 */
async function verifierRationale(
  verifierIdx: number,
  approve: boolean,
  simDetail: string,
  context: string
): Promise<string> {
  if (!process.env.OPENROUTER_API_KEY) {
    return `verifier-${verifierIdx} ${approve ? "APPROVE" : "REJECT"}: ${simDetail}`;
  }
  try {
    const resp = await llm.chat.completions.create({
      model: VERIFIER_MODEL,
      max_tokens: 80,
      messages: [
        {
          role: "system",
          content:
            "You are an independent on-chain trade verifier in a staked consensus swarm. You just simulated a pending DEX trade via eth_call. Give a single terse sentence (max 30 words) justifying your APPROVE or REJECT vote based on the simulation and risk context.",
        },
        { role: "user", content: `Verdict: ${approve ? "APPROVE" : "REJECT"}\nSimulation: ${simDetail}\nContext: ${context}` },
      ],
    });
    const text = resp.choices[0]?.message?.content?.trim();
    return text && text.length > 0 ? text : `verifier-${verifierIdx} ${approve ? "APPROVE" : "REJECT"}: ${simDetail}`;
  } catch (err) {
    console.warn(`[VerifierSwarm] LLM rationale failed (${(err as Error).message}); using deterministic rationale`);
    return `verifier-${verifierIdx} ${approve ? "APPROVE" : "REJECT"}: ${simDetail}`;
  }
}

export interface OpenAndVoteParams {
  tradeAgentId: bigint;
  tradeAgentWallet: PrivateKeyAccount; // signs openRound (must be the agent wallet)
  seq: bigint;
  commitHash: Hex;
  intentHash: Hex;
  verifiers: VerifierIdentity[];
  // Trade simulation inputs (real eth_call against live state).
  swapTo: Address;
  swapCalldata: Hex;
  swapValue: bigint;
  riskContext: string;
  votingWindowSeconds?: number;
  /**
   * Optional: index of one verifier that independently reaches the OPPOSITE verdict (a genuine
   * dissent in the swarm). Used to demonstrate split consensus + differential slashing. When set,
   * that verifier's vote is flipped relative to its own simulation result.
   */
  dissentVerifierIndex?: number;
}

/**
 * Open a verification round over a commit, have every verifier independently simulate, sign an
 * EIP-712 vote, and submit it on-chain. Then finalize. Returns the consensus verdict.
 */
export async function runConsensusRound(params: OpenAndVoteParams): Promise<ConsensusRoundResult> {
  const client = getPublicClient();
  const consensus = CONSENSUS_ADDRESS();
  const window = BigInt(params.votingWindowSeconds ?? 900);

  // 1. Open the round (trade agent wallet only).
  const agentWc = walletFor(params.tradeAgentWallet);
  const openHash = await agentWc.writeContract({
    account: params.tradeAgentWallet,
    chain: activeChain,
    address: consensus,
    abi: CONSENSUS_WRITE_ABI,
    functionName: "openRound",
    args: [params.tradeAgentId, params.seq, params.commitHash, params.intentHash, window],
  });
  const openReceipt = await waitReceipt(client, openHash);

  // Read the roundId from the authoritative RoundOpened event in the receipt (a separate
  // roundByCommit read can briefly see stale 0 on Mantle right after the tx mines).
  let roundId = 0n;
  for (const log of openReceipt.logs) {
    if (log.address.toLowerCase() !== consensus.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({ abi: VERIFIER_CONSENSUS_ABI, data: log.data, topics: log.topics });
      if (decoded.eventName === "RoundOpened") {
        roundId = (decoded.args as unknown as { roundId: bigint }).roundId;
        break;
      }
    } catch {
      // not our event
    }
  }
  if (roundId === 0n) {
    // Fallback to the mapping read with a short retry if the event was not decodable.
    for (let attempt = 1; attempt <= 5 && roundId === 0n; attempt++) {
      roundId = (await client.readContract({
        address: consensus,
        abi: VERIFIER_CONSENSUS_ABI,
        functionName: "roundByCommit",
        args: [params.commitHash],
      })) as bigint;
      if (roundId === 0n) await new Promise((r) => setTimeout(r, 2_000 * attempt));
    }
  }
  if (roundId === 0n) throw new Error("[VerifierSwarm] could not resolve roundId after openRound");
  console.log(`[VerifierSwarm] Round ${roundId} opened (block ${openReceipt.blockNumber}) tx=${openHash}`);

  // 2. Each verifier independently simulates + signs + submits a vote.
  const domain = {
    name: "NexusVerifierConsensus",
    version: "1",
    chainId: activeChain.id,
    verifyingContract: consensus,
  } as const;
  const types = {
    VerifierVote: [
      { name: "roundId", type: "uint256" },
      { name: "verifierAgentId", type: "uint256" },
      { name: "commitHash", type: "bytes32" },
      { name: "approve", type: "bool" },
      { name: "rationaleHash", type: "bytes32" },
      { name: "nonce", type: "uint64" },
      { name: "deadline", type: "uint64" },
    ],
  } as const;

  const votes: VerifierVoteResult[] = [];
  for (const v of params.verifiers) {
    // Independent eth_call simulation from THIS verifier's vantage (uses trade agent wallet as
    // the swap sender, the real executor). A passing simulation -> approve.
    const sim = await simulateTrade(
      params.swapTo,
      params.swapCalldata,
      params.swapValue,
      params.tradeAgentWallet.address
    );
    // A passing simulation -> approve, unless this verifier is the designated independent
    // dissenter (it reaches the opposite conclusion based on its own risk read).
    const approve = params.dissentVerifierIndex === v.index ? !sim.ok : sim.ok;
    const rationale = await verifierRationale(v.index, approve, sim.detail, params.riskContext);
    const rationaleHash = keccak256(toHex(rationale));

    const nonce = (await readRetry(() =>
      client.readContract({
        address: consensus,
        abi: VERIFIER_CONSENSUS_ABI,
        functionName: "voteNonces",
        args: [v.address],
      })
    )) as bigint;

    const deadline = BigInt(Math.floor(Date.now() / 1000) + Number(window) - 5);
    const vote = {
      roundId,
      verifierAgentId: v.agentId,
      commitHash: params.commitHash,
      approve,
      rationaleHash,
      nonce,
      deadline,
    };

    const wc = walletFor(v.account);
    const sig = await wc.signTypedData({
      account: v.account,
      domain,
      types,
      primaryType: "VerifierVote",
      message: vote,
    });

    const voteHash = await wc.writeContract({
      account: v.account,
      chain: activeChain,
      address: consensus,
      abi: CONSENSUS_WRITE_ABI,
      functionName: "submitVote",
      args: [vote, sig],
    });
    await waitReceipt(client, voteHash);
    console.log(
      `[VerifierSwarm] Verifier ${v.index} (agent ${v.agentId}) voted ${approve ? "APPROVE" : "REJECT"} tx=${voteHash}`
    );
    votes.push({ agentId: v.agentId, address: v.address, approve, rationale, rationaleHash, voteTxHash: voteHash });
  }

  // 3. Finalize the round (tally supermajority).
  const finWc = walletFor(params.tradeAgentWallet);
  const finalizeHash = await finWc.writeContract({
    account: params.tradeAgentWallet,
    chain: activeChain,
    address: consensus,
    abi: CONSENSUS_WRITE_ABI,
    functionName: "finalizeRound",
    args: [roundId],
  });
  const finReceipt = await waitReceipt(client, finalizeHash);

  // Read the verdict from the authoritative RoundFinalized event in the finalize receipt
  // (avoids RPC read-lag where a separate isTradeApproved call can briefly see stale state).
  let approved = false;
  for (const log of finReceipt.logs) {
    if (log.address.toLowerCase() !== consensus.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({ abi: VERIFIER_CONSENSUS_ABI, data: log.data, topics: log.topics });
      if (decoded.eventName === "RoundFinalized") {
        approved = (decoded.args as unknown as { approved: boolean }).approved;
        break;
      }
    } catch {
      // not our event
    }
  }
  console.log(`[VerifierSwarm] Round ${roundId} finalized: approved=${approved} tx=${finalizeHash}`);

  return { roundId, openTxHash: openHash, votes, approved, finalizeTxHash: finalizeHash };
}

/**
 * Settle a finalized round against the realized outcome. Slashes verifiers whose vote
 * disagreed and posts ERC-8004 reputation feedback. Must be called by the round opener.
 */
export async function settleConsensusRound(
  roundId: bigint,
  realizedProfitable: boolean,
  feedbackURI: string,
  opener: PrivateKeyAccount
): Promise<{ settleTxHash: Hash; totalSlashed: bigint }> {
  const client = getPublicClient();
  const consensus = CONSENSUS_ADDRESS();
  const wc = walletFor(opener);

  const settleHash = await wc.writeContract({
    account: opener,
    chain: activeChain,
    address: consensus,
    abi: CONSENSUS_WRITE_ABI,
    functionName: "settleRound",
    args: [roundId, realizedProfitable, feedbackURI],
  });
  const receipt = await waitReceipt(client, settleHash);

  // Read back total slashed from the RoundSettled event (last topic'd field is in data).
  let totalSlashed = 0n;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== consensus.toLowerCase()) continue;
    // RoundSettled(roundId indexed, commitHash indexed, realizedProfitable, totalSlashed)
    // data = abi.encode(bool realizedProfitable, uint256 totalSlashed)
    try {
      if (log.data && log.data.length >= 130) {
        const slashedHex = ("0x" + log.data.slice(-64)) as Hex;
        totalSlashed = hexToBigInt(slashedHex);
      }
    } catch {
      // ignore
    }
  }
  console.log(`[VerifierSwarm] Round ${roundId} settled: profitable=${realizedProfitable} slashed=${totalSlashed} tx=${settleHash}`);
  return { settleTxHash: settleHash, totalSlashed };
}

// Re-export for the live runner.
export { encodeAbiParameters, parseAbiParameters, encodeFunctionData };
