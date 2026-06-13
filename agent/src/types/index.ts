/**
 * Type definitions for NEXUS trading agent
 */

// On-chain TradeIntent struct (matches NexusDecisionLog.sol TradeIntent exactly)
export interface TradeIntent {
  agentId: bigint;
  agentWallet: `0x${string}`;
  decisionType: `0x${string}`; // keccak256("TRADE") — bound into the EIP-712 signature
  pair: `0x${string}`;         // keccak256("MNT/USDT") as bytes32
  action: `0x${string}`;       // keccak256("LONG") or keccak256("SHORT")
  amountUsdScaled: bigint;     // USD amount x 1e6
  conviction: number;          // 0-100 uint8
  alloraWeightBps: number;     // uint32, sum with nansen+elfa = 10_000
  nansenWeightBps: number;
  elfaWeightBps: number;
  maxSlippageBps: number;      // uint32
  nonce: bigint;               // uint64
  deadline: bigint;            // uint64
  debateTranscriptHash: `0x${string}`;
}

// Human-readable trade intent before encoding to on-chain format
export interface HumanTradeIntent {
  pair: string;           // "MNT/USDT"
  action: "LONG" | "SHORT";
  amountUsd: number;      // plain USD amount
  conviction: number;     // 0-100
  alloraWeightBps: number;
  nansenWeightBps: number;
  elfaWeightBps: number;
  maxSlippageBps: number;
  debateTranscriptHash: string;
}

export interface SignalData {
  source: "allora" | "nansen" | "elfa" | "bybit";
  value: number;          // Normalized 0-1
  direction: "BULLISH" | "BEARISH" | "NEUTRAL";
  confidence: number;     // 0-100
  timestamp: number;
  rawData: Record<string, unknown>;
}

export interface FusedSignal {
  direction: "BULLISH" | "BEARISH" | "NEUTRAL";
  strength: number;       // 0-100
  alloraSignal: SignalData | null;
  nansenSignal: SignalData | null;
  elfaSignal: SignalData | null;
  bybitSignal: SignalData | null;
  weights: {
    allora: number;       // 0-1 (sum = 1)
    nansen: number;
    elfa: number;
  };
  // Bps versions for on-chain (sum = 10_000)
  weightsBps: {
    allora: number;
    nansen: number;
    elfa: number;
  };
  timestamp: number;
}

export interface DebateRound {
  role: "bull" | "bear" | "referee";
  message: string;
  conviction?: number;
  timestamp: number;
}

/**
 * Multi-round debate state machine (adapted from TauricResearch/TradingAgents Apache-2.0).
 * Tracks full conversation history so each analyst can rebut the opposing argument.
 */
export interface DebateState {
  bullHistory: string;
  bearHistory: string;
  history: string;
  currentResponse: string;
  count: number;
}

export interface DebateResult {
  conviction: number;     // 0-100 final conviction
  direction: "BULLISH" | "BEARISH" | "NEUTRAL";
  transcript: DebateRound[];
  transcriptHash: `0x${string}`;
  timestamp: number;
}

export interface CommitRecord {
  commitHash: `0x${string}`;
  payloadHash: `0x${string}`;
  seq: bigint;
  blockNumber: bigint;
  salt: `0x${string}`;
  timestamp: number;
  encodedPayload: `0x${string}`;
}

export interface TradeExecution {
  entryTxHash: `0x${string}`;
  entryPrice: number;
  exitPrice: number | null;
  amountIn: bigint;
  amountOut: bigint | null;
  realizedPnlBps: number | null;
  holdingBlocks: number | null;
  entryTimestamp: number;
  exitTimestamp: number | null;
  router: "agni" | "merchant-moe" | "fluxion-v3";
}

export interface AgentConfig {
  agentId: bigint;
  agentWalletAddress: `0x${string}`;
  name: string;
  maxPositionUSD: number;
  maxDrawdownBps: number;
  minConvictionThreshold: number;
  maxDailyTrades: number;
}

export interface MevStressStatus {
  arbRevertRatio: number;  // Silicon DNA arb_revert_ratio
  isStressed: boolean;     // ratio > 0.721
  timestamp: number;
}

export interface SwapParams {
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  amountIn: bigint;
  amountOutMin: bigint;
  recipient: `0x${string}`;
  deadline: bigint;
  slippageBps: number;
}

export interface SwapResult {
  txHash: `0x${string}`;
  amountIn: bigint;
  amountOut: bigint;
  router: "agni" | "merchant-moe";
  gasUsed: bigint;
}

export interface AlloraInference {
  topic_id: number;
  network_inference_normalized: number;
  confidence_interval_percentiles?: Array<{ value: string }>;
  timestamp: number;
}

export interface BybitKlineData {
  startTime: string;
  openPrice: string;
  highPrice: string;
  lowPrice: string;
  closePrice: string;
  volume: string;
  turnover: string;
}

export interface NexusCycleResult {
  cycleId: string;
  fusedSignal: FusedSignal;
  debateResult: DebateResult;
  mevStatus: MevStressStatus;
  tradeExecuted: boolean;
  commitRecord?: CommitRecord;
  tradeExecution?: TradeExecution;
  skipReason?: string;
  timestamp: number;
}
