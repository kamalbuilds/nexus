/**
 * NEXUS Configuration
 * All secrets loaded from .env (never hardcoded)
 */

import "dotenv/config";

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(
      `[NEXUS] Missing required environment variable: ${key}\n` +
      `Please set it in your .env file. See .env.example for all required vars.`
    );
  }
  return value;
}

function optionalEnv(key: string, fallback: string): string {
  return process.env[key] || fallback;
}

export const config = {
  // LLM Provider (OpenRouter)
  openrouter: {
    apiKey: () => requireEnv("OPENROUTER_API_KEY"),
    baseUrl: "https://openrouter.ai/api/v1",
    models: {
      referee: "meta-llama/llama-3.3-70b-instruct:free",      // Debate synthesis
      analyst: "meta-llama/llama-3.3-70b-instruct:free",     // Fast Bull/Bear analysis
    },
    siteUrl: optionalEnv("OPENROUTER_SITE_URL", "https://nexus.trading"),
    siteName: "NEXUS Trading Agent",
  },

  // Oracle Signal Sources
  signals: {
    allora: {
      apiKey: () => requireEnv("ALLORA_API_KEY"),
      baseUrl: "https://api.allora.network",
      // Topic 1: BTC 8h, Topic 3: ETH 8h, Topic 13: cross-chain macro
      topicIds: [1, 3],
    },
    nansen: {
      apiKey: () => requireEnv("NANSEN_API_KEY"),
      baseUrl: "https://api.nansen.ai",
      chains: ["mantle"],
      // Cache netflow for 5 min (well within 20 req/sec rate limit)
      cacheTtlMs: 5 * 60 * 1000,
    },
    elfa: {
      apiKey: () => requireEnv("ELFA_API_KEY"),
      baseUrl: "https://api.elfa.ai",
      timeWindow: "4h",
    },
    siliconDna: {
      feedUrl: "https://rtt.phoenix-ai.work/api/public-feed",
      stressThreshold: 0.721,  // arb_revert_ratio > 72.1% pauses execution
    },
    bybit: {
      // Bybit V5 REST — no auth required for market data
      baseUrl: "https://api.bybit.com",
      symbol: "MNTUSDT",
      klineInterval: "60",  // 1h candles
    },
  },

  // Active network selection. NETWORK=mainnet routes DEX execution to Mantle mainnet
  // venues; anything else (default) targets Mantle Sepolia. This keeps the chain object,
  // RPC, registries and DEX router/token addresses consistent end-to-end (fixes the
  // "mainnet router addresses while sending Sepolia txs" split-brain).
  network: optionalEnv("NETWORK", "sepolia").toLowerCase() === "mainnet" ? "mainnet" : "sepolia",

  // Mantle Networks
  mantle: {
    sepolia: {
      chainId: 5003,
      rpcUrl: () => optionalEnv("MANTLE_RPC_URL", "https://rpc.sepolia.mantle.xyz"),
      identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e" as `0x${string}`,
      reputationRegistry: "0x8004B663056A597Dffe9eCcC1965A193B7388713" as `0x${string}`,
    },
    mainnet: {
      chainId: 5000,
      rpcUrl: () => optionalEnv("MANTLE_RPC_URL", "https://rpc.mantle.xyz"),
      identityRegistry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" as `0x${string}`,
      reputationRegistry: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63" as `0x${string}`,
    },
  },

  // Deployed contract addresses (set after deployment)
  contracts: {
    agentIdentity: () => requireEnv("AGENT_IDENTITY_ADDRESS") as `0x${string}`,
    nexusDecisionLog: () => requireEnv("NEXUS_DECISION_LOG_ADDRESS") as `0x${string}`,
    riskRouter: () => requireEnv("RISK_ROUTER_ADDRESS") as `0x${string}`,
    reputationHelper: () => requireEnv("REPUTATION_HELPER_ADDRESS") as `0x${string}`,
    nexusRouter: optionalEnv("NEXUS_ROUTER_ADDRESS", "0x0000000000000000000000000000000000000000") as `0x${string}`,
    nexusWeightOracle: optionalEnv("NEXUS_WEIGHT_ORACLE_ADDRESS", "0x0000000000000000000000000000000000000000") as `0x${string}`,
  },

  // Agent Wallets
  wallets: {
    agentPrivateKey: () => requireEnv("AGENT_WALLET_PRIVATE_KEY") as `0x${string}`,
    ownerPrivateKey: () => requireEnv("OWNER_WALLET_PRIVATE_KEY") as `0x${string}`,
  },

  // Agent Configuration
  agent: {
    name: optionalEnv("AGENT_NAME", "NEXUS Trading Agent v1"),
    agentId: () => BigInt(optionalEnv("AGENT_ID", "1")),
    maxPositionUSD: parseInt(optionalEnv("MAX_POSITION_USD", "50")),       // $50 conservative
    maxDrawdownBps: parseInt(optionalEnv("MAX_DRAWDOWN_BPS", "500")),      // 5% drawdown cap
    minConvictionThreshold: parseInt(optionalEnv("MIN_CONVICTION_THRESHOLD", "65")),
    maxDailyTrades: parseInt(optionalEnv("MAX_DAILY_TRADES", "3")),
    minSignalWeightBps: parseInt(optionalEnv("MIN_SIGNAL_WEIGHT_BPS", "1000")), // 10% min per signal
    cyclePeriodMs: parseInt(optionalEnv("CYCLE_PERIOD_MS", "300000")),     // 5 min default
  },

  // Debate Engine
  debate: {
    timeoutSeconds: 45,
    maxRounds: 3,
    bullSystemPrompt: `You are a bullish crypto trading analyst specializing in Mantle (MNT) and DeFi markets.
Given the current multi-oracle trading signals, construct a compelling bullish argument.
Include: price targets, key support levels, momentum indicators, and any relevant narrative tailwinds.
Reference the specific signal data provided. Be precise and data-driven.
Keep response under 250 words.`,
    bearSystemPrompt: `You are a bearish crypto trading analyst specializing in Mantle (MNT) and DeFi markets.
Given the current multi-oracle trading signals, construct a compelling bearish argument.
Include: resistance levels, momentum divergences, macro risks, and narrative headwinds.
Reference the specific signal data provided. Be critical and highlight the downside risks.
Keep response under 250 words.`,
    refereeSystemPrompt: `You are a neutral trading referee synthesizing a bull vs bear debate about MNT/crypto markets.
Weigh both arguments based on the strength of evidence and signal quality.
Assign a final conviction score:
  - 0-49: Skip trade (bearish dominates or signals are conflicting/weak)
  - 50-64: Marginal, only trade with very high signal alignment
  - 65-100: Execute trade (conviction threshold met)

Respond ONLY with valid JSON in this exact format (no markdown, no extra text):
{"conviction": <0-100>, "direction": "<BULLISH|BEARISH|NEUTRAL>", "reasoning": "<max 100 words>"}`,
  },

  // DEX Configuration. Mainnet venues are the canonical Mantle addresses; Sepolia has no
  // canonical Agni/Merchant Moe deployment, so those must be supplied via *_SEPOLIA env
  // overrides before Phase-1 testnet swaps. Token decimals are pinned so PnL math is exact.
  dex: {
    agniSwapRouter: (
      process.env.NETWORK?.toLowerCase() === "mainnet"
        ? "0x319B69888b0d11cEC22caA5034e25FfFBDc88421"
        : optionalEnv("AGNI_SWAP_ROUTER_SEPOLIA", "0x319B69888b0d11cEC22caA5034e25FfFBDc88421")
    ) as `0x${string}`,
    merchantMoeLbRouter: (
      process.env.NETWORK?.toLowerCase() === "mainnet"
        ? "0x013e138EF6008ae5FDFDE29700e3f2Bc61d21E3a"
        : optionalEnv("MERCHANT_MOE_ROUTER_SEPOLIA", "0x013e138EF6008ae5FDFDE29700e3f2Bc61d21E3a")
    ) as `0x${string}`,
    wmnt: (
      process.env.NETWORK?.toLowerCase() === "mainnet"
        ? "0x78c1b0C915c4FAA5FffA6CAbf0219DA63d7f4cb8"
        : optionalEnv("WMNT_SEPOLIA", "0x78c1b0C915c4FAA5FffA6CAbf0219DA63d7f4cb8")
    ) as `0x${string}`,
    usdt0: (
      process.env.NETWORK?.toLowerCase() === "mainnet"
        ? "0x779Ded0c9e1022225f8E0630b35a9b54bE713736"
        : optionalEnv("USDT0_SEPOLIA", "0x779Ded0c9e1022225f8E0630b35a9b54bE713736")
    ) as `0x${string}`,
    // Decimals for decimals-normalized PnL (WMNT 18, USDT0 6 on Mantle).
    wmntDecimals: 18,
    usdt0Decimals: 6,
    gasMultiplier: 3,
    gasMinimum: 300_000n,
  },

  // Logging
  logging: {
    level: optionalEnv("LOG_LEVEL", "info"),
    logDecisions: true,
    logSignals: true,
  },
};

