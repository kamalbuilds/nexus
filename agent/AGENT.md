# NEXUS Trading Agent

Multi-oracle signal fusion trading agent with cryptographic decision provenance on Mantle.

## Architecture

```
Signal Layer
  Allora ML Inference (BTC/ETH 8h topics 1,3)
  Nansen Smart Money Netflow (Mantle chain, 5min cache)
  Elfa AI Trending Narratives (4h window)
  Bybit V5 OHLC (MNTUSDT, 1h candles, fallback + validation)
  Silicon DNA MEV Feed (circuit breaker, arb_revert_ratio > 72.1%)
        |
        v
Attribution-Weighted Signal Fusion
  Weights: Allora 40% / Nansen 35% / Elfa 25% (updated from NexusWeightOracle)
        |
        v
Multi-Agent Debate (OpenRouter LLMs)
  Bull Analyst -> bullish thesis (gemini-2.0-flash-exp)
  Bear Analyst -> bearish thesis (gemini-2.0-flash-exp)
  Referee -> conviction 0-100 + direction (claude-sonnet-4)
        |
        v (conviction >= 65 AND signal not NEUTRAL)
Commit-Reveal Cycle (on Mantle)
  1. EIP-712 sign TradeIntent with agent wallet
  2. commitDecision() -> NexusDecisionLog (DecisionCommitted event)
  3. Execute swap: Agni SwapRouter or Merchant Moe LB Router
  4. revealDecision() -> NexusDecisionLog (DecisionRevealed event)
  5. recordOutcome() -> ERC-8004 ReputationRegistry (via NexusDecisionLog)
```

## Prerequisites

1. Node.js 22+ (`node --version` should print v22.x.x)
2. Contracts deployed to Mantle Sepolia (see `../contracts/README.md`)
3. Agent registered on AgentIdentity contract
4. Owner wallet funded with MNT on Mantle Sepolia (https://faucet.sepolia.mantle.xyz)

## Setup

```bash
# Install dependencies
npm install --no-workspaces

# Copy and fill environment variables
cp .env.example .env
# Edit .env with your API keys and deployed contract addresses
```

## Required Environment Variables

| Variable | Description |
|---|---|
| `OPENROUTER_API_KEY` | OpenRouter API key for Bull/Bear/Referee LLM calls |
| `ALLORA_API_KEY` | Allora Network API key for ML price inference |
| `NANSEN_API_KEY` | Nansen API key for smart money netflow |
| `ELFA_API_KEY` | Elfa AI API key for social sentiment signals |
| `AGENT_WALLET_PRIVATE_KEY` | Agent hot wallet key (no funds, signing only) |
| `OWNER_WALLET_PRIVATE_KEY` | Owner wallet key (holds MNT for trading) |
| `MANTLE_RPC_URL` | Mantle Sepolia RPC (`https://rpc.sepolia.mantle.xyz`) |
| `AGENT_IDENTITY_ADDRESS` | Deployed AgentIdentity contract address |
| `NEXUS_DECISION_LOG_ADDRESS` | Deployed NexusDecisionLog contract address |
| `RISK_ROUTER_ADDRESS` | Deployed RiskRouter contract address |
| `REPUTATION_HELPER_ADDRESS` | Deployed ReputationHelper contract address |
| `AGENT_ID` | On-chain agent ID from AgentIdentity.registerAgent() |

See `.env.example` for all optional variables and their defaults.

## Deploy Contracts First

Before running the agent, deploy all contracts:

```bash
cd ../contracts
export OWNER_WALLET_PRIVATE_KEY=<your-key>
forge script script/DeployNEXUS.s.sol \
  --rpc-url https://rpc.sepolia.mantle.xyz \
  --broadcast
```

Copy the deployed addresses into your `.env` file.

## Register Agent

After deploying, register the agent identity:

```typescript
// Call AgentIdentity.registerAgent() with:
//   metadataURI: "https://nexus.trading/agent/1/metadata.json"
//   attrs: [{ key: "strategy", value: "multi-oracle-debate" }]
// Then call assignAgentWallet() with the agent wallet address
```

## Run the Agent

```bash
# Development (with file watching)
npm run dev

# Production
npm run agent

# Type check only
npm run typecheck
```

## Agent Cycle Flow

Each cycle (default 5 minutes):

1. Fetch all 4 oracle signals in parallel (Allora, Nansen, Elfa, Bybit)
2. Check Silicon DNA MEV circuit breaker
3. If MEV stress: skip trade, log reason, wait for next cycle
4. Run multi-agent debate (Bull/Bear/Referee via OpenRouter)
5. If conviction < 65 or signal is NEUTRAL: skip trade
6. If agent is paused by RiskRouter: skip trade
7. Execute full commit-reveal cycle:
   - EIP-712 sign TradeIntent
   - commitDecision() (anchors decision pre-execution)
   - Execute swap on Agni or Merchant Moe LB Router
   - revealDecision() (proves timing: commit block < reveal block)
   - recordOutcome() (posts PnL to ERC-8004 ReputationRegistry)
8. Wait for next cycle

## Gas Policy

From ElfaQuant research: the Mantle DEX QuoterV2 underestimates gas by ~40k due to the transferFrom callback.

Applied automatically: `gasLimit = max(quotedGas * 3, 300_000)`

## Risk Guardrails

All enforced on-chain via RiskRouter contract:

- Max position: $50 USD (configurable via `MAX_POSITION_USD`)
- Max drawdown: 5% before agent pauses (configurable via `MAX_DRAWDOWN_BPS`)
- Min conviction: 65/100 from debate synthesis
- Max trades: 3 per calendar day
- Policy updates require 24h timelock (owner only, never agent wallet)

## Signal Attribution

After each trade, signal weights can be updated on NexusWeightOracle based on which
signals correctly predicted the outcome. This creates an auditable, self-improving
attribution system that rewards accurate oracle sources over time.

## Proof Verification

For any trade, the full provenance chain is verifiable:

1. `DecisionCommitted(agentId, commitHash, payloadHash, seq, ...)` event: proves decision timing
2. `DecisionRevealed(agentId, ..., exitTxHash, realizedPnlBps, holdingBlocks, ...)`: proves outcome
3. ERC-8004 `giveFeedback()`: objective on-chain reputation update

Block delta between commit and reveal = `holdingBlocks` (proves no backdating).

## DEX Routing

| Pair | Router | Address |
|---|---|---|
| MNT/USDT (and reverse) | Merchant Moe LB Router | `0x013e138EF6008ae5FDFDE29700e3f2Bc61d21E3a` |
| Other pairs | Agni SwapRouter | `0x319B69888b0d11cEC22caA5034e25FfFBDc88421` |

## Attribution

- Multi-agent debate architecture: TauricResearch/TradingAgents (Apache-2.0)
- RiskRouter design: Stephen-Kimoi/ai-trading-agent-template (MIT)
- Gas constants (max(quotedGas*3, 300_000)): noboru59631/elfaquant (MIT)
- MEV circuit breaker: Silicon DNA public feed (rtt.phoenix-ai.work)
