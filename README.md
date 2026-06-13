# NEXUS: Verifiable Multi-Oracle Signal-Fusion Trading Agent on Mantle

A cryptographically-provable multi-agent trading system where every decision is timestamped via commit-reveal protocol, every signal is attribution-weighted across oracle sources, and every agent's edge compounds on-chain via ERC-8004 reputation anchored to real trade outcomes.

## Winning Thesis

Current AI trading agents are unverifiable black boxes. NEXUS eliminates three critical failure modes:

1. **No decision provenance** — Every trade decision is EIP-712 signed and hash-anchored on Mantle before execution, proving timing.
2. **Single-oracle fragility** — Three oracle sources (Allora ML inference, Nansen smart-money netflow, Elfa sentiment) run in parallel with dynamic weights that update based on accuracy.
3. **Reputation without accountability** — ERC-8004 reputation is fed exclusively by objective on-chain trade outcomes (PnL), not self-reports.

## Architecture

```
Signal Sources (Allora + Nansen + Elfa + Silicon DNA MEV circuit breaker)
        ↓
   Signal Fusion (attribution-weighted sum, on-chain stored weights)
        ↓
   Multi-Agent Debate (Bull + Bear + Referee via OpenRouter, LangGraph)
        ↓
   Mantle Blockchain (commit-reveal decision log, risk policy validation)
        ↓
   DEX Execution (Agni V3 + Merchant Moe routers, on-chain SwapRouted audit log)
        ↓
   Outcome Scoring (ERC-8004 giveFeedback with realized PnL)
```

See `HANDOFF.md` for the module-by-module status and the deploy/run checklist.

## Quick Start

### Prerequisites

- Node.js 22+
- Python 3.12+
- Foundry (for contracts: `curl -L https://foundry.paradigm.xyz | bash`)
- Environment variables in `.env` (copy from `.env.example`)

### Install

```bash
# Root monorepo setup
npm install -ws

# Or per-workspace
cd contracts && npm install
cd agent && npm install
cd web && npm install
```

### Deploy Contracts (Mantle Sepolia 5003)

```bash
cd contracts
forge build
forge test --fork-url https://rpc.sepolia.mantle.xyz
forge script DeployNEXUS --rpc-url https://rpc.sepolia.mantle.xyz --broadcast
```

### Run Agent Locally

```bash
cd agent
npm run dev
# Starts signal fusion loop → debate engine → commit-reveal cycle
```

### Start Frontend

```bash
cd web
npm run dev
# Open http://localhost:3000
```

## Workspaces

| Workspace | Purpose | Tech |
|-----------|---------|------|
| `contracts/` | Smart contracts (Foundry) | Solidity 0.8.25 |
| `agent/` | Signal fusion + orchestration + OpenRouter LLM calls | TypeScript, Node.js 22 |
| `web/` | Dashboard, debate stream, leaderboard, proof explorer | Next.js 15 + Wagmi v2 |

## Key Contracts

| Contract | Purpose |
|----------|---------|
| `NexusDecisionLog.sol` | Commit-reveal event log proving pre-outcome decision |
| `NexusRouter.sol` | On-chain routing oracle: resolves venue (Agni V3 / Merchant Moe) per pair and emits a SwapRouted audit event the agent calls before each swap |
| `RiskRouter.sol` | Per-agent policy enforcement (max position, drawdown, conviction) |
| `NexusWeightOracle.sol` | On-chain storage of signal oracle weights + update logic |
| `NexusLeaderboard.sol` | Reads ERC-8004 ReputationRegistry, ranks agents by successRate |

## Configuration

All secrets and configuration come from `.env`. Never hardcode keys. Refer to `.env.example` for required variables.

### Mantle Network Details

- **Mainnet**: chainId 5000, RPC `https://rpc.mantle.xyz`, gas token MNT
- **Sepolia**: chainId 5003, RPC `https://rpc.sepolia.mantle.xyz`, gas token MNT

### ERC-8004 Registries

- **Identity** (Mainnet): `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`
- **Reputation** (Mainnet): `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`
- **Identity** (Sepolia): `0x8004A818BFB912233c491871b3d84c89A494BD9e`
- **Reputation** (Sepolia): `0x8004B663056A597Dffe9eCcC1965A193B7388713`

## Signal Oracles

1. **Allora** — ML ensemble price prediction for BTC/ETH (topics 1/3)
2. **Nansen** — Smart-money netflow on Mantle (wallet labels: Fund, Smart Trader)
3. **Elfa AI** — Trending crypto narratives + social sentiment
4. **Silicon DNA** — MEV stress circuit breaker (`arb_revert_ratio` > 72.1% pauses execution)

## Testing

```bash
# Contracts
cd contracts && forge test --fork-url https://rpc.sepolia.mantle.xyz

# Agent
cd agent && npm test

# Web
cd web && npm test
```

## Demo

The 5-minute live-stream demo flow:

1. Commitment anchored on-chain before execution
2. Real-time debate transcript (Bull + Bear + Referee)
3. Swap execution on Mantle with full gas accounting
4. Proof explorer resolving commitHash to full decision provenance
5. Leaderboard showing agent reputation (outcome-anchored, not self-reported)

## Production Deployment

1. Deploy contracts to Mantle Mainnet (chainId 5000)
2. Register agent on mainnet IdentityRegistry
3. Run with conservative risk policy: max position $50, max 3 trades/day, min conviction 65
4. Monitor for 24 hours
5. Post decision log analytics to public leaderboard

## Forks and Attribution

This project builds on permissively-licensed open-source work:

- **TauricResearch/TradingAgents** (Apache-2.0) — Multi-analyst debate architecture
- **Stephen-Kimoi/ai-trading-agent-template** (MIT) — RiskRouter, EIP-712 TradeIntent
- **chainstacklabs/web3-ai-trading-agent** (Apache-2.0) — GAN backtesting pipeline
- **erc-8004/erc-8004-contracts** (MIT) — ERC-8004 interfaces and reference implementations
- **noboru59631/elfaquant** (MIT) — Mantle DEX gas-safety constants, WMNT/USDT addresses

See `ATTRIBUTION.md` for full details with commit hashes.

## License

MIT (matching upstream forks)

## Support

For issues, questions, or integration help, open an issue in this repo or check `KNOWN-RPC-ISSUES.md` for chain-specific quirks.