/**
 * Validates all required env vars are present before starting the agent loop.
 * Throws with a clear message listing each missing variable.
 */
export function validateConfig(): void {
  const required: Array<[string, string]> = [
    ["OPENROUTER_API_KEY", "OpenRouter API key for LLM debate engine"],
    ["ALLORA_API_KEY", "Allora Network API key for price inference"],
    ["NANSEN_API_KEY", "Nansen API key for smart money netflow"],
    ["ELFA_API_KEY", "Elfa AI API key for sentiment signals"],
    ["AGENT_WALLET_PRIVATE_KEY", "Private key of the agent hot wallet (no funds, just signing)"],
    ["OWNER_WALLET_PRIVATE_KEY", "Private key of the owner wallet (funded, for contract ownership)"],
    ["MANTLE_RPC_URL", "Mantle Sepolia RPC URL (https://rpc.sepolia.mantle.xyz)"],
    ["AGENT_IDENTITY_ADDRESS", "Deployed AgentIdentity contract address"],
    ["NEXUS_DECISION_LOG_ADDRESS", "Deployed NexusDecisionLog contract address"],
    ["RISK_ROUTER_ADDRESS", "Deployed RiskRouter contract address"],
    ["REPUTATION_HELPER_ADDRESS", "Deployed ReputationHelper contract address"],
    ["AGENT_ID", "On-chain agent ID from AgentIdentity registration"],
  ];

  const missing: string[] = [];
  for (const [key, description] of required) {
    if (!process.env[key]) {
      missing.push(`  ${key} - ${description}`);
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `[NEXUS] Missing required environment variables:\n${missing.join("\n")}\n\n` +
      `Copy .env.example to .env and fill in the values.`
    );
  }
}

export type Config = typeof config;
