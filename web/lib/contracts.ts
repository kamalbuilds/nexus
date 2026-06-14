/**
 * NEXUS contract addresses, ABIs (typed as const), and chain configs.
 * All reads go through viem against Mantle Sepolia (5003) by default.
 */

// ─── Chain Definitions ────────────────────────────────────────────────────────

export const mantleMainnet = {
  id: 5000,
  name: "Mantle",
  nativeCurrency: { name: "MNT", symbol: "MNT", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc.mantle.xyz"] },
  },
  blockExplorers: {
    default: { name: "MantleScan", url: "https://explorer.mantle.xyz" },
  },
} as const;

export const mantleSepolia = {
  id: 5003,
  name: "Mantle Sepolia",
  nativeCurrency: { name: "MNT", symbol: "MNT", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc.sepolia.mantle.xyz"] },
  },
  blockExplorers: {
    default: { name: "MantleScan Sepolia", url: "https://explorer.sepolia.mantle.xyz" },
  },
} as const;

// ─── ERC-8004 Registry Addresses ──────────────────────────────────────────────

export const ERC8004_ADDRESSES = {
  mainnet: {
    identity: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" as `0x${string}`,
    reputation: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63" as `0x${string}`,
  },
  sepolia: {
    identity: "0x8004A818BFB912233c491871b3d84c89A494BD9e" as `0x${string}`,
    reputation: "0x8004B663056A597Dffe9eCcC1965A193B7388713" as `0x${string}`,
  },
} as const;

// NEXUS deployed contract addresses (populated from deploy script output)
// These are set via env vars NEXT_PUBLIC_* after deploy
export const NEXUS_ADDRESSES = {
  agentIdentity: (process.env.NEXT_PUBLIC_AGENT_IDENTITY_ADDRESS ?? undefined) as `0x${string}` | undefined,
  decisionLog: (process.env.NEXT_PUBLIC_DECISION_LOG_ADDRESS ?? undefined) as `0x${string}` | undefined,
  riskRouter: (process.env.NEXT_PUBLIC_RISK_ROUTER_ADDRESS ?? undefined) as `0x${string}` | undefined,
  leaderboard: (process.env.NEXT_PUBLIC_LEADERBOARD_ADDRESS ?? undefined) as `0x${string}` | undefined,
  weightOracle: (process.env.NEXT_PUBLIC_WEIGHT_ORACLE_ADDRESS ?? undefined) as `0x${string}` | undefined,
  reputationHelper: (process.env.NEXT_PUBLIC_REPUTATION_HELPER_ADDRESS ?? undefined) as `0x${string}` | undefined,
  verifierConsensus: (process.env.NEXT_PUBLIC_VERIFIER_CONSENSUS_ADDRESS ?? undefined) as `0x${string}` | undefined,
};

// Block where VerifierConsensus was deployed (bounded getLogs start, never block 0).
export const VERIFIER_DEPLOY_BLOCK = BigInt(
  process.env.NEXT_PUBLIC_VERIFIER_DEPLOY_BLOCK ?? "0"
);

export const NEXUS_AGENT_ID = BigInt(process.env.NEXT_PUBLIC_NEXUS_AGENT_ID ?? "0");

// ─── ERC-8004 Identity Registry ABI (minimal read interface) ─────────────────

