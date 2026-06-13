// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IIdentityRegistry, IReputationRegistry} from "./interfaces/IERC8004Identity.sol";

/**
 * @title AgentIdentity
 * @notice Manages NEXUS agent registration and lifecycle on ERC-8004 canonical registries.
 *
 * Responsibilities:
 * - Register new NEXUS agents on the ERC-8004 IdentityRegistry
 * - Assign a hot agentWallet via setAgentWallet (owner signs off-chain EIP-712 permit)
 * - Read agentWallet address from registry for downstream auth checks
 * - Provide a thin helper that DecisionLog + RiskRouter use to look up the wallet
 *
 * Registry addresses (canonical, never re-deployed):
 *   Mantle Mainnet 5000:
 *     Identity:    0x8004A169FB4a3325136EB29fA0ceB6D2e539a432
 *     Reputation:  0x8004BAa17C55a88189AE136b182e5fdA19dE9b63
 *   Mantle Sepolia 5003:
 *     Identity:    0x8004A818BFB912233c491871b3d84c89A494BD9e
 *     Reputation:  0x8004B663056A597Dffe9eCcC1965A193B7388713
 *
 * Attribution: interfaces from erc-8004/erc-8004-contracts (MIT)
 */
contract AgentIdentity {
    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    IIdentityRegistry public immutable identityRegistry;
    IReputationRegistry public immutable reputationRegistry;

    /// @notice Maps agentId -> owner address (the deploying EOA, not the hot wallet)
    mapping(uint256 agentId => address owner) public agentOwners;

    /// @notice Set of agentIds registered through this contract
    mapping(uint256 agentId => bool) public registered;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event AgentRegistered(
        uint256 indexed agentId,
        address indexed owner,
        string agentURI
    );

    event AgentWalletAssigned(
        uint256 indexed agentId,
        address indexed agentWallet
    );

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error NotOwner(uint256 agentId, address caller);
    error AgentAlreadyRegistered(uint256 agentId);
    error AgentNotRegistered(uint256 agentId);
    error ZeroAddress();

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    constructor(address _identityRegistry, address _reputationRegistry) {
        if (_identityRegistry == address(0) || _reputationRegistry == address(0)) {
            revert ZeroAddress();
        }
        identityRegistry = IIdentityRegistry(_identityRegistry);
        reputationRegistry = IReputationRegistry(_reputationRegistry);
    }

    // -------------------------------------------------------------------------
    // Registration
    // -------------------------------------------------------------------------

    /**
     * @notice Register a new NEXUS agent on the ERC-8004 IdentityRegistry.
     *
     * @param agentURI   IPFS or HTTPS URI pointing to ERC-8004 agent JSON
     * @param metadata   Key-value metadata entries (e.g. strategy, backtestHash)
     * @return agentId   The uint256 identity ID minted by the registry
     *
     * The caller becomes the owner of this agentId and may later call
     * `assignAgentWallet` to delegate a hot signing key.
     */
    function registerAgent(
        string calldata agentURI,
        IIdentityRegistry.MetadataEntry[] calldata metadata
    ) external returns (uint256 agentId) {
        agentId = identityRegistry.register(agentURI, metadata);
        agentOwners[agentId] = msg.sender;
        registered[agentId] = true;
        emit AgentRegistered(agentId, msg.sender, agentURI);
    }

    /**
     * @notice Assign a hot agentWallet to a registered agent.
     *
     * Only the agent owner (as recorded in this contract) may call this.
     * The owner must have signed an EIP-712 permit off-chain that the
     * IdentityRegistry validates internally.
     *
     * @param agentId          The agent to update
     * @param agentWallet      Hot signing key address (holds no funds)
     * @param deadline         Signature expiry timestamp
     * @param ownerSignature   EIP-712 signature from the owner over (agentId, agentWallet, deadline)
     */
    function assignAgentWallet(
        uint256 agentId,
        address agentWallet,
        uint256 deadline,
        bytes calldata ownerSignature
    ) external {
        if (!registered[agentId]) revert AgentNotRegistered(agentId);
        if (agentOwners[agentId] != msg.sender) revert NotOwner(agentId, msg.sender);
        if (agentWallet == address(0)) revert ZeroAddress();

        identityRegistry.setAgentWallet(agentId, agentWallet, deadline, ownerSignature);
        emit AgentWalletAssigned(agentId, agentWallet);
    }

    // -------------------------------------------------------------------------
    // Wallet lookup (used by DecisionLog + RiskRouter)
    // -------------------------------------------------------------------------

    /**
     * @notice Resolve the hot agentWallet for an agentId.
     * Delegates to the canonical IdentityRegistry so this is always authoritative.
     */
    function getAgentWallet(uint256 agentId) external view returns (address) {
        return identityRegistry.getAgentWallet(agentId);
    }

    /**
     * @notice Return the owner of a registered agentId.
     */
    function getOwner(uint256 agentId) external view returns (address) {
        if (!registered[agentId]) revert AgentNotRegistered(agentId);
        return agentOwners[agentId];
    }

    /**
     * @notice Return the ERC-8004 agent URI stored under the "agentURI" metadata key.
     */
    function getMetadataURI(uint256 agentId) external view returns (string memory) {
        return string(identityRegistry.getMetadata(agentId, "agentURI"));
    }
}
