# NEXUS Development Guide

This guide covers the scaffold structure, local development, testing, and deployment workflow.

## Project Structure

```
track-1-nexus/
├── contracts/              # Foundry smart contracts (Solidity 0.8.25)
│   ├── src/
│   │   ├── NexusDecisionLog.sol      # Commit-reveal decision log
│   │   ├── NexusRouter.sol           # DEX abstraction (Fluxion + Agni)
│   │   ├── RiskRouter.sol            # Per-agent policy enforcement
│   │   ├── NexusWeightOracle.sol     # On-chain signal weights
│   │   ├── NexusLeaderboard.sol      # Public rankings via ERC-8004
│   │   └── interfaces/               # ERC-8004 interfaces
│   ├── test/                         # Foundry tests
│   ├── script/                       # Deployment scripts
│   └── foundry.toml
│
├── agent/                  # TypeScript orchestration & LLM engines
│   ├── src/
│   │   ├── config.ts                 # Environment configuration
│   │   ├── types/index.ts            # Type definitions
│   │   ├── signal-fusion/            # Oracle signal integration
│   │   ├── debate-engine/            # Multi-agent LLM reasoning
│   │   ├── erc8004/                  # ERC-8004 wrappers
│   │   └── index.ts                  # Entry point
│   ├── package.json
│   └── tsconfig.json
│
├── web/                    # Next.js 15 frontend
│   ├── src/
│   │   ├── app/                      # App Router pages
│   │   ├── components/               # React components
│   │   └── styles/globals.css
│   ├── package.json
│   └── next.config.ts
│
├── .env.example            # Environment variable template (NO SECRETS)
├── .gitignore              # Git exclusions
├── README.md               # Project overview
├── ATTRIBUTION.md          # Fork attribution
├── KNOWN-RPC-ISSUES.md     # Chain-specific quirks
└── prd/track-1-ai-trading.md # Full PRD (in parent dir)
```

## Local Development Setup

### Prerequisites

- Node.js 22+
- Python 3.12+ (for debate engine if using local LangGraph)
- Foundry: `curl -L https://foundry.paradigm.xyz | bash`
- Git

### 1. Clone and Install

```bash
cd /Users/kamal/Desktop/mantle/track-1-nexus

# Install all workspaces
npm install -ws

# Or per-workspace
cd contracts && npm install
cd ../agent && npm install
cd ../web && npm install
```

### 2. Configure Environment

```bash
# Copy template
cp .env.example .env

# Edit .env with your values (NEVER commit .env!)
# Required:
# - OPENROUTER_API_KEY
# - MANTLE_RPC_URL (default: Sepolia)
# - AGENT_WALLET_PRIVATE_KEY
# - OWNER_WALLET_PRIVATE_KEY
```

**SECURITY:** All private keys stay in `.env` (gitignored). Never log or expose them.

### 3. Build Contracts

```bash
cd contracts

# Compile
forge build

# Run tests (Sepolia fork)
forge test --fork-url https://rpc.sepolia.mantle.xyz

# Run tests with verbose output
forge test -vvv --fork-url https://rpc.sepolia.mantle.xyz
```

### 4. Deploy to Sepolia Testnet

```bash
cd contracts

forge script script/DeployNEXUS.s.sol \
  --rpc-url https://rpc.sepolia.mantle.xyz \
  --broadcast
```

This deploys:
- `NexusDecisionLog`
- `NexusRouter`
- `RiskRouter`
- `NexusWeightOracle`
- `NexusLeaderboard`

Outputs contract addresses to console. Save these for agent configuration.

### 5. Run Agent Locally

```bash
cd agent

# Install dependencies
npm install

# Build TypeScript
npm run build

# Run signal fusion + debate cycle
npm run dev
```

Logs will show:
- Fused signals from Allora, Nansen, Elfa
- Debate transcript (Bull vs Bear vs Referee)
- Conviction score
- Transcript hash for on-chain commitment

### 6. Start Frontend Dev Server

```bash
cd web

# Install dependencies
npm install

# Build types
npm run type-check

# Start dev server
npm run dev
```

Open http://localhost:3000 to see the dashboard.

## Testing Strategy

### Contract Tests

All contract tests use Foundry fork testing against Mantle Sepolia.

```bash
cd contracts

# Run all tests
forge test --fork-url https://rpc.sepolia.mantle.xyz

# Run specific test
forge test --match testCommitDecision --fork-url https://rpc.sepolia.mantle.xyz

# With verbose output (shows console.log)
forge test -vvv --fork-url https://rpc.sepolia.mantle.xyz
```

### Agent Tests

```bash
cd agent

npm test

# Watch mode
npm test -- --watch
```

### Frontend Tests

```bash
cd web

npm test

# Watch mode
npm test -- --watch
```

## Production Deployment (Mainnet)

### Pre-Deployment Checklist

1. Run all tests passing on Mantle Sepolia fork
2. Verify contract security (no TODO/FIXME/stub comments)
3. Test signal fusion with live APIs for 24+ hours
4. Verify RiskRouter policies are conservative
5. Generate backtest report and commit hash
6. Prepare agent registration metadata