export const IDENTITY_REGISTRY_ABI = [
  {
    type: "function",
    name: "register",
    inputs: [
      { name: "metadataURI", type: "string" },
      {
        name: "attributes",
        type: "tuple[]",
        components: [
          { name: "key", type: "string" },
          { name: "value", type: "bytes" },
        ],
      },
    ],
    outputs: [{ name: "agentId", type: "uint256" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "getMetadataURI",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "", type: "string" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "ownerOf",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
] as const;

// ─── ERC-8004 Reputation Registry ABI (minimal read interface) ───────────────
// Aligned to ChaosChain Jan 2026 spec (IReputationRegistry in IERC8004Identity.sol):
//   getSummary(agentId, clientAddresses[], tag1, tag2) -> (uint64 count, int128 summaryValue, uint8 summaryValueDecimals)
// Return ORDER: count first, then summaryValue, then decimals — must match exactly.

export const REPUTATION_REGISTRY_ABI = [
  {
    type: "function",
    name: "getSummary",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "clientAddresses", type: "address[]" },
      { name: "tag1", type: "string" },
      { name: "tag2", type: "string" },
    ],
    outputs: [
      { name: "count", type: "uint64" },
      { name: "summaryValue", type: "int128" },
      { name: "summaryValueDecimals", type: "uint8" },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "giveFeedback",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "value", type: "int128" },
      { name: "valueDecimals", type: "uint8" },
      { name: "tag1", type: "string" },
      { name: "tag2", type: "string" },
      { name: "endpoint", type: "string" },
      { name: "feedbackURI", type: "string" },
      { name: "feedbackHash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;

// ─── NexusDecisionLog ABI (events we listen to) ──────────────────────────────

export const DECISION_LOG_ABI = [
  {
    type: "event",
    name: "DecisionCommitted",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true },
      { name: "commitHash", type: "bytes32", indexed: true },
      { name: "payloadHash", type: "bytes32", indexed: true },
      { name: "seq", type: "uint64", indexed: false },
      { name: "decisionType", type: "bytes32", indexed: false },
      { name: "payloadURI", type: "string", indexed: false },
      { name: "blockNumber", type: "uint256", indexed: false },
      { name: "timestamp", type: "uint256", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "event",
    name: "DecisionRevealed",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true },
      { name: "commitHash", type: "bytes32", indexed: true },
      { name: "intentHash", type: "bytes32", indexed: true },
      { name: "seq", type: "uint64", indexed: false },
      { name: "exitTxHash", type: "bytes32", indexed: false },
      { name: "realizedPnlBps", type: "int128", indexed: false },
      { name: "holdingBlocks", type: "uint64", indexed: false },
      { name: "blockNumber", type: "uint256", indexed: false },
      { name: "timestamp", type: "uint256", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "event",
    name: "OutcomeRecorded",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true },
      { name: "seq", type: "uint64", indexed: true },
      { name: "feedbackHash", type: "bytes32", indexed: false },
      { name: "score", type: "int128", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "function",
    name: "getSeqCounter",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getCommitBySeq",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "seq", type: "uint64" },
    ],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "blockNumber", type: "uint256" },
          { name: "timestamp", type: "uint256" },
          { name: "seq", type: "uint64" },
          { name: "revealed", type: "bool" },
          { name: "outcomeRecorded", type: "bool" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getSeqByHash",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "commitHash", type: "bytes32" },
    ],
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
  },
] as const;

// ─── NexusLeaderboard ABI ────────────────────────────────────────────────────

export const LEADERBOARD_ABI = [
  {
    type: "function",
    name: "getRankings",
    inputs: [
      { name: "offset", type: "uint64" },
      { name: "limit", type: "uint64" },
    ],
    outputs: [
      {
        name: "",
        type: "tuple[]",
        components: [
          { name: "agentId", type: "uint256" },
          { name: "successRateBps", type: "int128" },
          { name: "tradeCount", type: "uint64" },
          { name: "rank", type: "uint256" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getTotalAgents",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getAgentRank",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "agentId", type: "uint256" },
          { name: "successRateBps", type: "int128" },
          { name: "tradeCount", type: "uint64" },
          { name: "rank", type: "uint256" },
        ],
      },
    ],
    stateMutability: "view",
  },
] as const;

// ─── RiskRouter ABI ──────────────────────────────────────────────────────────

export const RISK_ROUTER_ABI = [
  {
    type: "function",
    name: "getPolicy",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "maxPositionUSD", type: "uint256" },
          { name: "maxDrawdownBps", type: "uint256" },
          { name: "minConvictionThreshold", type: "uint8" },
          { name: "maxDailyTradeCount", type: "uint8" },
          { name: "minSignalWeightBps", type: "uint32" },
          { name: "lastPolicyUpdateTime", type: "uint256" },
          { name: "active", type: "bool" },
          { name: "paused", type: "bool" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getCumulativePnL",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "cumulativePnL", type: "int128" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getTradeHistory",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple[]",
        components: [
          { name: "timestamp", type: "uint256" },
          { name: "positionUSD", type: "uint256" },
          { name: "pnlBps", type: "int128" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "isAgentPaused",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getTodayTradeCount",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "count", type: "uint8" }],
    stateMutability: "view",
  },
] as const;

// ─── NexusWeightOracle ABI ───────────────────────────────────────────────────
// Matches NexusWeightOracle.sol: getWeights(uint256 agentId) returns SignalWeights struct

export const WEIGHT_ORACLE_ABI = [
  {
    type: "function",
    name: "getWeights",
    // Contract signature: getWeights(uint256 agentId) external view returns (SignalWeights memory)
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "alloraWeight", type: "uint32" },
          { name: "nansenWeight", type: "uint32" },
          { name: "elfaWeight", type: "uint32" },
          { name: "lastUpdateTime", type: "uint256" },
          { name: "totalTrades", type: "uint64" },
          { name: "successfulTrades", type: "uint64" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getSuccessRate",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "", type: "uint32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "initializeWeights",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "recordTradeOutcome",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "tradeId", type: "bytes32" },
      { name: "alloraCorrect", type: "bool" },
      { name: "nansenCorrect", type: "bool" },
      { name: "elfaCorrect", type: "bool" },
      { name: "realizedPnlBps", type: "int128" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "event",
    name: "WeightsUpdated",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true },
      { name: "alloraWeight", type: "uint32", indexed: false },
      { name: "nansenWeight", type: "uint32", indexed: false },
      { name: "elfaWeight", type: "uint32", indexed: false },
      { name: "totalTrades", type: "uint64", indexed: false },
      { name: "successfulTrades", type: "uint64", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "event",
    name: "TradeAccuracyRecorded",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true },
      { name: "tradeId", type: "bytes32", indexed: true },
      { name: "alloraCorrect", type: "bool", indexed: false },
      { name: "nansenCorrect", type: "bool", indexed: false },
      { name: "elfaCorrect", type: "bool", indexed: false },
      { name: "realizedPnlBps", type: "int128", indexed: false },
    ],
    anonymous: false,
  },
] as const;

// ─── AgentIdentity ABI ───────────────────────────────────────────────────────

export const AGENT_IDENTITY_ABI = [
  {
    type: "function",
    name: "getAgentWallet",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getMetadataURI",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "", type: "string" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getOwner",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "registered",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
] as const;

// ─── Deploy block constant (for bounded getLogs) ──────────────────────────────
// Set to the block where NEXUS contracts were deployed on Mantle Sepolia.
// NEVER scan from block 0 — browser RPC sessions will time out.
export const DEPLOY_BLOCK = BigInt(
  process.env.NEXT_PUBLIC_DEPLOY_BLOCK ?? "0"
);

// Max blocks to scan per getLogs call (bounded per anti-AI-slop rules)
export const MAX_BLOCKS_PER_SCAN = BigInt(10_000);

// ─── VerifierConsensus ABI (staked ERC-8004 verifier swarm) ──────────────────
// Reads + events for the multi-agent consensus + slashing mechanic.

export const VERIFIER_CONSENSUS_ABI = [
  {
    type: "function",
    name: "roundCount",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "supermajorityBps",
    inputs: [],
    outputs: [{ name: "", type: "uint32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "minVoters",
    inputs: [],
    outputs: [{ name: "", type: "uint32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "minBond",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "slashBps",
    inputs: [],
    outputs: [{ name: "", type: "uint32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getRound",
    inputs: [{ name: "roundId", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "tradeAgentId", type: "uint256" },
          { name: "commitHash", type: "bytes32" },
          { name: "intentHash", type: "bytes32" },
          { name: "seq", type: "uint64" },
          { name: "openedAt", type: "uint64" },
          { name: "deadline", type: "uint64" },
          { name: "opener", type: "address" },
          { name: "approvals", type: "uint32" },
          { name: "rejections", type: "uint32" },
          { name: "status", type: "uint8" },
          { name: "settled", type: "bool" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getVotes",
    inputs: [{ name: "roundId", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple[]",
        components: [
          { name: "verifierAgentId", type: "uint256" },
          { name: "verifier", type: "address" },
          { name: "approve", type: "bool" },
          { name: "rationaleHash", type: "bytes32" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getVerifier",
    inputs: [{ name: "verifier", type: "address" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "agentId", type: "uint256" },
          { name: "bond", type: "uint256" },
          { name: "active", type: "bool" },
          { name: "correctVotes", type: "uint64" },
          { name: "wrongVotes", type: "uint64" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "verifierByAgentId",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "isTradeApproved",
    inputs: [{ name: "commitHash", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "event",
    name: "RoundOpened",
    inputs: [
      { name: "roundId", type: "uint256", indexed: true },
      { name: "tradeAgentId", type: "uint256", indexed: true },
      { name: "commitHash", type: "bytes32", indexed: true },
      { name: "intentHash", type: "bytes32", indexed: false },
      { name: "seq", type: "uint64", indexed: false },
      { name: "deadline", type: "uint64", indexed: false },
      { name: "opener", type: "address", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "event",
    name: "VoteCast",
    inputs: [
      { name: "roundId", type: "uint256", indexed: true },
      { name: "verifierAgentId", type: "uint256", indexed: true },
      { name: "verifier", type: "address", indexed: true },
      { name: "approve", type: "bool", indexed: false },
      { name: "rationaleHash", type: "bytes32", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "event",
    name: "RoundFinalized",
    inputs: [
      { name: "roundId", type: "uint256", indexed: true },
      { name: "commitHash", type: "bytes32", indexed: true },
      { name: "approved", type: "bool", indexed: false },
      { name: "approvals", type: "uint32", indexed: false },
      { name: "rejections", type: "uint32", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "event",
    name: "RoundSettled",
    inputs: [
      { name: "roundId", type: "uint256", indexed: true },
      { name: "commitHash", type: "bytes32", indexed: true },
      { name: "realizedProfitable", type: "bool", indexed: false },
      { name: "totalSlashed", type: "uint256", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "event",
    name: "VerifierSlashed",
    inputs: [
      { name: "roundId", type: "uint256", indexed: true },
      { name: "verifierAgentId", type: "uint256", indexed: true },
      { name: "verifier", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
      { name: "feedbackHash", type: "bytes32", indexed: false },
    ],
    anonymous: false,
  },
  {
    type: "event",
    name: "VerifierRewarded",
    inputs: [
      { name: "roundId", type: "uint256", indexed: true },
      { name: "verifierAgentId", type: "uint256", indexed: true },
      { name: "verifier", type: "address", indexed: true },
      { name: "feedbackHash", type: "bytes32", indexed: false },
    ],
    anonymous: false,
  },
] as const;

// Round status enum mirror (VerifierConsensus.RoundStatus).
export const ROUND_STATUS = ["Open", "Approved", "Rejected", "Settled"] as const;
