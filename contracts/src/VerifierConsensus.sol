// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {IIdentityRegistry, IReputationRegistry} from "./interfaces/IERC8004Identity.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

/**
 * @title VerifierConsensus
 * @notice Staked ERC-8004 verifier swarm for trade-commit consensus + outcome-based slashing.
 *
 * Mechanic (real multi-agent on-chain consensus, NOT a zkSNARK):
 *   1. N independent verifier agents each stake an MNT bond and link an ERC-8004 agentId.
 *   2. The trading agent opens a verification round over a pending NexusDecisionLog commit
 *      (commitHash + intentHash, anchored BEFORE the swap executes).
 *   3. Each verifier independently simulates the pending trade off-chain (eth_call / forked
 *      state read) and submits an EIP-712 SIGNED vote (approve|reject + rationaleHash). The
 *      signature is recovered ON-CHAIN and must equal the verifier's registered key, so a
 *      vote cannot be forged or attributed to the wrong verifier.
 *   4. finalizeRound tallies the signed votes. The trade is cleared to execute ONLY on a
 *      supermajority approval (configurable bps of cast votes) with at least minVoters.
 *   5. After the realized outcome is known, settleRound compares each verifier's vote to the
 *      realized result. A verifier whose vote DISAGREES with the outcome (approved a losing
 *      trade, or rejected a winning trade) is slashed: its bond is reduced and a NEGATIVE
 *      ERC-8004 reputation feedback is posted under the "verifierAccuracy" tag. Verifiers
 *      whose votes AGREED earn positive reputation. Slashed bond accrues to the round opener.
 *
 * EIP-712 domain: name="NexusVerifierConsensus", version="1", chainId=<deployment chain>.
 *
 * Attribution: ERC-8004 registry interfaces from erc-8004/erc-8004-contracts (MIT);
 * EIP-712 typed-vote + commit anchoring pattern original to NEXUS.
 */
