/**
 * NEXUS Trading Agent - Main Orchestration Loop
 *
 * Full cycle:
 *   1. Fetch signals: Allora ML inference + Nansen smart money + Elfa sentiment + Bybit price
 *   2. Check Silicon DNA MEV circuit breaker
 *   3. Multi-agent debate: Bull/Bear/Referee via OpenRouter LLMs
 *   4. If conviction >= threshold and not stressed: execute trade
 *      a. EIP-712 sign TradeIntent
 *      b. commitDecision (NexusDecisionLog)
 *      c. Execute swap (Agni or Merchant Moe LB Router)
 *      d. revealDecision (NexusDecisionLog)
 *      e. recordOutcome (ERC-8004 ReputationRegistry via NexusDecisionLog)
 *   5. Update signal weights based on outcome
 *   6. Wait for next cycle
 *
 * All real API calls. No mocks, no stubs, no simulations.
 */

import "dotenv/config";
import { validateConfig, config } from "./config.js";
import { SignalFusionEngine } from "./signal-fusion/index.js";
import { DebateEngine } from "./debate-engine/index.js";
import { executeCommitRevealCycle } from "./commit-reveal/index.js";
import { isAgentPaused, getOnChainWeights } from "./contracts/index.js";
import type { NexusCycleResult, FusedSignal, DebateResult, MevStressStatus } from "./types/index.js";
import { randomUUID } from "node:crypto";

const signalEngine = new SignalFusionEngine();
const debateEngine = new DebateEngine();

/**
 * Run a single signal -> debate -> (optional) trade cycle.
 */
async function runCycle(): Promise<NexusCycleResult> {
  const cycleId = randomUUID();
  const cycleStart = Date.now();
  console.log(`\n${"=".repeat(60)}`);
  console.log(`[NEXUS] Cycle ${cycleId.slice(0, 8)} starting at ${new Date().toISOString()}`);
  console.log("=".repeat(60));

  // --- PHASE 0: Load evolved signal weights from the on-chain NexusWeightOracle ---
  // Falls back to in-memory defaults when the oracle is not deployed/initialized.
  try {
    const onChainWeights = await getOnChainWeights(config.agent.agentId());
    if (onChainWeights) {
      signalEngine.setWeightsFromOnChain(
        onChainWeights.alloraBps,
        onChainWeights.nansenBps,
        onChainWeights.elfaBps
      );
      console.log(
        `[NEXUS] Loaded on-chain weights: allora=${onChainWeights.alloraBps} ` +
        `nansen=${onChainWeights.nansenBps} elfa=${onChainWeights.elfaBps} bps`
      );
    }
  } catch (error) {
    console.warn("[NEXUS] Could not load on-chain weights, using defaults:", (error as Error).message);
  }

  // --- PHASE 1: Signal Fusion ---
  let fusedSignal: FusedSignal;
  try {
    fusedSignal = await signalEngine.fuseSignals();
  } catch (error) {
    console.error("[NEXUS] Signal fusion failed:", (error as Error).message);
    throw error;
  }

  // --- PHASE 2: MEV Circuit Breaker ---
  let mevStatus: MevStressStatus;
  try {
    mevStatus = await signalEngine.getMevStressStatus();
  } catch {
    mevStatus = { arbRevertRatio: 0, isStressed: false, timestamp: Date.now() };
  }

  if (mevStatus.isStressed) {
    console.warn(
      `[NEXUS] MEV STRESS ACTIVE (${mevStatus.arbRevertRatio.toFixed(3)}) - skipping trade this cycle`
    );
    return {
      cycleId,
      fusedSignal,
      debateResult: {
        conviction: 0,
        direction: "NEUTRAL",
        transcript: [],
        transcriptHash: "0x0000000000000000000000000000000000000000000000000000000000000000",
        timestamp: Date.now(),
      },
      mevStatus,
      tradeExecuted: false,
      skipReason: `MEV stress: arb_revert_ratio=${mevStatus.arbRevertRatio.toFixed(3)}`,
      timestamp: cycleStart,
    };
  }

  // --- PHASE 3: Multi-Agent Debate ---
  let debateResult: DebateResult;
  try {
    debateResult = await debateEngine.runDebate(fusedSignal);
  } catch (error) {
    console.error("[NEXUS] Debate engine failed:", (error as Error).message);
    throw error;
  }

  const agentId = config.agent.agentId();
  const minConviction = config.agent.minConvictionThreshold;

  console.log(`\n[NEXUS] Signal: ${fusedSignal.direction} (${fusedSignal.strength.toFixed(1)}%)`);
  console.log(`[NEXUS] Conviction: ${debateResult.conviction}/100 (threshold: ${minConviction})`);

  // --- PHASE 4: Trade Decision Gate ---
  if (debateResult.conviction < minConviction) {
    console.log(
      `[NEXUS] Conviction ${debateResult.conviction} < threshold ${minConviction} - skipping trade`
    );
    return {
      cycleId,
      fusedSignal,
      debateResult,
      mevStatus,
      tradeExecuted: false,
      skipReason: `Conviction ${debateResult.conviction} below threshold ${minConviction}`,
      timestamp: cycleStart,
    };
  }

  if (fusedSignal.direction === "NEUTRAL") {
    console.log("[NEXUS] Neutral signal - skipping trade");
    return {
      cycleId,
      fusedSignal,
      debateResult,
      mevStatus,
      tradeExecuted: false,
      skipReason: "Neutral fused signal",
      timestamp: cycleStart,
    };
  }

  // Check if agent is paused by RiskRouter (drawdown cap)
  let agentPaused = false;
  try {
    agentPaused = await isAgentPaused(agentId);
  } catch (error) {
    console.warn("[NEXUS] Could not check agent pause status:", (error as Error).message);
  }

  if (agentPaused) {
    console.warn("[NEXUS] Agent is PAUSED by RiskRouter (drawdown cap reached) - skipping trade");
    return {
      cycleId,
      fusedSignal,
      debateResult,
      mevStatus,
      tradeExecuted: false,
      skipReason: "Agent paused by RiskRouter drawdown cap",
      timestamp: cycleStart,
    };
  }

  // --- PHASE 5: Execute Trade via Commit-Reveal ---
  const action = debateResult.direction === "BEARISH" ? "SHORT" : "LONG";
  const amountUsd = config.agent.maxPositionUSD;  // Use configured max position size

  console.log(`\n[NEXUS] EXECUTING TRADE: ${action} $${amountUsd} MNT/USDT`);
  console.log(`[NEXUS] Transcript hash: ${debateResult.transcriptHash}`);

  try {
    const cycleResult = await executeCommitRevealCycle({
      agentId,
      fusedSignal,
      debateResult,
      amountUsd,
      pair: "MNT/USDT",
      action,
      maxSlippageBps: 30,  // 0.3% max slippage
    });

    console.log(`\n[NEXUS] Trade cycle complete. PnL: ${cycleResult.realizedPnlBps} bps`);

    return {
      cycleId,
      fusedSignal,
      debateResult,
      mevStatus,
      tradeExecuted: true,
      commitRecord: cycleResult.commitRecord,
      tradeExecution: cycleResult.tradeExecution,
      timestamp: cycleStart,
    };
  } catch (error) {
    console.error("[NEXUS] Trade execution failed:", (error as Error).message);
    return {
      cycleId,
      fusedSignal,
      debateResult,
      mevStatus,
      tradeExecuted: false,
      skipReason: `Execution error: ${(error as Error).message}`,
      timestamp: cycleStart,
    };
  }
}

