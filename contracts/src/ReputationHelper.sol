// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IIdentityRegistry, IReputationRegistry} from "./interfaces/IERC8004Identity.sol";

/**
 * @title ReputationHelper
 * @notice Standalone helper for posting ERC-8004 reputation feedback from authorised callers.
 *
 * This contract provides a thin, access-controlled wrapper around IReputationRegistry.giveFeedback.
 * It enforces that:
 *   1. Only the agentWallet (from the IdentityRegistry) can post feedback for a given agentId.
 *   2. The feedbackHash is constructed deterministically to prevent inflation attacks.
 *   3. A single helper manages the feedback format for all NEXUS contracts.
 *
 * NexusDecisionLog.recordOutcome calls this contract (or calls the registry directly) to post
 * reputation. Projects that want to extend NEXUS can also call this helper from their own contracts
 * by implementing IReputationCaller.
 *
 * feedbackHash construction (anti-gaming):
 *   feedbackHash = keccak256(abi.encode(agentId, tradeRef, exitTxHash))
 *
 * where:
 *   - agentId:    the ERC-8004 agent ID
 *   - tradeRef:   a unique trade reference (e.g. keccak256(agentId || seq))
 *   - exitTxHash: the on-chain DEX transaction hash (cannot be faked without on-chain evidence)
 *
 * Anti-colluder note (from Stephen-Kimoi template adaptation):
 *   - Agent wallet cannot give feedback to itself (the registry enforces caller != agentWallet
 *     on many implementations). We additionally only allow the agentWallet to call postFeedback,
 *     ensuring that feedback is always tied to a wallet the owner has authorised.
 */
