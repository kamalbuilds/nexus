// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IIdentityRegistry} from "./interfaces/IERC8004Identity.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {NexusDecisionLog} from "./NexusDecisionLog.sol";
import {AgentIdentity} from "./AgentIdentity.sol";

/**
 * @title RiskRouter
 * @notice Per-agent policy enforcement layer with EIP-712 TradeIntent validation.
 *
 * Validates EIP-712-signed TradeIntents against per-agent risk policies before
 * allowing execution to proceed. Policy parameters can only be updated by the
 * agent owner (never the agent wallet itself).
 *
 * Policies enforced:
 *   - maxPositionUSD:       max position size per trade in USD (x 1e6)
 *   - maxDrawdownBps:       max cumulative drawdown before pausing trading
 *   - minConvictionThreshold: min conviction score (0-100) from debate to proceed
 *   - maxDailyTradeCount:   max trades per calendar day
 *   - minSignalWeightBps:   min weight a single signal must have (prevents 100%-one-signal)
 *
 * Attribution: adapted from Stephen-Kimoi/ai-trading-agent-template (MIT)
 */
contract RiskRouter is EIP712 {
    using ECDSA for bytes32;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    struct AgentPolicy {
        uint256 maxPositionUSD;           // USD x 1e6 (e.g. 50_000_000 = $50)
        uint256 maxDrawdownBps;           // e.g. 500 = 5% drawdown cap
        uint8   minConvictionThreshold;   // 0-100 (e.g. 65)
        uint8   maxDailyTradeCount;       // e.g. 3
        uint32  minSignalWeightBps;       // e.g. 1000 = each signal at least 10%
        uint256 lastPolicyUpdateTime;
        bool    active;
        bool    paused;                   // set true when drawdown cap hit
    }

    struct TradeRecord {
        uint256 timestamp;
        uint256 positionUSD;
        int128  pnlBps;
    }

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    IIdentityRegistry public immutable identityRegistry;
    NexusDecisionLog  public immutable decisionLog;
    AgentIdentity     public immutable agentIdentity;

    mapping(uint256 agentId => AgentPolicy)   public policies;
    mapping(uint256 agentId => TradeRecord[]) public tradeHistory;
    mapping(uint256 agentId => address)       public agentOwners;

    /// @notice Running aggregate of realized PnL (bps) per agent — O(1) drawdown reads.
    mapping(uint256 agentId => int128)        public cumulativePnlBps;

    /// @notice Trade count per (agentId, UTC-day bucket) — O(1) daily-limit reads.
    mapping(uint256 agentId => mapping(uint256 dayBucket => uint16)) public tradesPerDay;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event PolicyRegistered(
        uint256 indexed agentId,
        address indexed owner,
        uint256 maxPositionUSD,
        uint256 maxDrawdownBps,
        uint8   minConvictionThreshold,
        uint8   maxDailyTradeCount
    );

    event PolicyUpdated(
        uint256 indexed agentId,
        uint256 maxPositionUSD,
        uint256 maxDrawdownBps,
        uint8   minConvictionThreshold,
        uint8   maxDailyTradeCount
    );

    event TradeApproved(
        uint256 indexed agentId,
        uint256         positionUSD,
        uint8           conviction,
        uint64          seq
    );

    event TradeRejected(
        uint256 indexed agentId,
        uint256         positionUSD,
        uint8           conviction,
        string          reason
    );

    event TradeRecorded(
        uint256 indexed agentId,
        uint256         positionUSD,
        int128          pnlBps
    );

    event AgentPaused(uint256 indexed agentId, string reason);
    event AgentResumed(uint256 indexed agentId);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error OnlyOwner(uint256 agentId, address caller);
    error OnlyCanonicalOwner(uint256 agentId, address caller, address expected);
    error OnlyAgentWallet(uint256 agentId, address caller);
    error AgentAlreadyRegistered(uint256 agentId);
    error AgentNotRegistered(uint256 agentId);
    error AgentPausedError(uint256 agentId);
    error InvalidSignature();
    error ZeroAddress();

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    constructor(address _identityRegistry, address _decisionLog, address _agentIdentity)
        EIP712("NexusRiskRouter", "1")
    {
        if (_identityRegistry == address(0) || _decisionLog == address(0) || _agentIdentity == address(0)) {
            revert ZeroAddress();
        }
        identityRegistry = IIdentityRegistry(_identityRegistry);
        decisionLog      = NexusDecisionLog(_decisionLog);
        agentIdentity    = AgentIdentity(_agentIdentity);
    }

    // -------------------------------------------------------------------------
    // Modifiers
    // -------------------------------------------------------------------------

    modifier onlyOwner(uint256 agentId) {
        if (agentOwners[agentId] != msg.sender) revert OnlyOwner(agentId, msg.sender);
        _;
    }

    modifier onlyAgentWallet(uint256 agentId) {
        address wallet = identityRegistry.getAgentWallet(agentId);
        if (msg.sender != wallet) revert OnlyAgentWallet(agentId, msg.sender);
        _;
    }

    // -------------------------------------------------------------------------
    // Agent registration
    // -------------------------------------------------------------------------

    /**
     * @notice Register a NEXUS agent with an initial risk policy.
     * Called by the agent owner (not the hot agentWallet).
     *
     * @param agentId                The ERC-8004 agent ID (must already exist in IdentityRegistry)
     * @param maxPositionUSD         Maximum trade size in USD x 1e6
     * @param maxDrawdownBps         Cumulative drawdown cap in basis points
     * @param minConvictionThreshold Minimum conviction score (0-100) to allow execution
     * @param maxDailyTradeCount     Max trades allowed per 24h window
     * @param minSignalWeightBps     Minimum weight per signal source (prevents single-oracle dominance)
     */
    function registerAgent(
        uint256 agentId,
        uint256 maxPositionUSD,
        uint256 maxDrawdownBps,
        uint8   minConvictionThreshold,
        uint8   maxDailyTradeCount,
        uint32  minSignalWeightBps
    ) external {
        if (policies[agentId].active) revert AgentAlreadyRegistered(agentId);

        // Fail closed: only the canonical agent owner (as recorded in AgentIdentity at
        // ERC-8004 registration time) may register a risk policy. This prevents an
        // attacker from front-running registration for an agentId they do not own.
        address canonicalOwner = agentIdentity.getOwner(agentId);
        if (msg.sender != canonicalOwner) {
            revert OnlyCanonicalOwner(agentId, msg.sender, canonicalOwner);
        }

        agentOwners[agentId] = msg.sender;
        policies[agentId] = AgentPolicy({
            maxPositionUSD:         maxPositionUSD,
            maxDrawdownBps:         maxDrawdownBps,
            minConvictionThreshold: minConvictionThreshold,
            maxDailyTradeCount:     maxDailyTradeCount,
            minSignalWeightBps:     minSignalWeightBps,
            lastPolicyUpdateTime:   block.timestamp,
            active:                 true,
            paused:                 false
        });

        emit PolicyRegistered(
            agentId,
            msg.sender,
            maxPositionUSD,
            maxDrawdownBps,
            minConvictionThreshold,
            maxDailyTradeCount
        );
    }

    // -------------------------------------------------------------------------
    // Policy management (owner only)
    // -------------------------------------------------------------------------

    /**
     * @notice Update agent policy. Only the owner can change risk parameters.
     * The agentWallet cannot modify its own limits.
     */
    function updatePolicy(
        uint256 agentId,
        uint256 maxPositionUSD,
        uint256 maxDrawdownBps,
        uint8   minConvictionThreshold,
        uint8   maxDailyTradeCount,
        uint32  minSignalWeightBps
    ) external onlyOwner(agentId) {
        AgentPolicy storage policy = policies[agentId];
        if (!policy.active) revert AgentNotRegistered(agentId);

        policy.maxPositionUSD         = maxPositionUSD;
        policy.maxDrawdownBps         = maxDrawdownBps;
        policy.minConvictionThreshold = minConvictionThreshold;
        policy.maxDailyTradeCount     = maxDailyTradeCount;
        policy.minSignalWeightBps     = minSignalWeightBps;
        policy.lastPolicyUpdateTime   = block.timestamp;

        emit PolicyUpdated(agentId, maxPositionUSD, maxDrawdownBps, minConvictionThreshold, maxDailyTradeCount);
    }

    /**
     * @notice Resume a paused agent (owner only).
     * Agent is auto-paused when cumulative drawdown cap is hit.
     */
    function resumeAgent(uint256 agentId) external onlyOwner(agentId) {
        policies[agentId].paused = false;
        emit AgentResumed(agentId);
    }

    // -------------------------------------------------------------------------
    // Trade validation (core guardrail)
    // -------------------------------------------------------------------------

    /**
     * @notice Validate a TradeIntent against the agent's risk policy.
     *
     * Verifies:
     *   1. EIP-712 signature by agentWallet over the NexusDecisionLog.TradeIntent struct
     *   2. Conviction >= minConvictionThreshold
     *   3. Position size <= maxPositionUSD
     *   4. Daily trade count < maxDailyTradeCount
     *   5. Cumulative drawdown within maxDrawdownBps
     *   6. Each signal weight >= minSignalWeightBps
     *   7. Agent is not paused
     *
     * @param agentId      ERC-8004 identity ID
     * @param intent       The TradeIntent struct
     * @param agentSig     EIP-712 signature by the agentWallet over the intent
     * @return approved    True if all checks pass
     * @return reason      Human-readable rejection reason (empty string if approved)
     */
    function validateTrade(
        uint256 agentId,
        NexusDecisionLog.TradeIntent calldata intent,
        bytes calldata agentSig
    ) external returns (bool approved, string memory reason) {
        AgentPolicy storage policy = policies[agentId];
        if (!policy.active) revert AgentNotRegistered(agentId);

        // Check 0: Not paused
        if (policy.paused) {
            emit TradeRejected(agentId, intent.amountUsdScaled, intent.conviction, "Agent paused");
            return (false, "Agent paused");
        }

        // Check 1: EIP-712 signature verification
        bytes32 intentHash = decisionLog.hashTradeIntent(intent);
        address recovered  = intentHash.recover(agentSig);
        address expected   = identityRegistry.getAgentWallet(agentId);
        if (recovered != expected) {
            emit TradeRejected(agentId, intent.amountUsdScaled, intent.conviction, "Invalid signature");
            return (false, "Invalid signature");
        }

        // Check 2: Conviction threshold
        if (intent.conviction < policy.minConvictionThreshold) {
            emit TradeRejected(agentId, intent.amountUsdScaled, intent.conviction, "Conviction below threshold");
            return (false, "Conviction below threshold");
        }

        // Check 3: Position size
        if (intent.amountUsdScaled > policy.maxPositionUSD) {
            emit TradeRejected(agentId, intent.amountUsdScaled, intent.conviction, "Position exceeds max");
            return (false, "Position exceeds max");
        }

        // Check 4: Signal weight minimums (prevents single-oracle dominance)
        if (intent.alloraWeightBps < policy.minSignalWeightBps
            || intent.nansenWeightBps < policy.minSignalWeightBps
            || intent.elfaWeightBps  < policy.minSignalWeightBps)
        {
            emit TradeRejected(agentId, intent.amountUsdScaled, intent.conviction, "Signal weight too concentrated");
            return (false, "Signal weight too concentrated");
        }

        // Check 5: Daily trade count (O(1) via per-day bucket)
        uint256 dayBucket = block.timestamp / 1 days;
        if (tradesPerDay[agentId][dayBucket] >= policy.maxDailyTradeCount) {
            emit TradeRejected(agentId, intent.amountUsdScaled, intent.conviction, "Daily trade limit exceeded");
            return (false, "Daily trade limit exceeded");
        }

        // Check 6: Drawdown (O(1) via running aggregate)
        if (cumulativePnlBps[agentId] < -int128(int256(policy.maxDrawdownBps))) {
            // Auto-pause the agent
            policy.paused = true;
            emit AgentPaused(agentId, "Max drawdown exceeded");
            emit TradeRejected(agentId, intent.amountUsdScaled, intent.conviction, "Max drawdown exceeded");
            return (false, "Max drawdown exceeded");
        }

        emit TradeApproved(agentId, intent.amountUsdScaled, intent.conviction, 0);
        return (true, "");
    }

    /**
     * @notice Lightweight validateTrade that skips EIP-712 verification.
     * Used for pre-flight checks off-chain (read-only simulation).
     *
     * @param agentId    ERC-8004 identity ID
     * @param positionUSD Trade size in USD x 1e6
     * @param conviction Conviction score 0-100
     * @return approved  True if policy would allow this trade
     * @return reason    Human-readable rejection reason
     */
    function validateTradeParams(
        uint256 agentId,
        uint256 positionUSD,
        uint8   conviction
    ) external view returns (bool approved, string memory reason) {
        AgentPolicy storage policy = policies[agentId];
        if (!policy.active) return (false, "Agent not registered");
        if (policy.paused)  return (false, "Agent paused");
        if (conviction < policy.minConvictionThreshold) return (false, "Conviction below threshold");
        if (positionUSD > policy.maxPositionUSD) return (false, "Position exceeds max");

        // Daily count check (O(1))
        uint256 dayBucket = block.timestamp / 1 days;
        if (tradesPerDay[agentId][dayBucket] >= policy.maxDailyTradeCount) {
            return (false, "Daily trade limit exceeded");
        }

        // Drawdown check (O(1))
        if (cumulativePnlBps[agentId] < -int128(int256(policy.maxDrawdownBps))) {
            return (false, "Max drawdown exceeded");
        }

        return (true, "");
    }

    // -------------------------------------------------------------------------
    // Post-trade recording
    // -------------------------------------------------------------------------

    /**
     * @notice Record a completed trade outcome.
     * Called by the agentWallet after DEX execution + PnL settlement.
     * Updates history for future drawdown calculations.
     *
     * @param agentId     ERC-8004 identity ID
     * @param positionUSD Position size in USD x 1e6
     * @param pnlBps      Realized PnL in basis points
     */
    function recordTrade(
        uint256 agentId,
        uint256 positionUSD,
        int128  pnlBps
    ) external onlyAgentWallet(agentId) {
        if (!policies[agentId].active) revert AgentNotRegistered(agentId);

        tradeHistory[agentId].push(TradeRecord({
            timestamp:   block.timestamp,
            positionUSD: positionUSD,
            pnlBps:      pnlBps
        }));

        // Update O(1) running aggregates.
        tradesPerDay[agentId][block.timestamp / 1 days] += 1;
        int128 newCumulative = cumulativePnlBps[agentId] + pnlBps;
        cumulativePnlBps[agentId] = newCumulative;

        // Check if this trade pushes us past drawdown cap — auto-pause if so.
        if (newCumulative < -int128(int256(policies[agentId].maxDrawdownBps))) {
            policies[agentId].paused = true;
            emit AgentPaused(agentId, "Max drawdown exceeded after trade");
        }

        emit TradeRecorded(agentId, positionUSD, pnlBps);
    }

    // -------------------------------------------------------------------------
    // Read helpers
    // -------------------------------------------------------------------------

    /// @notice Get the policy for an agent
    function getPolicy(uint256 agentId) external view returns (AgentPolicy memory) {
        return policies[agentId];
    }

    /// @notice Get full trade history for an agent
    function getTradeHistory(uint256 agentId) external view returns (TradeRecord[] memory) {
        return tradeHistory[agentId];
    }

    /// @notice Get cumulative PnL for an agent in basis points (O(1))
    function getCumulativePnL(uint256 agentId) external view returns (int128) {
        return cumulativePnlBps[agentId];
    }

    /// @notice Get today's trade count for an agent (O(1))
    function getTodayTradeCount(uint256 agentId) external view returns (uint16) {
        return tradesPerDay[agentId][block.timestamp / 1 days];
    }

    /// @notice Check if an agent is currently paused
    function isAgentPaused(uint256 agentId) external view returns (bool) {
        return policies[agentId].paused;
    }
}
