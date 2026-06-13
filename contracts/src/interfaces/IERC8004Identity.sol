// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice ERC-8004 Identity Registry interface (canonical, not mocked)
interface IIdentityRegistry {
    struct MetadataAttribute {
        string key;
        bytes value;
    }

    function register(
        string memory metadataURI,
        MetadataAttribute[] calldata attributes
    ) external returns (uint256 agentId);

    function setAgentWallet(
        uint256 agentId,
        address agentWallet,
        uint256 deadline,
        bytes calldata ownerSignature
    ) external;

    function getAgentWallet(uint256 agentId) external view returns (address);

    function getMetadata(uint256 agentId) external view returns (string memory);
}

/// @notice ERC-8004 Reputation Registry interface (canonical, not mocked)
interface IReputationRegistry {
    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint64 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external;

    function getSummary(
        uint256 agentId,
        string calldata tag1,
        string calldata tag2,
        uint64 offset,
        uint64 limit
    )
        external
        view
        returns (
            int128 summaryValue,
            int128 aggregatedValue,
            uint64 feedbackCount,
            uint64 successCount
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
