// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice ERC-8004 Identity Registry interface (aligned to ChaosChain Jan 2026 spec)
interface IIdentityRegistry {
    struct MetadataEntry {
        string metadataKey;
        bytes  metadataValue;
    }

    /// @notice Register an agent with URI and metadata entries
    function register(
        string memory agentURI,
        MetadataEntry[] calldata metadata
    ) external returns (uint256 agentId);

    /// @notice Register an agent with URI only (no metadata)
    function register(string memory agentURI) external returns (uint256 agentId);

    /// @notice Register an agent with no arguments
    function register() external returns (uint256 agentId);

    function setAgentWallet(
        uint256 agentId,
        address agentWallet,
        uint256 deadline,
        bytes calldata ownerSignature
    ) external;

    function getAgentWallet(uint256 agentId) external view returns (address);

    /// @notice Set a single metadata key for an agent
    function setMetadata(
        uint256 agentId,
        string calldata metadataKey,
        bytes calldata metadataValue
    ) external;

    /// @notice Get the value for a specific metadata key
    function getMetadata(
        uint256 agentId,
        string calldata metadataKey
    ) external view returns (bytes memory metadataValue);
}

/// @notice ERC-8004 Reputation Registry interface (aligned to ChaosChain Jan 2026 spec)
interface IReputationRegistry {
    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external;

    /// @notice Get aggregated reputation summary for an agent
    function getSummary(
        uint256 agentId,
        address[] calldata clientAddresses,
        string calldata tag1,
        string calldata tag2
    )
        external
        view
        returns (
            uint64  count,
            int128  summaryValue,
            uint8   summaryValueDecimals
        );
}

/// @notice Validation Registry interface for multi-sig policies
interface IValidationRegistry {
    function validate(
        uint256 agentId,
        bytes calldata intent,
        bytes calldata signature
    ) external view returns (bool);
}

// Source: ChaosChain/trustless-agents-erc-ri (CC0-1.0/MIT) Jan 2026 spec — interface shapes aligned
