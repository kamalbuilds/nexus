# Attribution

This project forks and adapts the following permissively-licensed works.

## TauricResearch/TradingAgents (Apache-2.0)

**Source:** https://github.com/TauricResearch/TradingAgents
**License:** Apache-2.0
**What we use:**
- Multi-analyst debate architecture (Bull Analyst, Bear Analyst, Referee)
- `should_continue_debate` routing logic from `tradingagents/graph/conditional_logic.py`
- `InvestDebateState` TypedDict structure from `tradingagents/agents/utils/agent_states.py`
- SQLite checkpoint resume pattern from `tradingagents/graph/checkpointer.py`
- Debate config and round termination logic

**Adaptations:**
- Reimplemented in TypeScript (not Python) with full multi-round state machine
- `DebateState` mirrors `InvestDebateState` fields: `bullHistory`, `bearHistory`, `history`, `currentResponse`, `count`
- Routing: `count >= 2*maxRounds` goes to Referee; last was Bull means Bear next; otherwise Bull next
- Swapped Yahoo Finance data sources for on-chain oracles (Allora + Nansen + Elfa)
- Each analyst receives full `history` and `currentResponse` in prompt (rebuttal model)
- Referee receives full transcript history, not just last round
- Output anchors debate transcript hash to NexusDecisionLog commit pre-execution

**File locations in NEXUS:**
- `agent/src/debate-engine/index.ts` (multi-round state machine)
- `agent/src/types/index.ts` (`DebateState` interface)

## Stephen-Kimoi/ai-trading-agent-template (MIT)

**Source:** https://github.com/Stephen-Kimoi/ai-trading-agent-template
**License:** MIT
**What we use:**
- `RiskRouter.sol` contract architecture (per-agent policy enforcement)
- EIP-712 `TradeIntent` struct and signing pattern
- Anti-sybil `submitFeedback` pattern
- `SHARED_CONTRACTS.md` ABI helper documentation

**Adaptations:**
- Replaced Kraken CEX-only execution with Mantle DEX (Agni V3 + Merchant Moe)
- Updated `giveFeedback` to use canonical ERC-8004 spec (`int128 value` not `uint8`)
- Integrated commit-reveal timing proof
- Added Silicon DNA MEV circuit breaker
- Policy enforcement now applies at decision log level (not just validation)

**File locations in NEXUS:**
- `contracts/src/RiskRouter.sol`
- `agent/src/types/TradeIntent.ts`
- `contracts/test/RiskRouter.t.sol`

## chainstacklabs/web3-ai-trading-agent (Apache-2.0)

**Source:** https://github.com/chainstacklabs/web3-ai-trading-agent
**License:** Apache-2.0
**What we use:**
- GAN synthetic data pipeline for backtesting
- Foundry fork test workflow pattern
- Stateful vs stateless agent design pattern
- Reinforcement learning fine-tuning scaffold

**Adaptations:**
- Adapted data collector to Mantle swap events (Agni / Merchant Moe instead of BASE Uniswap V4)
- Backtesting now runs against real Mantle on-chain swap history
- Added signal weight attribution breakdown per trade
- Created `NexusWeightOracle.sol` to store backtest insights on-chain

**File locations in NEXUS:**
- `agent/src/backtest/`
- `contracts/src/NexusWeightOracle.sol`

## erc-8004/erc-8004-contracts (MIT)

**Source:** https://github.com/erc-8004/erc-8004-contracts
**License:** MIT (verify on repo)
**What we use:**
- `IIdentityRegistry.sol` interface
- `IReputationRegistry.sol` interface
- `IValidationRegistry.sol` interface
- Reference implementation and test patterns

**Adaptations:**
- Use canonical deployed addresses on Mantle (no redeploy needed)
- Integrated as external dependency (not forked into codebase)
- Called via viem in agent orchestration loop
- Test patterns inherited for `giveFeedback` integration testing

**File locations in NEXUS:**
- `contracts/src/interfaces/IERC8004*.sol`
- `agent/src/erc8004/` (wrapper functions)

## ChaosChain/trustless-agents-erc-ri (CC0-1.0 / MIT)