/**
 * Main agent loop.
 * Runs indefinitely, executing one cycle per `cyclePeriodMs`.
 */
async function main(): Promise<void> {
  console.log("=".repeat(60));
  console.log("NEXUS Trading Agent v1.0");
  console.log("Multi-Oracle Signal Fusion + Verifiable On-Chain Decisions");
  console.log("=".repeat(60));

  // Validate all required env vars are present
  validateConfig();
  console.log("[NEXUS] Configuration validated.");

  const agentId = config.agent.agentId();
  const cyclePeriodMs = config.agent.cyclePeriodMs;

  console.log(`[NEXUS] Agent ID: ${agentId}`);
  console.log(`[NEXUS] Cycle period: ${cyclePeriodMs / 1000}s`);
  console.log(`[NEXUS] Min conviction: ${config.agent.minConvictionThreshold}`);
  console.log(`[NEXUS] Max position: $${config.agent.maxPositionUSD}`);
  console.log(`[NEXUS] Max daily trades: ${config.agent.maxDailyTrades}`);
  console.log(`[NEXUS] Signal models: Referee=${config.openrouter.models.referee} Analyst=${config.openrouter.models.analyst}`);
  console.log("[NEXUS] Starting agent loop...\n");

  let cycleCount = 0;

  while (true) {
    cycleCount++;
    try {
      const result = await runCycle();

      if (result.tradeExecuted) {
        console.log(`\n[NEXUS] Cycle ${cycleCount} TRADED - PnL: ${result.tradeExecution?.realizedPnlBps ?? 0} bps`);
        console.log(`[NEXUS] Commit seq: ${result.commitRecord?.seq ?? "N/A"}`);
      } else {
        console.log(`\n[NEXUS] Cycle ${cycleCount} skipped: ${result.skipReason ?? "no reason"}`);
      }
    } catch (error) {
      console.error(`[NEXUS] Cycle ${cycleCount} failed:`, (error as Error).message);
      // Don't crash the loop on individual cycle errors
    }

    console.log(`[NEXUS] Waiting ${cyclePeriodMs / 1000}s until next cycle...`);
    await sleep(cyclePeriodMs);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  console.error("[NEXUS] Fatal error:", error);
  process.exit(1);
});
