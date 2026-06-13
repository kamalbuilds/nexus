/**
 * NEXUS Commit-Reveal Cycle Orchestrator
 *
 * Manages the full on-chain commit-reveal cycle:
 *   1. Build TradeIntent from fused signal + debate result
 *   2. EIP-712 sign the intent with agent wallet
 *   3. Call NexusDecisionLog.commitDecision() -> emits DecisionCommitted
 *   4. Execute swap via DEX
 *   5. Call NexusDecisionLog.revealDecision() -> emits DecisionRevealed
 *   6. Call NexusDecisionLog.recordOutcome() -> calls ERC-8004 giveFeedback
 *   7. Record trade in RiskRouter for drawdown tracking
 *
 * The gap between commit blockNumber and reveal blockNumber proves
 * the decision was made before the market outcome was known.
 */

import { keccak256, encodePacked, type Address } from "viem";
import { config } from "../config.js";
import {
  signTradeIntent,
  commitDecision,
  revealDecision,
  recordOutcome,
  validateTrade,
  recordTradeInRiskRouter,
  recordWeightOutcome,
  getAgentAddress,
  getAgentNonce,
} from "../contracts/index.js";
import { executeSwap, getTokenBalance, computePnlBps, tokenAmountToUsd } from "../dex/index.js";
import type {
  TradeIntent,
  FusedSignal,
  DebateResult,
  CommitRecord,
  TradeExecution,
  HumanTradeIntent,
} from "../types/index.js";

// Bytes32 constants for pair/action encoding
function encodeBytes32String(str: string): `0x${string}` {
  const bytes = new TextEncoder().encode(str.slice(0, 32));
  const padded = new Uint8Array(32);
  padded.set(bytes);
  return `0x${Buffer.from(padded).toString("hex")}` as `0x${string}`;
}

/**
 * Convert a HumanTradeIntent to the on-chain TradeIntent format.
 */
async function buildOnChainTradeIntent(
  human: HumanTradeIntent,
  agentId: bigint,
  agentWallet: `0x${string}`
): Promise<TradeIntent> {
  const decisionType = keccak256(encodePacked(["string"], ["TRADE"]));
  const nonce = await getAgentNonce(agentId, decisionType);

  return {
    agentId,
    agentWallet,
    decisionType,
    pair: keccak256(encodePacked(["string"], [human.pair])) as `0x${string}`,
    action: keccak256(encodePacked(["string"], [human.action])) as `0x${string}`,
    amountUsdScaled: BigInt(Math.round(human.amountUsd * 1_000_000)),
    // Conviction is a uint8 compared against a 0-100 policy threshold everywhere in the
    // pipeline; clamp to 0-100 (not 0-255) so the RiskRouter gate is consistent.
    conviction: Math.min(100, Math.max(0, Math.round(human.conviction))),
    alloraWeightBps: human.alloraWeightBps,
    nansenWeightBps: human.nansenWeightBps,
    elfaWeightBps: human.elfaWeightBps,
    maxSlippageBps: human.maxSlippageBps,
    nonce,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 300),  // 5 min deadline
    debateTranscriptHash: human.debateTranscriptHash as `0x${string}`,
  };
}

export interface CommitRevealCycleOptions {
  agentId: bigint;
  fusedSignal: FusedSignal;
  debateResult: DebateResult;
  amountUsd: number;
  pair: string;
  action: "LONG" | "SHORT";
  maxSlippageBps: number;
}

export interface CommitRevealResult {
  commitRecord: CommitRecord;
  tradeExecution: TradeExecution;
  revealTxHash: `0x${string}`;
  outcomeTxHash: `0x${string}`;
  realizedPnlBps: number;
}

/**
 * Execute the full commit-reveal-outcome cycle for one trade.
 *
 * Flow:
 *   commit -> validate -> swap -> reveal -> recordOutcome
 */
