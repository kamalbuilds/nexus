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
     * This is hashed off-chain (and re-derived on-chain) as:
     *   intentHash = _hashTypedDataV4(hash(TradeIntent))   // the EIP-712 digest
     * Then combined with a random salt to seal the commitment:
     *   commitHash = keccak256(abi.encode(intentHash, salt))
     *
     * The blockNumber is intentionally NOT part of the commit preimage: the
     * agent commits off-chain before it knows the mined block, so binding the
     * hash to a block would make every live reveal revert (the off-chain block
     * never equals the mined block). The commit block is stored separately in
     * CommitRecord.blockNumber purely for the holdingBlocks metric.
     */
    struct TradeIntent {
        uint256 agentId;
        address agentWallet;
        bytes32 decisionType;         // keccak256("TRADE") etc. — bound into the signature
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
        bytes32 commitHash; // sealed commitment for this record (anchors reputation)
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
        "bytes32 decisionType,"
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
     * to the exact parameters (decisionType, conviction, pair, action, signal weights)
     * before any execution can occur.
     *
     * The commitHash is computed ON-CHAIN from the verified intent, never accepted from
     * the caller:
     *   commitHash = keccak256(abi.encode(intentHash, salt))
     *   intentHash = _hashTypedDataV4(hash(TradeIntent))
     *
     * This guarantees the sealed commitment is bound to the exact signed intent (the
     * agent cannot commit hash A while signing intent X) and is independent of the
     * mined block number so a later reveal can reproduce it.
     *
     * @param agentId       ERC-8004 identity ID
     * @param decisionType  Semantic label (must equal intent.decisionType)
     * @param salt          Random bytes32 salt sealing the commitment (revealed later)
     * @param payloadURI    Off-chain pointer (IPFS/HTTPS) to the full debate transcript JSON
     * @param agentSig      EIP-712 signature by the agentWallet over the TradeIntent struct
     * @param intent        The TradeIntent struct (used to verify the agentSig)
     * @return seq          The monotonic sequence number assigned to this commit
     * @return commitHash   The on-chain-derived sealed commitment hash
     */
    function commitDecision(
        uint256       agentId,
        bytes32       decisionType,
        bytes32       salt,
        string calldata payloadURI,
        bytes  calldata agentSig,
        TradeIntent calldata intent
    ) external onlyAgentWallet(agentId) returns (uint64 seq, bytes32 commitHash) {
        // Validate the intent + signature; derive intentHash in a separate stack frame.
        bytes32 intentHash = _validateIntentAndSig(agentId, decisionType, agentSig, intent);

        // Derive the sealed commitHash on-chain from the verified intent + salt.
        commitHash = keccak256(abi.encode(intentHash, salt));
        if (seqByHash[agentId][commitHash] != 0) {
            revert CommitAlreadyExists(agentId, commitHash);
        }

        // --- Assign sequence number and store record ---
        seq = ++seqCounters[agentId];
        commitsBySeq[agentId][seq] = CommitRecord({
            blockNumber:     block.number,
            timestamp:       block.timestamp,
            seq:             seq,
            commitHash:      commitHash,
            revealed:        false,
            outcomeRecorded: false
        });
        seqByHash[agentId][commitHash] = seq;

        uint64 consumedNonce = intent.nonce;
        nonces[agentId][decisionType] = consumedNonce + 1;

        emit DecisionCommitted(
            agentId,
            commitHash,
            intentHash,
            seq,
            decisionType,
            payloadURI,
            block.number,
            block.timestamp
        );

        emit AgentNonceConsumed(agentId, decisionType, consumedNonce);
    }

    /// @dev Internal validation helper — extracted to avoid stack-too-deep in commitDecision.
    /// @return intentHash The EIP-712 digest of the verified intent.
    function _validateIntentAndSig(
        uint256 agentId,
        bytes32 decisionType,
        bytes calldata agentSig,
        TradeIntent calldata intent
    ) internal view returns (bytes32 intentHash) {
        if (uint64(block.timestamp) > intent.deadline) revert DeadlineExpired(intent.deadline);

        // The decisionType is signed inside the intent: a captured signature cannot be
        // replayed under a different nonce bucket with an attacker-chosen decisionType.
        if (intent.decisionType != decisionType) revert InvalidSignature();
        if (intent.agentId != agentId) revert InvalidSignature();

        uint32 weightSum = intent.alloraWeightBps + intent.nansenWeightBps + intent.elfaWeightBps;
        if (weightSum != 10_000) revert InvalidWeights(weightSum);

        uint64 expectedNonce = nonces[agentId][decisionType];
        if (intent.nonce != expectedNonce) revert NonceMismatch(expectedNonce, intent.nonce);

        intentHash = _hashTradeIntent(intent);
        if (intentHash.recover(agentSig) != identityRegistry.getAgentWallet(agentId)) {
            revert InvalidSignature();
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
            commitHash:      commitHash,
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
     * The payload is the ABI-encoded TradeIntent. It is decoded back into the signed
     * struct, the EIP-712 intentHash is re-derived from it, and the commitment is
     * reproduced and matched:
     *   intentHash  = _hashTypedDataV4(hash(decodedIntent))
     *   recomputed  = keccak256(abi.encode(intentHash, salt))   // same as commit, no block
     *
     * This cryptographically proves the revealed payload IS the exact intent that was
     * signed and committed before the swap executed: an agent cannot commit one intent
     * and reveal a different one.
     *
     * @param agentId        ERC-8004 identity ID
     * @param seq            Sequence number from the commit phase (returned by commitDecision)
     * @param payload        The ABI-encoded TradeIntent bytes (same as committed)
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

        // Decode the revealed payload back into the signed intent and re-derive the
        // canonical EIP-712 digest. This binds the reveal to the signed intent, not to
        // an arbitrary bag of bytes.
        TradeIntent memory intent = abi.decode(payload, (TradeIntent));
        if (intent.agentId != agentId) revert InvalidReveal();
        bytes32 intentHash = _hashTradeIntentMemory(intent);
        bytes32 recomputed = keccak256(abi.encode(intentHash, salt));

        // Verify the recomputed hash matches the commitment stored at commit time.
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

        // Anti-gaming: feedbackHash anchors reputation to a verifiable, committed trade.
        // Including the sealed commitHash enforces "the commitment precedes the outcome":
        // the same (agentId, seq, commitHash, exitTxHash) can be independently verified.
        bytes32 feedbackHash = keccak256(abi.encode(agentId, seq, record.commitHash, exitTxHash));

        // Post to ERC-8004 ReputationRegistry (canonical deployed address).
        // tag2 is derived from the active chainId so it matches what NexusLeaderboard reads.
        reputationRegistry.giveFeedback(
            agentId,
            score,                                             // int128 value in bps
            uint8(2),                                          // valueDecimals: bps x 100
            "successRate",                                     // tag1: standard NEXUS tag
            chainTag(),                                        // tag2: chain context (5000 => mainnet)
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
                    intent.decisionType,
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

    /// @dev Memory variant of _hashTradeIntent used by revealDecision after abi.decode.
    function _hashTradeIntentMemory(TradeIntent memory intent) internal view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    TRADE_INTENT_TYPEHASH,
                    intent.agentId,
                    intent.agentWallet,
                    intent.decisionType,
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

    /**
     * @notice Canonical chain context tag derived from the active chainId.
     * Single source of truth shared with NexusLeaderboard so reputation feedback
     * is posted and read under the same (tag1, tag2) namespace.
     *   5000 -> "mantle-mainnet", anything else -> "mantle-sepolia".
     */
    function chainTag() public view returns (string memory) {
        return block.chainid == 5000 ? "mantle-mainnet" : "mantle-sepolia";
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