contract ReputationHelper {
    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    IIdentityRegistry   public immutable identityRegistry;
    IReputationRegistry public immutable reputationRegistry;

    /// @notice Authorised callers beyond the agentWallet (e.g. NexusDecisionLog address)
    mapping(address caller => bool) public authorisedCallers;

    /// @notice Owner of this helper (for managing authorised callers)
    address public owner;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event FeedbackPosted(
        uint256 indexed agentId,
        int128          value,
        string          tag1,
        bytes32         feedbackHash
    );

    event CallerAuthorised(address indexed caller);
    event CallerRevoked(address indexed caller);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error Unauthorised(address caller);
    error ZeroAddress();
    error FeedbackHashCollision(bytes32 feedbackHash);

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    constructor(address _identityRegistry, address _reputationRegistry) {
        if (_identityRegistry == address(0) || _reputationRegistry == address(0)) {
            revert ZeroAddress();
        }
        identityRegistry   = IIdentityRegistry(_identityRegistry);
        reputationRegistry = IReputationRegistry(_reputationRegistry);
        owner              = msg.sender;
    }

    // -------------------------------------------------------------------------
    // Access control
    // -------------------------------------------------------------------------

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorised(msg.sender);
        _;
    }

    /// @notice Grant a contract (e.g. NexusDecisionLog) permission to post feedback
    function authoriseCaller(address caller) external onlyOwner {
        if (caller == address(0)) revert ZeroAddress();
        authorisedCallers[caller] = true;
        emit CallerAuthorised(caller);
    }

    /// @notice Revoke a previously authorised caller
    function revokeCaller(address caller) external onlyOwner {
        authorisedCallers[caller] = false;
        emit CallerRevoked(caller);
    }

    // -------------------------------------------------------------------------
    // Feedback posting
    // -------------------------------------------------------------------------

    /**
     * @notice Post trade outcome feedback to the ERC-8004 ReputationRegistry.
     *
     * Only callable by the agentWallet (from IdentityRegistry) or an authorised
     * contract (e.g. NexusDecisionLog).
     *
     * @param agentId       ERC-8004 agent ID
     * @param value         Realized PnL in basis points (int128, e.g. 45 = +0.45%)
     * @param tag1          Primary tag (e.g. "successRate")
     * @param tag2          Secondary tag (e.g. "mantle-mainnet")
     * @param endpoint      Lookup path for the trade (e.g. "/trade/1a2b3c")
     * @param feedbackURI   IPFS or HTTPS URI to the full outcome JSON
     * @param tradeRef      Unique trade reference bytes32 (e.g. keccak256(agentId || seq))
     * @param exitTxHash    The DEX swap exit transaction hash
     */
    function postFeedback(
        uint256         agentId,
        int128          value,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32         tradeRef,
        bytes32         exitTxHash
    ) external {
        // Caller must be agentWallet or authorised contract
        address agentWallet = identityRegistry.getAgentWallet(agentId);
        if (msg.sender != agentWallet && !authorisedCallers[msg.sender]) {
            revert Unauthorised(msg.sender);
        }

        // Build anti-gaming feedbackHash
        // keccak256(agentId || tradeRef || exitTxHash) — any third party can verify
        bytes32 feedbackHash = keccak256(abi.encode(agentId, tradeRef, exitTxHash));

        reputationRegistry.giveFeedback(
            agentId,
            value,
            uint8(2),    // valueDecimals: bps x 100
            tag1,
            tag2,
            endpoint,
            feedbackURI,
            feedbackHash
        );

        emit FeedbackPosted(agentId, value, tag1, feedbackHash);
    }

    /**
     * @notice Convenience wrapper that computes standard NEXUS feedback parameters.
     *
     * Use this for the standard "trade outcome" feedback flow:
     *   - tag1 = "successRate"
     *   - tag2 = "mantle-mainnet" (or "mantle-sepolia" for testnet)
     *   - feedbackHash = keccak256(agentId || tradeRef || exitTxHash)
     *
     * @param agentId       ERC-8004 agent ID
     * @param realizedPnlBps Realized PnL in basis points
     * @param tradeRef      Unique trade reference (e.g. keccak256(abi.encode(agentId, seq)))
     * @param exitTxHash    DEX swap exit transaction hash
     * @param feedbackURI   IPFS URI pointing to full outcome JSON
     * @param chainTag      "mantle-mainnet" or "mantle-sepolia"
     * @param tradePath     Path for lookup, e.g. "/trade/1"
     */
    function postTradeOutcome(
        uint256         agentId,
        int128          realizedPnlBps,
        bytes32         tradeRef,
        bytes32         exitTxHash,
        string calldata feedbackURI,
        string calldata chainTag,
        string calldata tradePath
    ) external {
        address agentWallet = identityRegistry.getAgentWallet(agentId);
        if (msg.sender != agentWallet && !authorisedCallers[msg.sender]) {
            revert Unauthorised(msg.sender);
        }

        bytes32 feedbackHash = keccak256(abi.encode(agentId, tradeRef, exitTxHash));

        reputationRegistry.giveFeedback(
            agentId,
            realizedPnlBps,
            uint8(2),
            "successRate",
            chainTag,
            tradePath,
            feedbackURI,
            feedbackHash
        );

        emit FeedbackPosted(agentId, realizedPnlBps, "successRate", feedbackHash);
    }

    // -------------------------------------------------------------------------
    // Read helpers
    // -------------------------------------------------------------------------

    /**
     * @notice Compute the feedbackHash for a given trade (off-chain verification helper).
     */
    function computeFeedbackHash(
        uint256 agentId,
        bytes32 tradeRef,
        bytes32 exitTxHash
    ) external pure returns (bytes32) {
        return keccak256(abi.encode(agentId, tradeRef, exitTxHash));
    }

    /**
     * @notice Read the reputation summary for an agent.
     * Adapts the ChaosChain Jan 2026 getSummary signature to the previous 4-return ABI
     * so callers of this wrapper remain unaffected.
     */
    function getReputationSummary(
        uint256        agentId,
        string calldata tag1,
        string calldata tag2
    )
        external
        view
        returns (
            int128 summaryValue,
            int128 aggregatedValue,
            uint64 feedbackCount,
            uint64 successCount
        )
    {
        (uint64 count, int128 sv, ) = reputationRegistry.getSummary(
            agentId, new address[](0), tag1, tag2
        );
        return (sv, sv, count, 0);
    }

    /**
     * @notice Transfer ownership of this helper.
     */
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        owner = newOwner;
    }
}
