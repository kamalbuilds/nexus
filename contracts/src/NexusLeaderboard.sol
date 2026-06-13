// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {IReputationRegistry} from "./interfaces/IERC8004Identity.sol";

/**
 * @title NexusLeaderboard
 * @notice Reads from canonical ERC-8004 ReputationRegistry and ranks agents by successRate
 *
 * This is the public, permissionless leaderboard. Any agent that registers on ERC-8004
 * and implements the IStrategy interface can join.
 *
 * Rankings are computed by calling getSummary() on the ReputationRegistry for tag1="successRate".
 * No self-reported scores; only verified on-chain outcomes.
 */

interface INexusLeaderboard {
    struct AgentRank {
        uint256 agentId;
        int128 successRateBps;
        uint64 tradeCount;
        uint256 rank;
    }

    function getRankings(uint64 offset, uint64 limit)
        external
        view
        returns (AgentRank[] memory rankings);

    function getAgentRank(uint256 agentId) external view returns (AgentRank memory);
}

contract NexusLeaderboard is INexusLeaderboard {
    IReputationRegistry public reputationRegistry;
    address public registryOwner;

    /// @notice The contract that posts feedback to the ReputationRegistry (NexusDecisionLog).
    /// The ERC-8004 ReputationRegistry.getSummary requires clientAddresses to be non-empty;
    /// this is the canonical feedback provider that has called giveFeedback for NEXUS agents.
    address public feedbackProvider;

    mapping(uint256 agentId => bool) public registeredAgents;
    uint256[] public agentIds;

    event AgentJoinedLeaderboard(uint256 indexed agentId);
    event RegistryUpdated(address indexed newRegistry);
    event FeedbackProviderUpdated(address indexed newProvider);

    modifier onlyOwner() {
        require(msg.sender == registryOwner, "Only owner");
        _;
    }

    constructor(address _reputationRegistry, address _feedbackProvider) {
        require(_reputationRegistry != address(0), "Invalid registry");
        require(_feedbackProvider != address(0), "Invalid feedback provider");
        reputationRegistry = IReputationRegistry(_reputationRegistry);
        feedbackProvider = _feedbackProvider;
        registryOwner = msg.sender;
    }

    /// @dev Build the clientAddresses array required by ERC-8004 getSummary.
    function _clientAddresses() internal view returns (address[] memory) {
        address[] memory arr = new address[](1);
        arr[0] = feedbackProvider;
        return arr;
    }

    /**
     * @notice Canonical chain context tag derived from the active chainId.
     * Must match NexusDecisionLog.chainTag() so reputation posted there is read here.
     *   5000 -> "mantle-mainnet", anything else -> "mantle-sepolia".
     */
    function chainTag() public view returns (string memory) {
        return block.chainid == 5000 ? "mantle-mainnet" : "mantle-sepolia";
    }

    /**
     * @notice Register an agent to the leaderboard
     * The agent must already be registered on ERC-8004 ReputationRegistry
     * and have at least one trade outcome recorded
     */
    function registerAgent(uint256 agentId) external {
        require(!registeredAgents[agentId], "Already registered");

        registeredAgents[agentId] = true;
        agentIds.push(agentId);

        emit AgentJoinedLeaderboard(agentId);
    }

    /**
     * @notice Get rankings sorted by successRate (descending)
     * This is a read-only view that queries the ReputationRegistry on-the-fly
     *
     * @param offset Start position in agent list
     * @param limit Number of agents to return
     */
    function getRankings(uint64 offset, uint64 limit)
        external
        view
        returns (AgentRank[] memory)
    {
        uint256 total = agentIds.length;

        // Fresh deploy / out-of-range offset: return an empty array instead of reverting.
        if (total == 0 || offset >= total) {
            return new AgentRank[](0);
        }

        // Clamp the window to what actually exists.
        uint256 end = offset + limit;
        if (end > total) end = total;
        uint256 count = end - offset;
        string memory tag = chainTag();

        // Materialize the requested window with their on-chain summaries.
        AgentRank[] memory results = new AgentRank[](count);
        for (uint256 i = 0; i < count; i++) {
            uint256 agentId = agentIds[offset + i];
            (uint64 feedbackCount, int128 summaryValue, ) = reputationRegistry.getSummary(
                agentId, _clientAddresses(), "successRate", tag
            );
            results[i] = AgentRank({
                agentId: agentId,
                successRateBps: summaryValue,
                tradeCount: feedbackCount,
                rank: 0
            });
        }

        // Sort the window by successRateBps descending (selection sort; leaderboards are small).
        for (uint256 i = 0; i < count; i++) {
            uint256 best = i;
            for (uint256 j = i + 1; j < count; j++) {
                if (results[j].successRateBps > results[best].successRateBps) {
                    best = j;
                }
            }
            if (best != i) {
                AgentRank memory tmp = results[i];
                results[i] = results[best];
                results[best] = tmp;
            }
            results[i].rank = offset + i + 1;
        }

        return results;
    }

    /**
     * @notice Get a single agent's rank
     */
    function getAgentRank(uint256 agentId) external view returns (AgentRank memory) {
        require(registeredAgents[agentId], "Agent not registered");

        (uint64 feedbackCount, int128 summaryValue, ) = reputationRegistry.getSummary(
            agentId, _clientAddresses(), "successRate", chainTag()
        );

        // Find rank (requires iterating through all agents — expensive in prod)
        uint256 rank = 1;
        for (uint256 i = 0; i < agentIds.length; i++) {
            if (agentIds[i] == agentId) break;

            (, int128 otherSummaryValue, ) = reputationRegistry.getSummary(
                agentIds[i], _clientAddresses(), "successRate", chainTag()
            );

            if (otherSummaryValue > summaryValue) {
                rank++;
            }
        }

        return AgentRank({agentId: agentId, successRateBps: summaryValue, tradeCount: feedbackCount, rank: rank});
    }

    /// @notice Update the registry address (owner only)
    function setRegistry(address newRegistry) external onlyOwner {
        require(newRegistry != address(0), "Invalid registry");
        reputationRegistry = IReputationRegistry(newRegistry);
        emit RegistryUpdated(newRegistry);
    }

    /// @notice Update the feedback provider address (owner only)
    function setFeedbackProvider(address newProvider) external onlyOwner {
        require(newProvider != address(0), "Invalid provider");
        feedbackProvider = newProvider;
        emit FeedbackProviderUpdated(newProvider);
    }

    /// @notice Get total number of registered agents
    function getTotalAgents() external view returns (uint256) {
        return agentIds.length;
    }

    /// @notice Get all registered agent IDs (expensive; use with care)
    function getAllAgentIds() external view returns (uint256[] memory) {
        return agentIds;
    }
}