### Step 1: Deploy Contracts to Mainnet

```bash
cd contracts

forge script script/DeployNEXUS.s.sol \
  --rpc-url https://rpc.mantle.xyz \
  --broadcast
```

Save contract addresses to a `MAINNET_DEPLOYMENT.json` file.

### Step 2: Register Agent on ERC-8004

```bash
# Use agent CLI (built in Phase 3)
# agent register --chain mainnet --metadata <ipfs-uri>
```

Agent metadata example:
```json
{
  "type": "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
  "name": "NEXUS Trading Agent v1",
  "description": "Multi-oracle conviction trading with commit-reveal provenance",
  "services": [
    {
      "name": "A2A",
      "endpoint": "https://nexus.example/api/decision",
      "version": "1.0"
    }
  ],
  "supportedTrust": ["reputation", "crypto-economic"],
  "backtestHash": "0x..."
}
```

### Step 3: Initialize Agent on Mainnet

```bash
cd agent

# Update .env to use mainnet
MANTLE_RPC_URL=https://rpc.mantle.xyz
MANTLE_CHAIN_ID=5000

npm run build
npm run start
```

Monitor logs for:
- Successful signal fusion cycles
- Conviction scores >= minConvictionThreshold
- Trade proposals via commit()
- Swaps executing on DEX
- Outcomes recorded via reveal() + giveFeedback()

## Code Quality Standards

### No Mocks, No Stubs

Every function must execute real logic. Banned patterns:
- `// TODO: implement`
- `return { ok: true }` placeholder responses
- Hardcoded dummy data
- `setTimeout` to simulate async work
- Functions named `*-stub`, `*-mock`, `*-demo`

Check before commit:
```bash
rg -n "TODO|FIXME|stub|mock|placeholder|NOT_IMPLEMENTED" --type rust --type ts --type tsx
```

Zero hits = ready to deploy.

### TypeScript Strictness

All code is `strict: true`. No `any` types without explicit justification.

```bash
cd agent && npm run build  # Catches all type errors
cd web && npm run type-check
```

### Contract Best Practices

- No reentrancy bugs (use checks-effects-interactions pattern)
- Access controls on all state-modifying functions
- Events logged for all important state changes
- Tested via Foundry fork tests before mainnet

## Git Workflow

### Commit Early, Commit Often

```bash
# After changes to contracts
git add contracts/src/*.sol
git commit -m "feat(contracts): implement NexusRouter for DEX abstraction"

# After agent work
git add agent/src/
git commit -m "feat(agent): add signal fusion engine with Allora+Nansen+Elfa"

# After web work
git add web/src/
git commit -m "feat(web): add dashboard with signal status cards"
```

### Never Commit Secrets

`.env` is in `.gitignore`. If you accidentally add it:
```bash
git rm --cached .env
git commit -m "Remove .env (should not be committed)"
```

## Debugging Tips

### Agent Signal Fusion Issues

```bash
cd agent
# Add debug logging to src/signal-fusion/index.ts
LOG_LEVEL=debug npm run dev
```

### Contract Deployment Problems

```bash
cd contracts
# Increase verbosity
forge script script/DeployNEXUS.s.sol \
  --rpc-url https://rpc.sepolia.mantle.xyz \
  --broadcast \
  -vvv
```

### Frontend Not Loading Data

Check browser console (F12) for:
- CORS errors (frontend-to-RPC calls)
- Wagmi connection issues
- TypeScript type mismatches

## Performance Optimization

### Signal Fusion Caching

Cache API responses to reduce rate-limit risk:
- Allora: cache 5 minutes
- Nansen: cache 5 minutes
- Elfa: cache 2 minutes

See `agent/src/signal-fusion/index.ts` for cache logic.

### Contract Gas Optimization

Always run gas snapshots before mainnet:
```bash
cd contracts
forge snapshot --fork-url https://rpc.sepolia.mantle.xyz
```

Acceptable thresholds documented in gas snapshot file.

## Support & Resources

- **Mantle Docs:** https://docs.mantle.xyz
- **ERC-8004 Spec:** https://eips.ethereum.org/EIPS/eip-8004
- **viem Docs:** https://viem.sh
- **Foundry Book:** https://book.getfoundry.sh
- **Next.js Docs:** https://nextjs.org/docs

## Next Steps After Scaffold

1. **Phase 1 (Foundation):**
   - Test contract deployment on Sepolia
   - Confirm commit-reveal cycle works end-to-end

2. **Phase 2 (Signal Fusion):**
   - Integrate real Allora, Nansen, Elfa APIs
   - Run debate engine end-to-end with OpenRouter

3. **Phase 3 (Mainnet Live Trading):**
   - Deploy contracts to mainnet
   - Register agent on ERC-8004
   - Run 24-hour live trading with conservative policies

4. **Phase 4 (Frontend):**
   - Build dashboard, debate stream, leaderboard
   - Integration test with live contracts and agent

5. **Phase 5 (Hardening):**
   - Security review
   - Gas optimization
   - Demo script rehearsal
   - Final submission

See `prd/track-1-ai-trading.md` Section 9 for full milestone details.