**Source:** https://github.com/ChaosChain/trustless-agents-erc-ri
**License:** CC0-1.0 on contracts, MIT on repo
**What we use:**
- `src/interfaces/IIdentityRegistry.sol` interface shape: `MetadataEntry` struct with `metadataKey`/`metadataValue` fields, `register()` overloads, `setMetadata`, key-scoped `getMetadata`
- `src/interfaces/IReputationRegistry.sol` interface shape: `uint8 valueDecimals` in `giveFeedback`, updated `getSummary(agentId, address[], tag1, tag2)` signature with no feedbackAuth (Jan 2026 spec)
- Foundry test setUp pattern (deploy mocks, prank as agentWallet, assert events)
- EIP-712 signature verification approach for agent wallet authorization

**Adaptations:**
- Interfaces lifted into `contracts/src/interfaces/IERC8004Identity.sol` with pragma updated from 0.8.19 to ^0.8.24
- `IIdentityRegistry` does not extend ERC-721 (NEXUS does not need NFT transferability in the interface)
- `getSummary` wrapper in `ReputationHelper.sol` maps the new 3-return signature back to a 4-value tuple for backward ABI compat
- Test mocks in `contracts/test/NexusDecisionLog.t.sol` implement all three `register` overloads and key-scoped `getMetadata`

**File locations in NEXUS:**
- `contracts/src/interfaces/IERC8004Identity.sol` (aligned interface shapes)
- `contracts/test/NexusDecisionLog.t.sol` (mock patterns)

## noboru59631/elfaquant (MIT)

**Source:** https://github.com/noboru59631/elfaquant
**License:** MIT
**What we use:**
- Mantle DEX gas-safety fix: `max(apiGas × 3, 300_000)` (from ElfaQuant research)
- WMNT token address: `0x78c1b0C915c4FAA5FffA6CAbf0219DA63d7f4cb8`
- USDT0 token address: `0x779Ded0c9e1022225f8E0630b35a9b54bE713736`
- Elfa webhook integration pattern
- ATR-based position sizing logic (SL=ATR×1.5, TP=ATR×3.0)

**Adaptations:**
- Gas constants used directly in `NexusRouter.sol`
- Token addresses hard-coded as Mantle mainnet/testnet pairs
- Elfa webhook deprecated in favor of REST polling (more reliable)
- Position sizing incorporated into risk policy thresholds

**File locations in NEXUS:**
- `contracts/src/NexusRouter.sol` (gas and token constants)
- `agent/src/signal-fusion/elfa-source.ts` (Elfa polling)
- `contracts/src/RiskRouter.sol` (position sizing)

## Silicon DNA Public Feed

**Source:** https://rtt.phoenix-ai.work/api/public-feed
**License:** Public API
**What we use:**
- `arb_revert_ratio` metric for MEV stress detection
- Publicly documented 27-second lead time before MEV events
- Circuit breaker logic: pause execution when ratio > 72.1%

**Attribution:** Credited in code comments and dashboard UI as "Silicon DNA MEV Stress Index"

**File locations in NEXUS:**
- `agent/src/signal-fusion/silicon-dna-circuit-breaker.ts`
- `web/src/components/SignalDashboard.tsx` (attribution label)

## Uniswap V3 ISwapRouter (GPL-2.0)

**Source:** https://github.com/Uniswap/v3-periphery (standard interface, widely reproduced)
**License:** GPL-2.0
**What we use:**
- `ISwapRouter.ExactInputSingleParams` struct shape and `exactInputSingle` function signature
- Fee tier conventions: 500 (0.05%), 3000 (0.3%), 10000 (1%)

**Adaptations:**
- ABI string used in `parseAbi` within `agent/src/dex/index.ts` (no Solidity file copied)
- `NexusRouter.sol` IAgniSwapRouter interface replicates the struct shape under MIT
- Agni is a UniswapV3 fork on Mantle; the Router address `0x319B69888b0d11cEC22caA5034e25FfFBDc88421` accepts the same ABI
- Fee tier 500 selected for WMNT/USDT0 (primary pair); 3000 for all others

**File locations in NEXUS:**
- `agent/src/dex/index.ts` (exactInputSingle call)
- `contracts/src/NexusRouter.sol` (IAgniSwapRouter interface)

---

## Summary

All forks are attributed via this file with source links, licenses, and specific adaptations. All upstream licenses are compatible with MIT (our license).
