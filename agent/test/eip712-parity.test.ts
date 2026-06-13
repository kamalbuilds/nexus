/**
 * EIP-712 signer/recover PARITY test (live path).
 *
 * Exercises the REAL end-to-end signing path, not just a contract helper:
 *   1. Launch a local anvil node.
 *   2. Deploy the real NexusDecisionLog (with in-memory mock ERC-8004 registries) via forge create.
 *   3. Point the agent's hot wallet at anvil's funded account[0].
 *   4. In TypeScript, build a TradeIntent, sign it with viem `signTypedData` over the
 *      contract's exact domain/types, and submit `commitDecision`.
 *   5. The contract recovers the signer from the EIP-712 digest inside _validateIntentAndSig.
 *      If the TS signer and the Solidity recover path disagree, commitDecision reverts with
 *      InvalidSignature() and writeContract throws. A successful commit proves parity.
 *
 * It then reveals with the TS-encoded payload to confirm the abi.encode field order also
 * round-trips through the contract's abi.decode + re-hash reveal path.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  http,
  defineChain,
  keccak256,
  encodePacked,
  decodeEventLog,
  type Address,
  type Hash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { TRADE_INTENT_TYPES, encodeTradeIntent } from "../src/contracts/index.js";
import type { TradeIntent } from "../src/types/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONTRACTS_DIR = join(__dirname, "../../contracts");
const FORGE = process.env.FORGE_BIN ?? "forge";
const CAST = process.env.CAST_BIN ?? "cast";
const RPC_URL = "http://127.0.0.1:8545";

// anvil account[0] — the well-known deterministic foundry dev key (public test key, not a secret).
const ANVIL_PK_0 =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hash;

const anvilChain = defineChain({
  id: 31337,
  name: "anvil",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
});

function forgeCreate(contractPath: string, ctorArgs: string[]): Address {
  const out = execFileSync(
    FORGE,
    [
      "create",
      contractPath,
      "--rpc-url",
      RPC_URL,
      "--private-key",
      ANVIL_PK_0,
      "--broadcast",
      "--json",
      ...(ctorArgs.length ? ["--constructor-args", ...ctorArgs] : []),
    ],
    { cwd: CONTRACTS_DIR, encoding: "utf-8" }
  );
  // stdout is a single (pretty-printed) JSON object; slice from the first '{' to the last '}'.
  const start = out.indexOf("{");
  const end = out.lastIndexOf("}");
  const parsed = JSON.parse(out.slice(start, end + 1)) as { deployedTo: string };
  return parsed.deployedTo as Address;
}

function loadAbi(): readonly unknown[] {
  return JSON.parse(
    execFileSync(
      FORGE,
      ["inspect", "src/NexusDecisionLog.sol:NexusDecisionLog", "abi", "--json"],
      { cwd: CONTRACTS_DIR, encoding: "utf-8" }
    )
  ) as readonly unknown[];
}

let anvil: ChildProcess | null = null;
let available = true;

beforeAll(async () => {
  try {
    anvil = spawn("anvil", ["--silent", "--port", "8545"], { stdio: "ignore" });
  } catch {
    available = false;
    return;
  }
  const client = createPublicClient({ chain: anvilChain, transport: http(RPC_URL) });
  const start = Date.now();
  while (Date.now() - start < 15_000) {
    try {
      await client.getBlockNumber();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  available = false;
}, 30_000);

afterAll(() => {
  if (anvil) anvil.kill("SIGKILL");
});

describe("EIP-712 TS signer <-> contract recover parity", () => {
  it("commits a TS-signed TradeIntent that the contract recovers correctly", async () => {
    if (!available) {
      console.warn("[eip712-parity] anvil unavailable — skipping live parity test");
      return;
    }

    const identity = forgeCreate("test/NexusDecisionLog.t.sol:MockIdentityRegistry", []);
    const reputation = forgeCreate("test/NexusDecisionLog.t.sol:MockReputationRegistry", []);
    const decisionLog = forgeCreate("src/NexusDecisionLog.sol:NexusDecisionLog", [
      identity,
      reputation,
    ]);

    // Agent hot wallet = anvil[0] so msg.sender == agentWallet for commitDecision.
    const agent = privateKeyToAccount(ANVIL_PK_0);

    // Register AGENT_ID=1 -> agent wallet in the mock identity registry.
    execFileSync(
      CAST,
      [
        "send",
        identity,
        "mockSetWallet(uint256,address)",
        "1",
        agent.address,
        "--rpc-url",
        RPC_URL,
        "--private-key",
        ANVIL_PK_0,
      ],
      { cwd: CONTRACTS_DIR, stdio: "ignore" }
    );

    const publicClient = createPublicClient({ chain: anvilChain, transport: http(RPC_URL) });
    const walletClient = createWalletClient({
      account: agent,
      chain: anvilChain,
      transport: http(RPC_URL),
    });

    const decisionType = keccak256(encodePacked(["string"], ["TRADE"]));
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);

    const intent: TradeIntent = {
      agentId: 1n,
      agentWallet: agent.address,
      decisionType,
      pair: keccak256(encodePacked(["string"], ["MNT/USDT"])),
      action: keccak256(encodePacked(["string"], ["LONG"])),
      amountUsdScaled: 50_000_000n,
      conviction: 75,
      alloraWeightBps: 4000,
      nansenWeightBps: 3000,
      elfaWeightBps: 3000,
      maxSlippageBps: 30,
      nonce: 0n,
      deadline,
      debateTranscriptHash: keccak256(encodePacked(["string"], ["debate-v1"])),
    };

    // TS-side EIP-712 signature over the EXACT contract domain/types.
    const signature = await walletClient.signTypedData({
      account: agent,
      domain: {
        name: "NexusDecisionLog",
        version: "1",
        chainId: anvilChain.id,
        verifyingContract: decisionLog,
      },
      types: TRADE_INTENT_TYPES,
      primaryType: "TradeIntent",
      message: intent as unknown as Record<string, unknown>,
    });

    const abi = loadAbi();
    const salt = keccak256(encodePacked(["string"], ["parity-salt"]));

    // Live recover path: if TS digest != contract _hashTradeIntent digest, this reverts
    // with InvalidSignature() and the call throws.
    const txHash = await walletClient.writeContract({
      account: agent,
      chain: anvilChain,
      address: decisionLog,
      abi,
      functionName: "commitDecision",
      args: [1n, decisionType, salt, "ipfs://parity", signature, intent],
    });

    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    expect(receipt.status).toBe("success");

    let onChainCommitHash: `0x${string}` | null = null;
    let seq = 0n;
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== decisionLog.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({ abi, data: log.data, topics: log.topics });
        if (decoded.eventName === "DecisionCommitted") {
          const a = decoded.args as unknown as { seq: bigint; commitHash: `0x${string}` };
          onChainCommitHash = a.commitHash;
          seq = a.seq;
        }
      } catch {
        /* not our event */
      }
    }
    expect(onChainCommitHash).not.toBeNull();
    expect(seq).toBe(1n);

    // The contract's EIP-712 digest is callable; confirm it is well-formed.
    const intentHash = (await publicClient.readContract({
      address: decisionLog,
      abi,
      functionName: "hashTradeIntent",
      args: [intent],
    })) as `0x${string}`;
    expect(intentHash).toMatch(/^0x[0-9a-f]{64}$/);

    // Reveal across blocks with the TS-encoded payload: proves the abi.encode field order
    // matches the contract's abi.decode + re-hash reveal binding.
    const encodedPayload = encodeTradeIntent(intent);
    const revealTx = await walletClient.writeContract({
      account: agent,
      chain: anvilChain,
      address: decisionLog,
      abi,
      functionName: "revealDecision",
      args: [1n, seq, encodedPayload, salt, keccak256(encodePacked(["string"], ["exit"])), 12n],
    });
    const revealReceipt = await publicClient.waitForTransactionReceipt({ hash: revealTx });
    expect(revealReceipt.status).toBe("success");
  }, 90_000);
});
