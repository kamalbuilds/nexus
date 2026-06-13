// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

/**
 * @title NexusWeightOracle
 * @notice On-chain storage of signal oracle weights (Allora, Nansen, Elfa)
 *
 * After each trade outcome, the agent updates signal weights based on which signals
 * correctly predicted the direction. Weights influence future signal fusion decisions.
 *
 * This creates an on-chain record of which signal source historically contributed
 * most to profitable trades.
 */

import {IIdentityRegistry} from "./interfaces/IERC8004Identity.sol";

contract NexusWeightOracle {
    /// @notice Canonical ERC-8004 identity registry used to resolve each agent's hot wallet.
    IIdentityRegistry public immutable identityRegistry;

    error ZeroAddress();
    error AlreadyInitialized(uint256 agentId);
    error NotInitialized(uint256 agentId);
    error OnlyAgentWallet(uint256 agentId, address caller);

    constructor(address _identityRegistry) {
        if (_identityRegistry == address(0)) revert ZeroAddress();
        identityRegistry = IIdentityRegistry(_identityRegistry);
    }

    /// @notice Only the agent's registered hot wallet may mutate that agent's weights.
    modifier onlyAgentWallet(uint256 agentId) {
        address wallet = identityRegistry.getAgentWallet(agentId);
        if (msg.sender != wallet) revert OnlyAgentWallet(agentId, msg.sender);
        _;
    }

    struct SignalWeights {
        uint32 alloraWeight;
        uint32 nansenWeight;
        uint32 elfaWeight;
        uint256 lastUpdateTime;
        uint64 totalTrades;
        uint64 successfulTrades;
    }

    mapping(uint256 agentId => SignalWeights) public weights;

    // Track per-signal accuracy over time
    mapping(uint256 agentId => mapping(bytes32 tradeId => SignalAccuracy)) public tradeAccuracy;

    struct SignalAccuracy {
        bool alloraCorrect;
        bool nansenCorrect;
        bool elfaCorrect;
        int128 realizedPnlBps;
    }

    event WeightsUpdated(
        uint256 indexed agentId,
        uint32 alloraWeight,
        uint32 nansenWeight,
        uint32 elfaWeight,
        uint64 totalTrades,
        uint64 successfulTrades
    );

    event TradeAccuracyRecorded(
        uint256 indexed agentId,
        bytes32 indexed tradeId,
        bool alloraCorrect,
        bool nansenCorrect,
        bool elfaCorrect,
        int128 realizedPnlBps
    );

    /**
     * @notice Initialize weights for an agent (equal distribution by default)
     */
    function initializeWeights(uint256 agentId) external onlyAgentWallet(agentId) {
        if (weights[agentId].lastUpdateTime != 0) revert AlreadyInitialized(agentId);

        weights[agentId] = SignalWeights({
            alloraWeight: 3333, // 1/3 each (out of 10000)
            nansenWeight: 3333,
            elfaWeight: 3334,
            lastUpdateTime: block.timestamp,
            totalTrades: 0,
            successfulTrades: 0
        });

        emit WeightsUpdated(agentId, 3333, 3333, 3334, 0, 0);
    }

    /**
     * @notice Record the outcome of a trade and update weights
     * Called by the agent after trade execution and outcome is known
     *
     * @param agentId Agent's ERC-8004 identity
     * @param tradeId Unique trade identifier
     * @param alloraCorrect Did Allora signal match the winning direction?
     * @param nansenCorrect Did Nansen signal match the winning direction?
     * @param elfaCorrect Did Elfa signal match the winning direction?
     * @param realizedPnlBps Realized PnL in basis points
     */
    function recordTradeOutcome(
        uint256 agentId,
        bytes32 tradeId,
        bool alloraCorrect,
        bool nansenCorrect,
        bool elfaCorrect,
        int128 realizedPnlBps
    ) external onlyAgentWallet(agentId) {
        SignalWeights storage w = weights[agentId];
        if (w.lastUpdateTime == 0) revert NotInitialized(agentId);

        // Record accuracy for this trade
        tradeAccuracy[agentId][tradeId] = SignalAccuracy({
            alloraCorrect: alloraCorrect,
            nansenCorrect: nansenCorrect,
            elfaCorrect: elfaCorrect,
            realizedPnlBps: realizedPnlBps
        });

        // Update aggregate counters
        w.totalTrades++;
        if (realizedPnlBps > 0) {
            w.successfulTrades++;
        }

        // Recompute weights based on recent accuracy
        // Simple algorithm: increase weight for signals that were correct, decrease for incorrect
        // In a production system, this would use a more sophisticated EMA or Bayesian update
        _updateWeights(agentId, alloraCorrect, nansenCorrect, elfaCorrect);

        emit TradeAccuracyRecorded(agentId, tradeId, alloraCorrect, nansenCorrect, elfaCorrect, realizedPnlBps);
    }

    /**
     * @notice Internal: Update signal weights based on recent accuracy
     * Simple proportional adjustment (can be replaced with more sophisticated algorithm)
     */
    function _updateWeights(
        uint256 agentId,
        bool alloraCorrect,
        bool nansenCorrect,
        bool elfaCorrect
    ) internal {
        SignalWeights storage w = weights[agentId];

        // Count correct signals
        uint8 correctCount = (alloraCorrect ? 1 : 0) + (nansenCorrect ? 1 : 0)
            + (elfaCorrect ? 1 : 0);

        if (correctCount == 0) {
            // No signals were correct, reduce all weights slightly
            // and redistribute to maintain sum
            w.alloraWeight = (w.alloraWeight * 95) / 100;
            w.nansenWeight = (w.nansenWeight * 95) / 100;
            w.elfaWeight = (w.elfaWeight * 95) / 100;
        } else {
            // Boost weights for signals that were correct
            if (alloraCorrect) w.alloraWeight = (w.alloraWeight * 105) / 100;
            if (nansenCorrect) w.nansenWeight = (w.nansenWeight * 105) / 100;
            if (elfaCorrect) w.elfaWeight = (w.elfaWeight * 105) / 100;
        }

        // Normalize to sum to 10000
        uint32 total = w.alloraWeight + w.nansenWeight + w.elfaWeight;
        if (total != 0) {
            w.alloraWeight = (w.alloraWeight * 10000) / total;
            w.nansenWeight = (w.nansenWeight * 10000) / total;
            w.elfaWeight = 10000 - w.alloraWeight - w.nansenWeight;
        }

        w.lastUpdateTime = block.timestamp;

        emit WeightsUpdated(
            agentId, w.alloraWeight, w.nansenWeight, w.elfaWeight, w.totalTrades, w.successfulTrades
        );
    }

    /// @notice Get current weights for an agent
    function getWeights(uint256 agentId) external view returns (SignalWeights memory) {
        return weights[agentId];
    }

    /// @notice Get accuracy record for a specific trade
    function getTradeAccuracy(uint256 agentId, bytes32 tradeId)
        external
        view
        returns (SignalAccuracy memory)
    {
        return tradeAccuracy[agentId][tradeId];
    }

    /// @notice Compute success rate (wins / total trades) as basis points
    function getSuccessRate(uint256 agentId) external view returns (uint32) {
        SignalWeights storage w = weights[agentId];
        if (w.totalTrades == 0) return 0;
        return uint32((w.successfulTrades * 10000) / w.totalTrades);
    }
}
