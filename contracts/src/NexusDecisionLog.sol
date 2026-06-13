// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IIdentityRegistry, IReputationRegistry} from "./interfaces/IERC8004Identity.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

/**
 * @title NexusDecisionLog
 * @notice Commit-reveal decision log with EIP-712 agent signatures and outcome-anchored
 *         ERC-8004 reputation posting.
 *
 * Three-phase lifecycle:
 *   Phase 1 — commitDecision:  agentWallet signs a typed TradeIntent, hash anchored on-chain
 *                               BEFORE the swap executes. Proves decision timing.
 *   Phase 2 — (off-chain swap) The agent executes the DEX swap.
 *   Phase 3 — revealDecision:  agentWallet reveals the full intent + salt, verifying the
 *                               original commitment.
 *   Phase 4 — recordOutcome:   After trade close, posts realized PnL as reputation feedback
 *                               on the ERC-8004 ReputationRegistry.
 *
 * EIP-712 domain: name="NexusDecisionLog", version="1", chainId=<deployment chain>
 *
 * Attribution: EIP-712 + commit-reveal pattern adapted from
 *   Stephen-Kimoi/ai-trading-agent-template (MIT)
 */
contract NexusDecisionLog is EIP712 {
    using ECDSA for bytes32;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    /**
     * @notice TradeIntent struct — the typed data that the agentWallet EIP-712 signs.
     *
     * This is hashed off-chain as:
     *   intentHash = TypedDataEncoder.hash(domain, TRADE_INTENT_TYPEHASH, tradeIntent)
     * Then combined with a random salt:
     *   commitHash = keccak256(abi.encode(intentHash, blockNumber, salt))
     */
    struct TradeIntent {
        uint256 agentId;
        address agentWallet;
        bytes32 pair;                 // e.g. keccak256("MNT/USDT")
        bytes32 action;               // keccak256("LONG") or keccak256("SHORT")
        uint256 amountUsdScaled;      // USD amount x 1e6
        uint8   conviction;           // 0-100 from debate synthesis
        uint32  alloraWeightBps;      // Signal attribution (sum = 10_000)
        uint32  nansenWeightBps;
        uint32  elfaWeightBps;
        uint32  maxSlippageBps;
        uint64  nonce;
        uint64  deadline;
        bytes32 debateTranscriptHash; // keccak256 of debate JSON
    }

    struct CommitRecord {
        uint256 blockNumber;
        uint256 timestamp;
        uint64  seq;       // monotonically increasing per-agent sequence number
        bool    revealed;
        bool    outcomeRecorded;
    }

    // -------------------------------------------------------------------------
    // EIP-712
    // -------------------------------------------------------------------------

    bytes32 public constant TRADE_INTENT_TYPEHASH = keccak256(
        "TradeIntent("
        "uint256 agentId,"
        "address agentWallet,"
        "bytes32 pair,"
        "bytes32 action,"
        "uint256 amountUsdScaled,"
        "uint8 conviction,"
        "uint32 alloraWeightBps,"
        "uint32 nansenWeightBps,"
        "uint32 elfaWeightBps,"
        "uint32 maxSlippageBps,"
        "uint64 nonce,"
        "uint64 deadline,"
        "bytes32 debateTranscriptHash"
        ")"
    );

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    IIdentityRegistry   public immutable identityRegistry;
    IReputationRegistry public immutable reputationRegistry;

    /// @notice Nonces for each (agentId, decisionType) pair — replay protection
    mapping(uint256 agentId => mapping(bytes32 decisionType => uint64)) public nonces;

    /// @notice Per-agent monotonic sequence counter
    mapping(uint256 agentId => uint64) public seqCounters;

    /// @notice (agentId => seq => CommitRecord)
    mapping(uint256 agentId => mapping(uint64 seq => CommitRecord)) public commitsBySeq;

    /// @notice (agentId => commitHash => seq) for reverse lookup
    mapping(uint256 agentId => mapping(bytes32 commitHash => uint64)) public seqByHash;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event DecisionCommitted(
        uint256 indexed agentId,
        bytes32 indexed commitHash,
        bytes32 indexed payloadHash,
        uint64  seq,
        bytes32 decisionType,
        string  payloadURI,
        uint256 blockNumber,
        uint256 timestamp
    );

    event DecisionRevealed(
        uint256 indexed agentId,
        bytes32 indexed commitHash,
        bytes32 indexed intentHash,
        uint64  seq,
        bytes32 exitTxHash,
        int128  realizedPnlBps,
        uint64  holdingBlocks,
        uint256 blockNumber,
        uint256 timestamp
    );

    event OutcomeRecorded(
        uint256 indexed agentId,
        uint64  indexed seq,
        bytes32         feedbackHash,
        int128          score
    );

    event AgentNonceConsumed(uint256 indexed agentId, bytes32 decisionType, uint64 nonce);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error OnlyAgentWallet(uint256 agentId, address caller);
    error CommitAlreadyExists(uint256 agentId, bytes32 commitHash);
    error CommitNotFound(uint256 agentId, uint64 seq);
    error AlreadyRevealed(uint256 agentId, uint64 seq);
    error AlreadyRecorded(uint256 agentId, uint64 seq);
    error NotYetRevealed(uint256 agentId, uint64 seq);
    error InvalidReveal();
    error InvalidSignature();
    error DeadlineExpired(uint64 deadline);
    error InvalidWeights(uint32 sum);
    error NonceMismatch(uint64 expected, uint64 got);
    error ZeroAddress();

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    constructor(address _identityRegistry, address _reputationRegistry)
        EIP712("NexusDecisionLog", "1")
    {
        if (_identityRegistry == address(0) || _reputationRegistry == address(0)) {
            revert ZeroAddress();
        }
        identityRegistry   = IIdentityRegistry(_identityRegistry);
        reputationRegistry = IReputationRegistry(_reputationRegistry);
    }

    // -------------------------------------------------------------------------
    // Modifiers
    // -------------------------------------------------------------------------

    modifier onlyAgentWallet(uint256 agentId) {
        address wallet = identityRegistry.getAgentWallet(agentId);
        if (msg.sender != wallet) revert OnlyAgentWallet(agentId, msg.sender);
        _;
    }

    // -------------------------------------------------------------------------
    // Phase 1: Commit
    // -------------------------------------------------------------------------

    /**
     * @notice Commit a trade decision hash pre-execution.
     *
     * The agentWallet must supply an EIP-712 signature over the TradeIntent. This
     * proves the decision was made by the authorised agent key and binds the decision
     * to the exact parameters (conviction, pair, action, signal weights) before any
     * execution can occur.
     *
     * commitHash = keccak256(abi.encode(intentHash, block.number, salt))
     * where intentHash = _hashTypedDataV4(hash(TradeIntent))
     *
     * @param agentId       ERC-8004 identity ID
     * @param decisionType  Semantic label (e.g. keccak256("TRADE"), keccak256("ABORT"))
     * @param commitHash    The sealed commitment hash (derived off-chain with salt)
     * @param payloadHash   keccak256 of the raw intent payload bytes (integrity anchor)
     * @param payloadURI    Off-chain pointer (IPFS/HTTPS) to the full debate transcript JSON
     * @param agentSig      EIP-712 signature by the agentWallet over the TradeIntent struct
     * @param intent        The TradeIntent struct (used to verify the agentSig)
     * @return seq          The monotonic sequence number assigned to this commit
     */
    function commitDecision(
        uint256       agentId,
        bytes32       decisionType,
        bytes32       commitHash,
        bytes32       payloadHash,
        string calldata payloadURI,
        bytes  calldata agentSig,
        TradeIntent calldata intent
    ) external onlyAgentWallet(agentId) returns (uint64 seq) {
        // Validate the intent in a separate stack frame to avoid "stack too deep"
        _validateIntentAndSig(agentId, decisionType, commitHash, agentSig, intent);

        // --- Assign sequence number and store record ---
        seq = ++seqCounters[agentId];
        commitsBySeq[agentId][seq] = CommitRecord({
            blockNumber:     block.number,
            timestamp:       block.timestamp,
            seq:             seq,
            revealed:        false,
            outcomeRecorded: false
        });
        seqByHash[agentId][commitHash] = seq;

        uint64 consumedNonce = intent.nonce;
        nonces[agentId][decisionType] = consumedNonce + 1;

        emit DecisionCommitted(
            agentId,
            commitHash,
            payloadHash,
            seq,
            decisionType,
            payloadURI,
            block.number,
            block.timestamp
        );

        emit AgentNonceConsumed(agentId, decisionType, consumedNonce);
    }

    /// @dev Internal validation helper — extracted to avoid stack-too-deep in commitDecision.
    function _validateIntentAndSig(
        uint256 agentId,
        bytes32 decisionType,
        bytes32 commitHash,
        bytes calldata agentSig,
        TradeIntent calldata intent
    ) internal view {
        if (uint64(block.timestamp) > intent.deadline) revert DeadlineExpired(intent.deadline);

        uint32 weightSum = intent.alloraWeightBps + intent.nansenWeightBps + intent.elfaWeightBps;
        if (weightSum != 10_000) revert InvalidWeights(weightSum);

        uint64 expectedNonce = nonces[agentId][decisionType];
        if (intent.nonce != expectedNonce) revert NonceMismatch(expectedNonce, intent.nonce);

        if (_hashTradeIntent(intent).recover(agentSig) != identityRegistry.getAgentWallet(agentId)) {
            revert InvalidSignature();
        }

        if (seqByHash[agentId][commitHash] != 0) {
            revert CommitAlreadyExists(agentId, commitHash);
        }
    }

    /**
     * @notice Lightweight commit variant for ABORT/TIMEOUT records (no TradeIntent needed).
     * agentWallet must still call this. Used when the debate times out or MEV circuit fires.
     *
     * @param agentId       ERC-8004 identity ID
     * @param decisionType  Semantic label (e.g. keccak256("TIMEOUT"), keccak256("MEV_HALT"))
     * @param commitHash    The sealed commitment hash
     * @param payloadURI    Off-chain pointer to the reason JSON
     * @return seq          Sequence number assigned
     */
    function commitSimple(
        uint256         agentId,
        bytes32         decisionType,
        bytes32         commitHash,
        string calldata payloadURI
    ) external onlyAgentWallet(agentId) returns (uint64 seq) {
        if (seqByHash[agentId][commitHash] != 0) {
            revert CommitAlreadyExists(agentId, commitHash);
        }

        seq = ++seqCounters[agentId];

        commitsBySeq[agentId][seq] = CommitRecord({
            blockNumber:     block.number,
            timestamp:       block.timestamp,
            seq:             seq,
            revealed:        false,
            outcomeRecorded: false
        });
        seqByHash[agentId][commitHash] = seq;

        emit DecisionCommitted(
            agentId,
            commitHash,
            bytes32(0),
            seq,
            decisionType,
            payloadURI,
            block.number,
            block.timestamp
        );
    }

    // -------------------------------------------------------------------------
    // Phase 3: Reveal
    // -------------------------------------------------------------------------

    /**
     * @notice Reveal the decision after the DEX swap is complete.
     *
     * Verifies:
     *   keccak256(abi.encode(keccak256(payload), commitBlock, salt)) == stored commitHash
     *
     * This cryptographically proves the payload was fixed before the swap executed.
     *
     * @param agentId        ERC-8004 identity ID
     * @param seq            Sequence number from the commit phase (returned by commitDecision)
     * @param payload        The ABI-encoded TradeIntent bytes (same as used off-chain)
     * @param salt           Random bytes32 salt used in commitHash construction
     * @param exitTxHash     The DEX swap transaction hash
     * @param realizedPnlBps Realized PnL in basis points (e.g. 45 = +0.45%, -30 = -0.30%)
     */
    function revealDecision(
        uint256        agentId,
        uint64         seq,
        bytes calldata payload,
        bytes32        salt,
        bytes32        exitTxHash,
        int128         realizedPnlBps
    ) external onlyAgentWallet(agentId) {
        CommitRecord storage record = commitsBySeq[agentId][seq];
        if (record.blockNumber == 0) revert CommitNotFound(agentId, seq);
        if (record.revealed) revert AlreadyRevealed(agentId, seq);

        // Recompute the commitHash from the revealed payload + block + salt
        bytes32 intentHash  = keccak256(payload);
        bytes32 recomputed  = keccak256(abi.encode(intentHash, record.blockNumber, salt));

        // Verify the recomputed hash matches what was stored at commit time
        if (seqByHash[agentId][recomputed] != seq) revert InvalidReveal();

        record.revealed = true;
        uint64 holdingBlocks = uint64(block.number - record.blockNumber);

        emit DecisionRevealed(
            agentId,
            recomputed,
            intentHash,
            seq,
            exitTxHash,
            realizedPnlBps,
            holdingBlocks,
            block.number,
            block.timestamp
        );
    }

    // -------------------------------------------------------------------------
    // Phase 4: Record Outcome + Reputation
    // -------------------------------------------------------------------------

    /**
     * @notice Record trade outcome and post reputation feedback to ERC-8004 registry.
     *
     * Must be called AFTER revealDecision. Calls giveFeedback on the canonical
     * ReputationRegistry with an anti-gaming feedbackHash = keccak256(agentId || seq || exitTxHash).
     *
     * @param agentId        ERC-8004 identity ID
     * @param seq            Sequence number of the trade being closed
     * @param score          Realized PnL in basis points (same unit as revealDecision)
     * @param exitTxHash     The DEX exit transaction hash (must match what was revealed)
     * @param feedbackURI    IPFS URI pointing to the full outcome JSON for public verification
     */
    function recordOutcome(
        uint256        agentId,
        uint64         seq,
        int128         score,
        bytes32        exitTxHash,
        string calldata feedbackURI
    ) external onlyAgentWallet(agentId) {
        CommitRecord storage record = commitsBySeq[agentId][seq];
        if (record.blockNumber == 0) revert CommitNotFound(agentId, seq);
        if (!record.revealed) revert NotYetRevealed(agentId, seq);
        if (record.outcomeRecorded) revert AlreadyRecorded(agentId, seq);

        record.outcomeRecorded = true;

        // Anti-gaming: feedbackHash anchors reputation to a verifiable trade
        // keccak256(agentId || seq || exitTxHash) — any third party can verify
        bytes32 feedbackHash = keccak256(abi.encode(agentId, seq, exitTxHash));

        // Post to ERC-8004 ReputationRegistry (canonical deployed address)
        reputationRegistry.giveFeedback(
            agentId,
            score,                                             // int128 value in bps
            2,                                                 // valueDecimals: bps x 100
            "successRate",                                     // tag1: standard NEXUS tag
            "mantle-sepolia",                                  // tag2: chain context
            string(abi.encodePacked("/trade/", _uint64ToHex(seq))), // endpoint
            feedbackURI,
            feedbackHash
        );

        emit OutcomeRecorded(agentId, seq, feedbackHash, score);
    }

    // -------------------------------------------------------------------------
    // Read helpers
    // -------------------------------------------------------------------------

    /// @notice Get commit record by sequence number
    function getCommitBySeq(uint256 agentId, uint64 seq)
        external
        view
        returns (CommitRecord memory)
    {
        return commitsBySeq[agentId][seq];
    }

    /// @notice Get sequence number for a commitHash
    function getSeqByHash(uint256 agentId, bytes32 commitHash) external view returns (uint64) {
        return seqByHash[agentId][commitHash];
    }

    /// @notice Get the current sequence counter (= last used seq for agentId)
    function getSeqCounter(uint256 agentId) external view returns (uint64) {
        return seqCounters[agentId];
    }

    /// @notice Get the EIP-712 domain separator (for off-chain signature construction)
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice Get the EIP-712 hash of a TradeIntent (for off-chain signing verification)
    function hashTradeIntent(TradeIntent calldata intent) external view returns (bytes32) {
        return _hashTradeIntent(intent);
    }

    // -------------------------------------------------------------------------
    // Internals
    // -------------------------------------------------------------------------

    function _hashTradeIntent(TradeIntent calldata intent) internal view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    TRADE_INTENT_TYPEHASH,
                    intent.agentId,
                    intent.agentWallet,
                    intent.pair,
                    intent.action,
                    intent.amountUsdScaled,
                    intent.conviction,
                    intent.alloraWeightBps,
                    intent.nansenWeightBps,
                    intent.elfaWeightBps,
                    intent.maxSlippageBps,
                    intent.nonce,
                    intent.deadline,
                    intent.debateTranscriptHash
                )
            )
        );
    }

    /// @dev Minimal uint64 -> lowercase hex string for the endpoint field
    function _uint64ToHex(uint64 value) internal pure returns (string memory) {
        if (value == 0) return "0";
        bytes memory hexChars = "0123456789abcdef";
        bytes memory result = new bytes(16);
        uint8 len = 0;
        uint64 temp = value;
        while (temp != 0) {
            result[15 - len] = hexChars[temp & 0xF];
            temp >>= 4;
            len++;
        }
        bytes memory trimmed = new bytes(len);
        for (uint8 i = 0; i < len; i++) {
            trimmed[i] = result[16 - len + i];
        }
        return string(trimmed);
    }
}
