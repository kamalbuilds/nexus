# Known Mantle RPC Issues & Mitigations

This document tracks chain-specific quirks discovered during NEXUS development.

## Fluxion V3 Gas Underestimation

**Issue:** Fluxion QuoterV2 systematically underestimates gas due to missing ~40k for `transferFrom` callback.

**Impact:** Swap transactions fail with "out of gas" if quoted gas is used directly.

**Mitigation (ElfaQuant discovery):** Always use:
```typescript
const gasLimit = Math.max(Number(quotedGas) * 3, 300_000);
```

**Evidence:** Confirmed in production on Mantle mainnet (tx `0x615e0fb0798ced3...`). ElfaQuant uses this fix live.

**Status:** Active. Apply to all Fluxion swaps.

---

## Nansen API Rate Limits

**Issue:** Nansen API enforces 20 requests/second rate limit.

**Impact:** Signal fusion loop fails if polling too frequently.

**Mitigation:** Cache Nansen netflow response for 5 minutes. One call per signal cycle is well within limits.

**Status:** Operational. Monitor in production.

---

## Silicon DNA Feed Downtime

**Issue:** Silicon DNA public feed occasionally unreachable (network issues, maintenance).

**Impact:** MEV circuit breaker cannot fetch `arb_revert_ratio`.

**Mitigation:** Circuit breaker defaults to `mevStress = false` (permit trading) if feed fails. Log fetch failures in decision log.

**Status:** Rare. Acceptable fallback behavior.

---

## ERC-8004 Registry Contract Addresses

**Status:** Canonical registries confirmed deployed on Mantle Mainnet (chainId 5000):
- IdentityRegistry: `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`
- ReputationRegistry: `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`

On Mantle Sepolia (chainId 5003), same bytecode self-deployable or can use:
- IdentityRegistry: `0x8004A818BFB912233c491871b3d84c89A494BD9e`
- ReputationRegistry: `0x8004B663056A597Dffe9eCcC1965A193B7388713`

No mock implementations used. All references point to canonical contracts.

---

## Debate Engine Timeouts

**Issue:** LangGraph debate cycle may hang under high load.

**Mitigation:** Hard timeout of 45 seconds per debate cycle. If timeout occurs:
- Log timeout as decision with `action: "TIMEOUT"`
- Skip trade for this cycle
- Retry on next signal update

**Status:** Production-ready safeguard in place.

---

## Test Coverage & Validation

All chain-specific constants are tested in `contracts/test/` via fork testing:
```bash
forge test --fork-url https://rpc.sepolia.mantle.xyz
```

Before mainnet deployment, run full suite against mainnet fork:
```bash
forge test --fork-url https://rpc.mantle.xyz
```

---

## Adding New Issues

When a new chain-specific quirk is discovered:
1. Add entry to this file with: **Issue**, **Impact**, **Mitigation**, **Status**
2. Reference the commit/tx that discovered it
3. Link mitigation code location
4. Update both scaffold and production agent code