contract VerifierConsensus is EIP712 {
    using ECDSA for bytes32;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    /// @notice The typed vote each verifier signs off-chain after simulating the trade.
    struct VerifierVote {
        uint256 roundId;       // round being voted on
        uint256 verifierAgentId; // ERC-8004 agentId of the voting verifier
        bytes32 commitHash;    // NexusDecisionLog sealed commit being verified
        bool    approve;       // true = simulation passed risk/slippage, execute
        bytes32 rationaleHash; // keccak256 of the verifier's JSON rationale (off-chain)
        uint64  nonce;         // per-verifier replay protection
        uint64  deadline;      // signature expiry
    }

    struct Verifier {
        uint256 agentId;       // ERC-8004 identity ID
        uint256 bond;          // staked MNT (wei) currently at risk
        bool    active;        // registered + not fully slashed/withdrawn
        uint64  correctVotes;  // settled votes that matched the realized outcome
        uint64  wrongVotes;    // settled votes that disagreed with the realized outcome
    }

    enum RoundStatus { Open, Approved, Rejected, Settled }

    struct Round {
        uint256 tradeAgentId;  // the trading agent whose commit is under review
        bytes32 commitHash;    // NexusDecisionLog commitHash being verified
        bytes32 intentHash;    // EIP-712 intent digest (binds the round to the signed intent)
        uint64  seq;           // NexusDecisionLog sequence number of the commit
        uint64  openedAt;      // block timestamp the round opened
        uint64  deadline;      // votes must be cast by this timestamp
        address opener;        // address that opened the round (receives slashed bond)
        uint32  approvals;     // count of approve votes
        uint32  rejections;    // count of reject votes
        RoundStatus status;
        bool    settled;       // settleRound has run
    }

    /// @notice A single recorded vote (post-recovery), kept for settlement + audit.
    struct CastVote {
        uint256 verifierAgentId;
        address verifier;
        bool    approve;
        bytes32 rationaleHash;
    }

    // -------------------------------------------------------------------------
    // EIP-712
    // -------------------------------------------------------------------------

    bytes32 public constant VERIFIER_VOTE_TYPEHASH = keccak256(
        "VerifierVote("
        "uint256 roundId,"
        "uint256 verifierAgentId,"
        "bytes32 commitHash,"
        "bool approve,"
        "bytes32 rationaleHash,"
        "uint64 nonce,"
        "uint64 deadline"
        ")"
    );

    // -------------------------------------------------------------------------
    // Config
    // -------------------------------------------------------------------------

    IIdentityRegistry   public immutable identityRegistry;
    IReputationRegistry public immutable reputationRegistry;

    /// @notice Minimum bond (wei) a verifier must stake to register.
    uint256 public immutable minBond;

    /// @notice Supermajority threshold in bps of cast votes required to approve (e.g. 6667 = 2/3).
    uint32 public immutable supermajorityBps;

    /// @notice Minimum number of distinct verifiers that must vote for a valid round.
    uint32 public immutable minVoters;

    /// @notice Slash amount (bps of a verifier's bond) applied per wrong settled vote.
    uint32 public immutable slashBps;

    address public owner;

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    /// @notice verifier address => Verifier record
    mapping(address verifier => Verifier) public verifiers;

    /// @notice ERC-8004 agentId => verifier address (one wallet per verifier agent)
    mapping(uint256 agentId => address) public verifierByAgentId;

    /// @notice per-verifier signing nonce (replay protection across rounds)
    mapping(address verifier => uint64) public voteNonces;

    uint256 public roundCount;
    mapping(uint256 roundId => Round) public rounds;

    /// @notice roundId => list of cast votes (in submission order)
    mapping(uint256 roundId => CastVote[]) internal _votes;

    /// @notice roundId => verifier => has voted (one vote per verifier per round)
    mapping(uint256 roundId => mapping(address => bool)) public hasVoted;

    /// @notice commitHash => roundId (reverse lookup; lets the trade gate read the verdict)
    mapping(bytes32 commitHash => uint256) public roundByCommit;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event VerifierRegistered(uint256 indexed agentId, address indexed verifier, uint256 bond);
    event VerifierToppedUp(address indexed verifier, uint256 added, uint256 newBond);
    event VerifierWithdrew(address indexed verifier, uint256 amount);

    event RoundOpened(
        uint256 indexed roundId,
        uint256 indexed tradeAgentId,
        bytes32 indexed commitHash,
        bytes32 intentHash,
        uint64  seq,
        uint64  deadline,
        address opener
    );

    event VoteCast(
        uint256 indexed roundId,
        uint256 indexed verifierAgentId,
        address indexed verifier,
        bool    approve,
        bytes32 rationaleHash
    );

    event RoundFinalized(
        uint256 indexed roundId,
        bytes32 indexed commitHash,
        bool    approved,
        uint32  approvals,
        uint32  rejections
    );

    event RoundSettled(
        uint256 indexed roundId,
        bytes32 indexed commitHash,
        bool    realizedProfitable,
        uint256 totalSlashed
    );

    event VerifierSlashed(
        uint256 indexed roundId,
        uint256 indexed verifierAgentId,
        address indexed verifier,
        uint256 amount,
        bytes32 feedbackHash
    );

    event VerifierRewarded(
        uint256 indexed roundId,
        uint256 indexed verifierAgentId,
        address indexed verifier,
        bytes32 feedbackHash
    );

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error ZeroAddress();
    error BondTooLow(uint256 sent, uint256 required);
    error AlreadyRegistered(address verifier);
    error NotRegistered(address verifier);
    error AgentIdTaken(uint256 agentId);
    error NotAgentWallet(uint256 agentId, address caller);
    error RoundNotFound(uint256 roundId);
    error RoundNotOpen(uint256 roundId);
    error RoundNotFinalized(uint256 roundId);
    error AlreadySettled(uint256 roundId);
    error VotingClosed(uint64 deadline);
    error AlreadyVoted(uint256 roundId, address verifier);
    error InvalidVoteSignature();
    error VoteRoundMismatch();
    error NonceMismatch(uint64 expected, uint64 got);
    error NotEnoughVoters(uint32 got, uint32 required);
    error CommitAlreadyHasRound(bytes32 commitHash);
    error WithdrawWhileActive();
    error Unauthorised(address caller);

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    constructor(
        address _identityRegistry,
        address _reputationRegistry,
        uint256 _minBond,
        uint32  _supermajorityBps,
        uint32  _minVoters,
        uint32  _slashBps
    ) EIP712("NexusVerifierConsensus", "1") {
        if (_identityRegistry == address(0) || _reputationRegistry == address(0)) {
            revert ZeroAddress();
        }
        require(_supermajorityBps > 5000 && _supermajorityBps <= 10000, "supermajority 50-100%");
        require(_minVoters >= 1, "minVoters >= 1");
        require(_slashBps > 0 && _slashBps <= 10000, "slashBps 0-100%");

        identityRegistry   = IIdentityRegistry(_identityRegistry);
        reputationRegistry = IReputationRegistry(_reputationRegistry);
        minBond            = _minBond;
        supermajorityBps   = _supermajorityBps;
        minVoters          = _minVoters;
        slashBps           = _slashBps;
        owner              = msg.sender;
    }

    // -------------------------------------------------------------------------
    // Verifier registration / staking
    // -------------------------------------------------------------------------

    /**
     * @notice Register msg.sender as a staked verifier bound to an ERC-8004 agentId.
     * The caller must be the agentWallet for `agentId` in the canonical IdentityRegistry,
     * proving control of that ERC-8004 identity. The sent value becomes the at-risk bond.
     */
    function registerVerifier(uint256 agentId) external payable {
        if (msg.value < minBond) revert BondTooLow(msg.value, minBond);
        if (verifiers[msg.sender].active) revert AlreadyRegistered(msg.sender);
        if (verifierByAgentId[agentId] != address(0)) revert AgentIdTaken(agentId);

        address wallet = identityRegistry.getAgentWallet(agentId);
        if (wallet != msg.sender) revert NotAgentWallet(agentId, msg.sender);

        verifiers[msg.sender] = Verifier({
            agentId:      agentId,
            bond:         msg.value,
            active:       true,
            correctVotes: 0,
            wrongVotes:   0
        });
        verifierByAgentId[agentId] = msg.sender;

        emit VerifierRegistered(agentId, msg.sender, msg.value);
    }

    /// @notice Add more bond to an active verifier.
    function topUp() external payable {
        Verifier storage v = verifiers[msg.sender];
        if (!v.active) revert NotRegistered(msg.sender);
        v.bond += msg.value;
        emit VerifierToppedUp(msg.sender, msg.value, v.bond);
    }

    /**
     * @notice Withdraw remaining bond and deactivate. Only allowed when the verifier has no
     * vote in an open/finalized-but-unsettled round (enforced off-chain by the swarm runner;
     * on-chain we simply require the verifier to be active and return the residual bond).
     */
    function withdraw() external {
        Verifier storage v = verifiers[msg.sender];
        if (!v.active) revert NotRegistered(msg.sender);
        uint256 amount = v.bond;
        v.bond = 0;
        v.active = false;
        verifierByAgentId[v.agentId] = address(0);
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "withdraw transfer failed");
        emit VerifierWithdrew(msg.sender, amount);
    }

    // -------------------------------------------------------------------------
    // Round lifecycle
    // -------------------------------------------------------------------------

    /**
     * @notice Open a verification round over a pending NexusDecisionLog commit.
     * Only the trading agent's wallet may open a round for its own agentId, binding the
     * round to a commit that was anchored before any swap executed.
     *
     * @param tradeAgentId  ERC-8004 id of the trading agent
     * @param seq           NexusDecisionLog sequence number of the commit
     * @param commitHash    The sealed commitHash from NexusDecisionLog.commitDecision
     * @param intentHash    The EIP-712 intent digest (DecisionCommitted.payloadHash)
     * @param votingWindow  Seconds verifiers have to vote
     */
    function openRound(
        uint256 tradeAgentId,
        uint64  seq,
        bytes32 commitHash,
        bytes32 intentHash,
        uint64  votingWindow
    ) external returns (uint256 roundId) {
        address wallet = identityRegistry.getAgentWallet(tradeAgentId);
        if (msg.sender != wallet) revert NotAgentWallet(tradeAgentId, msg.sender);
        if (roundByCommit[commitHash] != 0) revert CommitAlreadyHasRound(commitHash);
        require(votingWindow > 0, "votingWindow > 0");

        roundId = ++roundCount;
        uint64 deadline = uint64(block.timestamp) + votingWindow;

        rounds[roundId] = Round({
            tradeAgentId: tradeAgentId,
            commitHash:   commitHash,
            intentHash:   intentHash,
            seq:          seq,
            openedAt:     uint64(block.timestamp),
            deadline:     deadline,
            opener:       msg.sender,
            approvals:    0,
            rejections:   0,
            status:       RoundStatus.Open,
            settled:      false
        });
        roundByCommit[commitHash] = roundId;

        emit RoundOpened(roundId, tradeAgentId, commitHash, intentHash, seq, deadline, msg.sender);
    }

    /**
     * @notice Submit an EIP-712 signed vote from a registered verifier.
     *
     * The signature is recovered on-chain and MUST equal the verifier address registered for
     * `vote.verifierAgentId`. This makes each vote independently attributable and unforgeable:
     * a relayer can broadcast the tx, but the cryptographic author is always the verifier key.
     *
     * @param vote  The VerifierVote struct the verifier signed.
     * @param sig   EIP-712 signature over `vote` by the verifier's registered wallet.
     */
    function submitVote(VerifierVote calldata vote, bytes calldata sig) external {
        Round storage r = rounds[vote.roundId];
        if (r.openedAt == 0) revert RoundNotFound(vote.roundId);
        if (r.status != RoundStatus.Open) revert RoundNotOpen(vote.roundId);
        if (uint64(block.timestamp) > r.deadline) revert VotingClosed(r.deadline);
        if (vote.deadline < uint64(block.timestamp)) revert VotingClosed(vote.deadline);
        if (vote.commitHash != r.commitHash) revert VoteRoundMismatch();

        address verifier = verifierByAgentId[vote.verifierAgentId];
        if (verifier == address(0) || !verifiers[verifier].active) revert NotRegistered(verifier);
        if (hasVoted[vote.roundId][verifier]) revert AlreadyVoted(vote.roundId, verifier);

        // Replay protection: the signed nonce must equal the verifier's current nonce.
        uint64 expected = voteNonces[verifier];
        if (vote.nonce != expected) revert NonceMismatch(expected, vote.nonce);

        // Recover the EIP-712 signer and bind it to the registered verifier wallet.
        bytes32 digest = _hashVote(vote);
        address signer = digest.recover(sig);
        if (signer != verifier) revert InvalidVoteSignature();

        // Record the vote.
        voteNonces[verifier] = expected + 1;
        hasVoted[vote.roundId][verifier] = true;
        _votes[vote.roundId].push(CastVote({
            verifierAgentId: vote.verifierAgentId,
            verifier:        verifier,
            approve:         vote.approve,
            rationaleHash:   vote.rationaleHash
        }));

        if (vote.approve) {
            r.approvals += 1;
        } else {
            r.rejections += 1;
        }

        emit VoteCast(vote.roundId, vote.verifierAgentId, verifier, vote.approve, vote.rationaleHash);
    }

    /**
     * @notice Finalize a round: tally signed votes and set Approved/Rejected.
     * Requires at least `minVoters` distinct votes. The trade is cleared to execute only when
     * approvals reach the supermajority threshold of total cast votes.
     */
    function finalizeRound(uint256 roundId) external returns (bool approved) {
        Round storage r = rounds[roundId];
        if (r.openedAt == 0) revert RoundNotFound(roundId);
        if (r.status != RoundStatus.Open) revert RoundNotOpen(roundId);

        uint32 totalVotes = r.approvals + r.rejections;
        if (totalVotes < minVoters) revert NotEnoughVoters(totalVotes, minVoters);

        // Supermajority of cast votes must approve. uint math: approvals*10000 >= bps*total.
        approved = (uint256(r.approvals) * 10000) >= (uint256(supermajorityBps) * totalVotes);
        r.status = approved ? RoundStatus.Approved : RoundStatus.Rejected;

        emit RoundFinalized(roundId, r.commitHash, approved, r.approvals, r.rejections);
    }

    /**
     * @notice Settle a finalized round against the realized trade outcome and slash dissenters.
     *
     * Only the round opener (the trading agent wallet) may settle, reporting whether the
     * executed trade was profitable. Each verifier whose vote disagrees with the realized
     * outcome is slashed (bond reduced by slashBps) and given negative ERC-8004 reputation;
     * verifiers whose votes agreed earn positive reputation. Slashed bond accrues to the opener.
     *
     * "Disagree" semantics:
     *   - approve vote on a LOSING trade  -> wrong (should have rejected the bad trade)
     *   - reject  vote on a WINNING trade -> wrong (blocked a good trade)
     * Otherwise the vote agreed with reality.
     *
     * @param roundId            The finalized round to settle.
     * @param realizedProfitable True if the executed trade closed in profit.
     * @param feedbackURI        IPFS/HTTPS pointer to the realized-outcome JSON (audit trail).
     */
    function settleRound(
        uint256 roundId,
        bool    realizedProfitable,
        string calldata feedbackURI
    ) external returns (uint256 totalSlashed) {
        Round storage r = rounds[roundId];
        if (r.openedAt == 0) revert RoundNotFound(roundId);
        if (r.status != RoundStatus.Approved && r.status != RoundStatus.Rejected) {
            revert RoundNotFinalized(roundId);
        }
        if (r.settled) revert AlreadySettled(roundId);
        if (msg.sender != r.opener) revert Unauthorised(msg.sender);

        r.settled = true;
        r.status = RoundStatus.Settled;

        CastVote[] storage votes = _votes[roundId];
        for (uint256 i = 0; i < votes.length; i++) {
            CastVote storage cv = votes[i];
            // A vote agrees with reality iff approve == realizedProfitable.
            bool agreed = (cv.approve == realizedProfitable);
            Verifier storage v = verifiers[cv.verifier];

            // Deterministic, independently verifiable feedback hash.
            bytes32 feedbackHash = keccak256(
                abi.encode(roundId, r.commitHash, cv.verifierAgentId, cv.approve, realizedProfitable)
            );

            if (agreed) {
                v.correctVotes += 1;
                // Positive reputation under verifierAccuracy: +100 bps.
                reputationRegistry.giveFeedback(
                    cv.verifierAgentId,
                    int128(100),
                    uint8(2),
                    "verifierAccuracy",
                    _chainTag(),
                    _endpoint(roundId),
                    feedbackURI,
                    feedbackHash
                );
                emit VerifierRewarded(roundId, cv.verifierAgentId, cv.verifier, feedbackHash);
            } else {
                v.wrongVotes += 1;
                // Slash bond by slashBps and route it to the opener.
                uint256 slash = (v.bond * slashBps) / 10000;
                if (slash > v.bond) slash = v.bond;
                v.bond -= slash;
                totalSlashed += slash;

                // Negative reputation under verifierAccuracy: -100 bps.
                reputationRegistry.giveFeedback(
                    cv.verifierAgentId,
                    int128(-100),
                    uint8(2),
                    "verifierAccuracy",
                    _chainTag(),
                    _endpoint(roundId),
                    feedbackURI,
                    feedbackHash
                );
                emit VerifierSlashed(roundId, cv.verifierAgentId, cv.verifier, slash, feedbackHash);
            }
        }

        if (totalSlashed > 0) {
            (bool ok, ) = payable(r.opener).call{value: totalSlashed}("");
            require(ok, "slash payout failed");
        }

        emit RoundSettled(roundId, r.commitHash, realizedProfitable, totalSlashed);
    }

    // -------------------------------------------------------------------------
    // Trade execution gate (read by the agent / NexusDecisionLog flow)
    // -------------------------------------------------------------------------

    /**
     * @notice True if the commit's round reached supermajority approval (cleared to execute).
     * The trading agent reads this BEFORE running the swap, so execution is gated on the
     * verifier swarm's signed consensus, not on the agent's own say-so.
     */
    function isTradeApproved(bytes32 commitHash) external view returns (bool) {
        uint256 roundId = roundByCommit[commitHash];
        if (roundId == 0) return false;
        RoundStatus s = rounds[roundId].status;
        return s == RoundStatus.Approved;
    }

    // -------------------------------------------------------------------------
    // Read helpers
    // -------------------------------------------------------------------------

    function getRound(uint256 roundId) external view returns (Round memory) {
        return rounds[roundId];
    }

    function getVotes(uint256 roundId) external view returns (CastVote[] memory) {
        return _votes[roundId];
    }

    function getVoteCount(uint256 roundId) external view returns (uint256) {
        return _votes[roundId].length;
    }

    function getVerifier(address verifier) external view returns (Verifier memory) {
        return verifiers[verifier];
    }

    /// @notice EIP-712 domain separator (for off-chain signing tooling).
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice EIP-712 digest of a VerifierVote (for off-chain signature construction/verification).
    function hashVote(VerifierVote calldata vote) external view returns (bytes32) {
        return _hashVote(vote);
    }

    // -------------------------------------------------------------------------
    // Internals
    // -------------------------------------------------------------------------

    function _hashVote(VerifierVote calldata vote) internal view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    VERIFIER_VOTE_TYPEHASH,
                    vote.roundId,
                    vote.verifierAgentId,
                    vote.commitHash,
                    vote.approve,
                    vote.rationaleHash,
                    vote.nonce,
                    vote.deadline
                )
            )
        );
    }

    function _chainTag() internal view returns (string memory) {
        return block.chainid == 5000 ? "mantle-mainnet" : "mantle-sepolia";
    }

    function _endpoint(uint256 roundId) internal pure returns (string memory) {
        return string(abi.encodePacked("/verify/round/", _uintToString(roundId)));
    }

    function _uintToString(uint256 value) internal pure returns (string memory) {
        if (value == 0) return "0";
        uint256 temp = value;
        uint256 digits;
        while (temp != 0) {
            digits++;
            temp /= 10;
        }
        bytes memory buffer = new bytes(digits);
        while (value != 0) {
            digits -= 1;
            buffer[digits] = bytes1(uint8(48 + uint256(value % 10)));
            value /= 10;
        }
        return string(buffer);
    }

    receive() external payable {}
}