export async function executeCommitRevealCycle(
  options: CommitRevealCycleOptions
): Promise<CommitRevealResult> {
  const { agentId, fusedSignal, debateResult, amountUsd, pair, action, maxSlippageBps } = options;
  const agentWallet = getAgentAddress();

  console.log(`\n[CommitReveal] === Starting commit-reveal cycle ===`);
  console.log(`[CommitReveal] Agent ${agentId} | Pair: ${pair} | Action: ${action}`);
  console.log(`[CommitReveal] Amount: $${amountUsd} | Conviction: ${debateResult.conviction}/100`);

  // Build human intent
  const humanIntent: HumanTradeIntent = {
    pair,
    action,
    amountUsd,
    conviction: debateResult.conviction,
    alloraWeightBps: fusedSignal.weightsBps.allora,
    nansenWeightBps: fusedSignal.weightsBps.nansen,
    elfaWeightBps: fusedSignal.weightsBps.elfa,
    maxSlippageBps,
    debateTranscriptHash: debateResult.transcriptHash,
  };

  // Build on-chain TradeIntent
  const intent = await buildOnChainTradeIntent(humanIntent, agentId, agentWallet);

  console.log(`[CommitReveal] nonce=${intent.nonce} deadline=${intent.deadline}`);

  // STEP 1: EIP-712 sign the intent
  const nexusDecisionLogAddress = config.contracts.nexusDecisionLog() as Address;
  const agentSig = await signTradeIntent(intent, nexusDecisionLogAddress);
  console.log(`[CommitReveal] Intent signed: ${agentSig.slice(0, 10)}...`);

  // STEP 2: Validate against RiskRouter (dry-run)
  const validation = await validateTrade(intent, agentSig);
  if (!validation.approved) {
    throw new Error(`[CommitReveal] RiskRouter rejected trade: ${validation.reason}`);
  }
  console.log(`[CommitReveal] RiskRouter approved: ${validation.reason}`);

  // STEP 3: Commit on-chain (anchors decision before execution)
  const payloadURI = `nexus://decision/${agentId}/${Date.now()}`;
  const commitRecord = await commitDecision(intent, agentSig, payloadURI);
  console.log(`[CommitReveal] Committed. seq=${commitRecord.seq} block=${commitRecord.blockNumber}`);

  // STEP 4: Execute the swap
  const tokenIn = config.dex.wmnt as Address;
  const tokenOut = config.dex.usdt0 as Address;

  // Get agent MNT balance before swap
  const balanceBefore = await getTokenBalance(tokenIn);

  // Convert USD to token amount using live Bybit MNTUSDT price
  // Falls back to $0.50 conservative estimate if Bybit is unavailable
  let mntPriceUsd = 0.5;
  try {
    const priceUrl = `${config.signals.bybit.baseUrl}/v5/market/tickers?category=spot&symbol=MNTUSDT`;
    const priceResp = await fetch(priceUrl);
    if (priceResp.ok) {
      const priceData = (await priceResp.json()) as {
        retCode: number;
        result?: { list?: Array<{ lastPrice?: string }> };
      };
      if (priceData.retCode === 0 && priceData.result?.list?.[0]?.lastPrice) {
        const parsed = parseFloat(priceData.result.list[0].lastPrice);
        if (parsed > 0) {
          mntPriceUsd = parsed;
          console.log(`[CommitReveal] Live MNT price: $${mntPriceUsd}`);
        }
      }
    }
  } catch {
    console.warn("[CommitReveal] Could not fetch live MNT price, using $0.50 estimate");
  }

  // WMNT has 18 decimals: amountIn = amountUsd / mntPriceUsd * 1e18
  const mntTokenAmount = amountUsd / mntPriceUsd;
  const mntAmount = BigInt(Math.round(mntTokenAmount * 1e18));

  if (mntAmount > balanceBefore) {
    throw new Error(
      `[CommitReveal] Insufficient WMNT balance. Need ${mntAmount} but have ${balanceBefore}`
    );
  }

  const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
  const swapResult = await executeSwap({
    tokenIn,
    tokenOut,
    amountIn: mntAmount,
    amountOutMin: 0n,  // Will be computed by router with slippage
    recipient: agentWallet,
    deadline,
    slippageBps: maxSlippageBps,
  });

  console.log(`[CommitReveal] Swap executed: ${swapResult.txHash}`);
  console.log(`[CommitReveal] amountIn=${swapResult.amountIn} amountOut=${swapResult.amountOut}`);

  // Compute realized PnL in bps from decimals-normalized USD values.
  //   entryValueUsd = WMNT spent (18 dec) * live MNT price
  //   exitValueUsd  = USDT0 received (6 dec) * $1 (USDT0 is a dollar-pegged stable)
  // This is the realized value of converting MNT->USDT0 (captures slippage + fees) and is
  // decimals-correct, replacing the prior cross-decimal ratio that produced ~-99,999,999 bps.
  const entryValueUsd = tokenAmountToUsd(swapResult.amountIn, config.dex.wmntDecimals, mntPriceUsd);
  const exitValueUsd = tokenAmountToUsd(swapResult.amountOut, config.dex.usdt0Decimals, 1);
  const realizedPnlBps = computePnlBps(entryValueUsd, exitValueUsd);
  console.log(
    `[CommitReveal] entryUsd=$${entryValueUsd.toFixed(4)} exitUsd=$${exitValueUsd.toFixed(4)} ` +
    `Realized PnL: ${realizedPnlBps} bps`
  );

  const tradeExecution: TradeExecution = {
    entryTxHash: swapResult.txHash,
    entryPrice: entryValueUsd,
    exitPrice: exitValueUsd,
    amountIn: swapResult.amountIn,
    amountOut: swapResult.amountOut,
    realizedPnlBps,
    holdingBlocks: null,
    entryTimestamp: Date.now(),
    exitTimestamp: Date.now(),
    router: swapResult.router,
  };

  // STEP 5: Reveal on-chain (proves timing: decision block < execution block)
  const revealTxHash = await revealDecision(
    agentId,
    commitRecord.seq,
    commitRecord.encodedPayload,
    commitRecord.salt,
    swapResult.txHash,
    realizedPnlBps
  );

  // STEP 6: Record outcome (posts to ERC-8004 ReputationRegistry)
  const feedbackURI = `nexus://outcome/${agentId}/${commitRecord.seq}`;
  const outcomeTxHash = await recordOutcome(
    agentId,
    commitRecord.seq,
    realizedPnlBps,
    swapResult.txHash,
    feedbackURI
  );

  // STEP 7: Record in RiskRouter for drawdown tracking
  try {
    await recordTradeInRiskRouter(agentId, BigInt(Math.round(amountUsd * 1_000_000)), realizedPnlBps);
  } catch (error) {
    // Non-fatal: log but don't abort
    console.warn("[CommitReveal] Failed to record in RiskRouter:", (error as Error).message);
  }

  // STEP 8: Evolve on-chain signal weights based on which oracle called this trade right.
  // A signal is "correct" when its direction matched the realized PnL sign.
  try {
    const won = realizedPnlBps > 0;
    const matchedTrade = (s: { direction: string } | null): boolean => {
      if (!s) return false;
      const wasBullish = s.direction === "BULLISH";
      const wasBearish = s.direction === "BEARISH";
      const tradeWasLong = action === "LONG";
      // The signal predicted the trade direction AND the trade won, or predicted the
      // opposite AND the trade lost.
      const aligned = (tradeWasLong && wasBullish) || (!tradeWasLong && wasBearish);
      return aligned === won;
    };
    const tradeId = keccak256(
      encodePacked(["uint256", "uint64"], [agentId, commitRecord.seq])
    );
    await recordWeightOutcome(
      agentId,
      tradeId,
      matchedTrade(fusedSignal.alloraSignal),
      matchedTrade(fusedSignal.nansenSignal),
      matchedTrade(fusedSignal.elfaSignal),
      realizedPnlBps
    );
  } catch (error) {
    console.warn("[CommitReveal] Failed to record weight outcome:", (error as Error).message);
  }

  console.log(`\n[CommitReveal] === Cycle complete ===`);
  console.log(`[CommitReveal] revealTx: ${revealTxHash}`);
  console.log(`[CommitReveal] outcomeTx: ${outcomeTxHash}`);
  console.log(`[CommitReveal] PnL: ${realizedPnlBps} bps`);

  return {
    commitRecord,
    tradeExecution,
    revealTxHash,
    outcomeTxHash,
    realizedPnlBps,
  };
}
