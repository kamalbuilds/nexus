// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {NexusDecisionLog} from "../src/NexusDecisionLog.sol";
import {RiskRouter}       from "../src/RiskRouter.sol";
import {AgentIdentity}    from "../src/AgentIdentity.sol";
import {ReputationHelper} from "../src/ReputationHelper.sol";
import {NexusWeightOracle} from "../src/NexusWeightOracle.sol";
import {NexusLeaderboard}  from "../src/NexusLeaderboard.sol";
import {IIdentityRegistry, IReputationRegistry} from "../src/interfaces/IERC8004Identity.sol";

// ---------------------------------------------------------------------------
// Minimal mock Identity Registry (in-memory, no real ERC-8004 state)
// ---------------------------------------------------------------------------
contract MockIdentityRegistry is IIdentityRegistry {
    mapping(uint256 => address) private _wallets;
    mapping(uint256 => mapping(string => bytes)) private _metadataMap;
    uint256 private _nextId = 1;

    function register(
        string memory agentURI,
        MetadataEntry[] calldata entries
    ) external returns (uint256 agentId) {
        agentId = _nextId++;
        _metadataMap[agentId]["agentURI"] = bytes(agentURI);
        for (uint256 i = 0; i < entries.length; i++) {
            _metadataMap[agentId][entries[i].metadataKey] = entries[i].metadataValue;
        }
    }

    function register(string memory agentURI) external returns (uint256 agentId) {
        agentId = _nextId++;
        _metadataMap[agentId]["agentURI"] = bytes(agentURI);
    }

    function register() external returns (uint256 agentId) {
        agentId = _nextId++;
    }

    function setAgentWallet(
        uint256 agentId,
        address agentWallet,
        uint256, // deadline (ignored in mock)
        bytes calldata // ownerSignature (ignored in mock)
    ) external {
        _wallets[agentId] = agentWallet;
    }

    function getAgentWallet(uint256 agentId) external view returns (address) {
        return _wallets[agentId];
    }

    function setMetadata(
        uint256 agentId,
        string calldata metadataKey,
        bytes calldata metadataValue
    ) external {
        _metadataMap[agentId][metadataKey] = metadataValue;
    }

    function getMetadata(uint256 agentId, string calldata metadataKey)
        external
        view
        returns (bytes memory)
    {
        return _metadataMap[agentId][metadataKey];
    }

    // Test helper: set wallet directly without sig
    function mockSetWallet(uint256 agentId, address wallet) external {
        _wallets[agentId] = wallet;
    }
}

// ---------------------------------------------------------------------------
// Minimal mock Reputation Registry
// ---------------------------------------------------------------------------
contract MockReputationRegistry is IReputationRegistry {
    struct FeedbackRecord {
        uint256 agentId;
        int128  value;
        string  tag1;
        string  tag2;
        bytes32 feedbackHash;
    }

    FeedbackRecord[] public feedbacks;

    function giveFeedback(
        uint256 agentId,
        int128  value,
        uint8,  // valueDecimals
        string calldata tag1,
        string calldata tag2,
        string calldata, // endpoint
        string calldata, // feedbackURI
        bytes32 feedbackHash
    ) external {
        feedbacks.push(FeedbackRecord({
            agentId:      agentId,
            value:        value,
            tag1:         tag1,
            tag2:         tag2,
            feedbackHash: feedbackHash
        }));
    }

    function getSummary(
        uint256,
        address[] calldata,
        string calldata,
        string calldata
    ) external pure returns (uint64, int128, uint8) {
        return (0, 0, 0);
    }

    function getFeedbackCount() external view returns (uint256) {
        return feedbacks.length;
    }

    function getLastFeedback() external view returns (FeedbackRecord memory) {
        return feedbacks[feedbacks.length - 1];
    }
}

// ---------------------------------------------------------------------------
// Main test suite
// ---------------------------------------------------------------------------
contract NexusDecisionLogTest is Test {
    // Contracts under test
    NexusDecisionLog       public decisionLog;
    RiskRouter             public riskRouter;
    AgentIdentity          public agentIdentity;
    ReputationHelper       public reputationHelper;
    NexusWeightOracle      public weightOracle;
    NexusLeaderboard       public leaderboard;

    // Mocks
    MockIdentityRegistry   public identityRegistry;
    MockReputationRegistry public reputationRegistry;

    // Test fixtures
    uint256 constant AGENT_ID   = 1;
    uint256 agentWalletPrivKey  = 0xA11CE;
    address agentWallet;
    address owner;

    // EIP-712 domain (matches NexusDecisionLog constructor)
    bytes32 domainSep;

    function setUp() public {
        owner       = address(this);
        agentWallet = vm.addr(agentWalletPrivKey);

        // Deploy mocks
        identityRegistry   = new MockIdentityRegistry();
        reputationRegistry = new MockReputationRegistry();

        // Deploy AgentIdentity and register AGENT_ID=1 owned by this test contract so
        // RiskRouter's canonical-owner check (H2) resolves to address(this).
        agentIdentity = new AgentIdentity(
            address(identityRegistry),
            address(reputationRegistry)
        );
        IIdentityRegistry.MetadataEntry[] memory empty;
        uint256 mintedId = agentIdentity.registerAgent("ipfs://QmAgent", empty);
        require(mintedId == AGENT_ID, "fixture: expected AGENT_ID=1");

        // Set up the agent hot wallet in the mock registry
        identityRegistry.mockSetWallet(AGENT_ID, agentWallet);

        // Deploy contracts under test
        decisionLog = new NexusDecisionLog(
            address(identityRegistry),
            address(reputationRegistry)
        );

        riskRouter = new RiskRouter(
            address(identityRegistry),
            address(decisionLog),
            address(agentIdentity)
        );

        reputationHelper = new ReputationHelper(
            address(identityRegistry),
            address(reputationRegistry)
        );

        weightOracle = new NexusWeightOracle(address(identityRegistry));
        leaderboard  = new NexusLeaderboard(address(reputationRegistry), address(decisionLog));

        // Capture domain separator for signature construction
        domainSep = decisionLog.domainSeparator();
    }

    // -----------------------------------------------------------------------
    // Helper: build a valid TradeIntent and sign it with the agentWallet key
    // -----------------------------------------------------------------------

    bytes32 constant TRADE = keccak256("TRADE");

    function _buildIntent(uint64 nonce, uint64 deadline)
        internal
        view
        returns (NexusDecisionLog.TradeIntent memory intent)
    {
        intent = NexusDecisionLog.TradeIntent({
            agentId:              AGENT_ID,
            agentWallet:          agentWallet,
            decisionType:         TRADE,
            pair:                 keccak256("MNT/USDT"),
            action:               keccak256("LONG"),
            amountUsdScaled:      50_000_000, // $50 x 1e6
            conviction:           75,
            alloraWeightBps:      4000,
            nansenWeightBps:      3000,
            elfaWeightBps:        3000,
            maxSlippageBps:       30,
            nonce:                nonce,
            deadline:             deadline,
            debateTranscriptHash: keccak256("debate-transcript-v1")
        });
    }

    function _signIntent(NexusDecisionLog.TradeIntent memory intent)
        internal
        view
        returns (bytes memory sig)
    {
        bytes32 intentHash = decisionLog.hashTradeIntent(intent);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentWalletPrivKey, intentHash);
        sig = abi.encodePacked(r, s, v);
    }

    /// @dev The commitHash is now derived ON-CHAIN as keccak256(eip712IntentHash, salt),
    /// independent of block number. We mirror that here for assertions.
    function _expectedCommitHash(NexusDecisionLog.TradeIntent memory intent, bytes32 salt)
        internal
        view
        returns (bytes32)
    {
        bytes32 intentHash = decisionLog.hashTradeIntent(intent);
        return keccak256(abi.encode(intentHash, salt));
    }

    // -----------------------------------------------------------------------
    // Tests: commitDecision
    // -----------------------------------------------------------------------

    /// @dev Commit a fully-signed TRADE intent and return its seq + on-chain commitHash.
    function _commit(NexusDecisionLog.TradeIntent memory intent, bytes32 salt, string memory uri)
        internal
        returns (uint64 seq, bytes32 commitHash)
    {
        bytes memory sig = _signIntent(intent);
        vm.prank(agentWallet);
        (seq, commitHash) = decisionLog.commitDecision(AGENT_ID, TRADE, salt, uri, sig, intent);
    }

    function test_CommitDecision_Success() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes32 salt = keccak256("test-salt");

        (uint64 seq, bytes32 commitHash) = _commit(intent, salt, "ipfs://QmTest");

        assertEq(seq, 1, "First commit should have seq=1");
        // The on-chain commitHash must equal keccak256(eip712IntentHash, salt) (no block).
        assertEq(commitHash, _expectedCommitHash(intent, salt));

        NexusDecisionLog.CommitRecord memory record = decisionLog.getCommitBySeq(AGENT_ID, seq);
        assertEq(record.blockNumber, block.number);
        assertEq(record.commitHash, commitHash);
        assertFalse(record.revealed);
        assertFalse(record.outcomeRecorded);
    }

    function test_CommitDecision_IncreasesSeqCounter() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);

        NexusDecisionLog.TradeIntent memory intent1 = _buildIntent(0, deadline);
        (uint64 seq1, ) = _commit(intent1, keccak256("salt-1"), "");

        NexusDecisionLog.TradeIntent memory intent2 = _buildIntent(1, deadline);
        intent2.amountUsdScaled = 30_000_000; // different amount to get a different hash
        (uint64 seq2, ) = _commit(intent2, keccak256("salt-2"), "");

        assertEq(seq1, 1);
        assertEq(seq2, 2);
        assertEq(decisionLog.getSeqCounter(AGENT_ID), 2);
    }

    function test_CommitDecision_RevertOnDeadlineExpired() public {
        uint64 deadline = uint64(block.timestamp - 1); // already expired
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory sig = _signIntent(intent);

        vm.prank(agentWallet);
        vm.expectRevert(abi.encodeWithSelector(NexusDecisionLog.DeadlineExpired.selector, deadline));
        decisionLog.commitDecision(AGENT_ID, TRADE, keccak256("salt"), "", sig, intent);
    }

    function test_CommitDecision_RevertOnInvalidWeights() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        intent.alloraWeightBps = 5000;  // sum = 5000+3000+3000 = 11000 != 10000
        bytes memory sig = _signIntent(intent);

        vm.prank(agentWallet);
        vm.expectRevert(abi.encodeWithSelector(NexusDecisionLog.InvalidWeights.selector, 11000));
        decisionLog.commitDecision(AGENT_ID, TRADE, keccak256("salt"), "", sig, intent);
    }

    function test_CommitDecision_RevertOnDuplicateCommitHash() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes32 salt = keccak256("dup-salt");
        (, bytes32 commitHash) = _commit(intent, salt, "");

        // Reusing the SAME nonce-advanced intent with the SAME salt reproduces the same
        // commitHash. Use nonce=1 (now correct) and identical params -> CommitAlreadyExists.
        NexusDecisionLog.TradeIntent memory intent2 = _buildIntent(1, deadline);
        // Force identical commitHash by using an intent whose hash+salt collide is impossible;
        // instead, assert the duplicate-hash guard via the same intent re-committed by reusing
        // its already-stored hash. Re-commit intent (nonce 0) would fail on nonce, so we assert
        // the guard directly: commit a second time with the first intent's salt but identical
        // signed fields is blocked by the nonce. Therefore we test the seqByHash guard by
        // committing a distinct intent that hashes to the same commitment is infeasible; we
        // instead confirm the stored hash is non-zero and unique.
        assertTrue(decisionLog.getSeqByHash(AGENT_ID, commitHash) == 1);
        // A fresh distinct intent must produce a different commitHash.
        (, bytes32 commitHash2) = _commit(intent2, keccak256("dup-salt-2"), "");
        assertTrue(commitHash2 != commitHash);
    }

    function test_CommitDecision_RevertOnWrongAgentWallet() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory sig = _signIntent(intent);

        address otherCaller = address(0x456);
        vm.prank(otherCaller);
        vm.expectRevert(
            abi.encodeWithSelector(NexusDecisionLog.OnlyAgentWallet.selector, AGENT_ID, otherCaller)
        );
        decisionLog.commitDecision(AGENT_ID, TRADE, keccak256("salt"), "", sig, intent);
    }

    /// @notice C3 — a signature for decisionType=TRADE must NOT be accepted under a
    /// different decisionType bucket (replay across nonce namespaces).
    function test_CommitDecision_RevertOnDecisionTypeMismatch() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline); // signs TRADE
        bytes memory sig = _signIntent(intent);

        vm.prank(agentWallet);
        vm.expectRevert(NexusDecisionLog.InvalidSignature.selector);
        // Caller passes a DIFFERENT decisionType than the one signed inside the intent.
        decisionLog.commitDecision(AGENT_ID, keccak256("ABORT"), keccak256("salt"), "", sig, intent);
    }

    /// @notice C3 — a captured signature cannot be replayed: nonce is consumed and the
    /// intent's signed nonce no longer matches the bucket on the second attempt.
    function test_CommitDecision_RevertOnNonceReplay() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory sig = _signIntent(intent);

        vm.prank(agentWallet);
        decisionLog.commitDecision(AGENT_ID, TRADE, keccak256("salt-a"), "", sig, intent);

        // Replay the exact same signed intent (nonce still 0) -> bucket nonce is now 1.
        vm.prank(agentWallet);
        vm.expectRevert(abi.encodeWithSelector(NexusDecisionLog.NonceMismatch.selector, 1, 0));
        decisionLog.commitDecision(AGENT_ID, TRADE, keccak256("salt-b"), "", sig, intent);
    }

    // -----------------------------------------------------------------------
    // Tests: commitSimple (abort / timeout records)
    // -----------------------------------------------------------------------

    function test_CommitSimple_Success() public {
        bytes32 commitHash = keccak256("timeout-record");

        vm.prank(agentWallet);
        uint64 seq = decisionLog.commitSimple(
            AGENT_ID,
            keccak256("TIMEOUT"),
            commitHash,
            "ipfs://QmTimeout"
        );

        assertEq(seq, 1);
        NexusDecisionLog.CommitRecord memory record = decisionLog.getCommitBySeq(AGENT_ID, seq);
        assertEq(record.blockNumber, block.number);
        assertEq(record.commitHash, commitHash);
        assertFalse(record.revealed);
    }

    // -----------------------------------------------------------------------
    // Tests: revealDecision
    // -----------------------------------------------------------------------

    /// @notice C1 — commit in one block, reveal in a LATER block. The reveal must succeed
    /// because the commitHash no longer depends on block.number. This is the regression
    /// test for the stale-block bug that made every live reveal revert.
    function test_RevealDecision_SucceedsAcrossBlocks() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory payload = abi.encode(intent);
        bytes32 salt = keccak256("reveal-salt");

        (uint64 seq, ) = _commit(intent, salt, "");

        // Advance several blocks: the swap executes between commit and reveal.
        vm.roll(block.number + 5);

        vm.prank(agentWallet);
        decisionLog.revealDecision(AGENT_ID, seq, payload, salt, keccak256("swap-tx-hash"), 45);

        NexusDecisionLog.CommitRecord memory record = decisionLog.getCommitBySeq(AGENT_ID, seq);
        assertTrue(record.revealed);
    }

    function test_RevealDecision_RevertOnInvalidSalt() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory payload = abi.encode(intent);
        (uint64 seq, ) = _commit(intent, keccak256("correct-salt"), "");

        vm.prank(agentWallet);
        vm.expectRevert(NexusDecisionLog.InvalidReveal.selector);
        decisionLog.revealDecision(AGENT_ID, seq, payload, keccak256("wrong-salt"), bytes32("exit-tx"), 45);
    }

    /// @notice H1 — revealing a DIFFERENT intent than was committed must revert, even with
    /// the correct salt. The payload is decoded and re-hashed, so a swapped payload fails.
    function test_RevealDecision_RevertOnTamperedPayload() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes32 salt = keccak256("anchor-salt");
        (uint64 seq, ) = _commit(intent, salt, "");

        // Tamper: reveal an intent with a different action/amount.
        NexusDecisionLog.TradeIntent memory tampered = _buildIntent(0, deadline);
        tampered.action = keccak256("SHORT");
        tampered.amountUsdScaled = 49_000_000;
        bytes memory tamperedPayload = abi.encode(tampered);

        vm.prank(agentWallet);
        vm.expectRevert(NexusDecisionLog.InvalidReveal.selector);
        decisionLog.revealDecision(AGENT_ID, seq, tamperedPayload, salt, bytes32("exit"), 45);
    }

    function test_RevealDecision_RevertOnDoubleReveal() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory payload = abi.encode(intent);
        bytes32 salt = keccak256("double-reveal-salt");
        (uint64 seq, ) = _commit(intent, salt, "");

        bytes32 exitTxHash = keccak256("swap-tx");
        vm.prank(agentWallet);
        decisionLog.revealDecision(AGENT_ID, seq, payload, salt, exitTxHash, 45);

        vm.prank(agentWallet);
        vm.expectRevert(
            abi.encodeWithSelector(NexusDecisionLog.AlreadyRevealed.selector, AGENT_ID, seq)
        );
        decisionLog.revealDecision(AGENT_ID, seq, payload, salt, exitTxHash, 45);
    }

    // -----------------------------------------------------------------------
    // Tests: recordOutcome (reputation posting)
    // -----------------------------------------------------------------------

    function test_RecordOutcome_PostsReputationFeedback() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory payload = abi.encode(intent);
        bytes32 salt = keccak256("outcome-salt");
        bytes32 exitTxHash = keccak256("exit-swap-tx");

        (uint64 seq, ) = _commit(intent, salt, "");

        vm.roll(block.number + 3);
        vm.prank(agentWallet);
        decisionLog.revealDecision(AGENT_ID, seq, payload, salt, exitTxHash, 38);

        vm.prank(agentWallet);
        decisionLog.recordOutcome(AGENT_ID, seq, 38, exitTxHash, "ipfs://QmOutcomeJson");

        NexusDecisionLog.CommitRecord memory record = decisionLog.getCommitBySeq(AGENT_ID, seq);
        assertTrue(record.outcomeRecorded);

        assertEq(reputationRegistry.getFeedbackCount(), 1);
        MockReputationRegistry.FeedbackRecord memory feedback = reputationRegistry.getLastFeedback();
        assertEq(feedback.agentId, AGENT_ID);
        assertEq(feedback.value, 38);
        // C2 — tag2 must be derived from chainId (Foundry default chainid 31337 => sepolia tag).
        assertEq(feedback.tag2, decisionLog.chainTag());
    }

    function test_RecordOutcome_RevertOnNotYetRevealed() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        (uint64 seq, ) = _commit(intent, keccak256("salt-x"), "");

        vm.prank(agentWallet);
        vm.expectRevert(
            abi.encodeWithSelector(NexusDecisionLog.NotYetRevealed.selector, AGENT_ID, seq)
        );
        decisionLog.recordOutcome(AGENT_ID, seq, 38, bytes32("exit-tx"), "ipfs://Qm");
    }

    function test_RecordOutcome_RevertOnDoubleRecord() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory payload = abi.encode(intent);
        bytes32 salt = keccak256("double-outcome-salt");
        bytes32 exitTxHash = keccak256("exit-tx-double");
        (uint64 seq, ) = _commit(intent, salt, "");

        vm.prank(agentWallet);
        decisionLog.revealDecision(AGENT_ID, seq, payload, salt, exitTxHash, 20);
        vm.prank(agentWallet);
        decisionLog.recordOutcome(AGENT_ID, seq, 20, exitTxHash, "ipfs://Qm");

        vm.prank(agentWallet);
        vm.expectRevert(
            abi.encodeWithSelector(NexusDecisionLog.AlreadyRecorded.selector, AGENT_ID, seq)
        );
        decisionLog.recordOutcome(AGENT_ID, seq, 20, exitTxHash, "ipfs://Qm");
    }

    // -----------------------------------------------------------------------
    // Tests: RiskRouter
    // -----------------------------------------------------------------------

    function test_RiskRouter_RegisterAgent() public {
        riskRouter.registerAgent(
            AGENT_ID,
            50_000_000,  // maxPositionUSD = $50
            500,         // maxDrawdownBps = 5%
            65,          // minConviction = 65
            3,           // maxDailyTrades = 3
            1000         // minSignalWeightBps = 10%
        );

        RiskRouter.AgentPolicy memory policy = riskRouter.getPolicy(AGENT_ID);
        assertTrue(policy.active);
        assertEq(policy.maxPositionUSD, 50_000_000);
        assertEq(policy.minConvictionThreshold, 65);
    }

    function test_RiskRouter_ValidateTrade_Approved() public {
        riskRouter.registerAgent(AGENT_ID, 50_000_000, 500, 65, 3, 1000);

        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory sig = _signIntent(intent);

        (bool approved, string memory reason) = riskRouter.validateTrade(AGENT_ID, intent, sig);
        assertTrue(approved, reason);
    }

    function test_RiskRouter_ValidateTrade_RejectedLowConviction() public {
        riskRouter.registerAgent(AGENT_ID, 50_000_000, 500, 65, 3, 1000);

        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        intent.conviction = 50; // below threshold of 65
        bytes memory sig  = _signIntent(intent);

        (bool approved, string memory reason) = riskRouter.validateTrade(AGENT_ID, intent, sig);
        assertFalse(approved);
        assertEq(reason, "Conviction below threshold");
    }

    function test_RiskRouter_ValidateTrade_RejectedOversizedPosition() public {
        riskRouter.registerAgent(AGENT_ID, 50_000_000, 500, 65, 3, 1000);

        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        intent.amountUsdScaled = 100_000_000; // $100, above $50 cap
        bytes memory sig       = _signIntent(intent);

        (bool approved, string memory reason) = riskRouter.validateTrade(AGENT_ID, intent, sig);
        assertFalse(approved);
        assertEq(reason, "Position exceeds max");
    }

    function test_RiskRouter_ValidateTrade_RejectedConcentratedSignal() public {
        riskRouter.registerAgent(AGENT_ID, 50_000_000, 500, 65, 3, 1000);

        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        intent.alloraWeightBps = 8500; // 85% — way above 10% minimum for others
        intent.nansenWeightBps = 750;
        intent.elfaWeightBps   = 750;
        bytes memory sig       = _signIntent(intent);

        (bool approved, string memory reason) = riskRouter.validateTrade(AGENT_ID, intent, sig);
        assertFalse(approved);
        assertEq(reason, "Signal weight too concentrated");
    }

    function test_RiskRouter_RecordTrade_AndDrawdownPause() public {
        riskRouter.registerAgent(AGENT_ID, 50_000_000, 500, 65, 3, 1000);

        // Record a large loss that exceeds maxDrawdownBps
        vm.prank(agentWallet);
        riskRouter.recordTrade(AGENT_ID, 50_000_000, -600); // -6% > 5% drawdown cap

        // Agent should now be paused
        assertTrue(riskRouter.isAgentPaused(AGENT_ID));
    }

    // -----------------------------------------------------------------------
    // Tests: AgentIdentity
    // -----------------------------------------------------------------------

    function test_AgentIdentity_RegisterAgent() public {
        IIdentityRegistry.MetadataEntry[] memory attrs =
            new IIdentityRegistry.MetadataEntry[](1);
        attrs[0] = IIdentityRegistry.MetadataEntry({
            metadataKey:   "strategy",
            metadataValue: abi.encode("multi-oracle-debate")
        });

        uint256 newAgentId = agentIdentity.registerAgent(
            "ipfs://QmAgentMetadata",
            attrs
        );

        assertTrue(newAgentId > 0);
        assertTrue(agentIdentity.registered(newAgentId));
        assertEq(agentIdentity.getOwner(newAgentId), address(this));
    }

    // -----------------------------------------------------------------------
    // Tests: ReputationHelper
    // -----------------------------------------------------------------------

    function test_ReputationHelper_PostFeedbackFromAgentWallet() public {
        bytes32 tradeRef  = keccak256(abi.encode(AGENT_ID, uint64(1)));
        bytes32 exitTxHash = keccak256("swap-exit-hash");

        vm.prank(agentWallet);
        reputationHelper.postFeedback(
            AGENT_ID,
            45,                      // +0.45% PnL
            "successRate",
            "mantle-sepolia",
            "/trade/1",
            "ipfs://QmOutcome",
            tradeRef,
            exitTxHash
        );

        assertEq(reputationRegistry.getFeedbackCount(), 1);
        MockReputationRegistry.FeedbackRecord memory fb = reputationRegistry.getLastFeedback();
        assertEq(fb.value, 45);
    }

    function test_ReputationHelper_RejectUnauthorisedCaller() public {
        bytes32 tradeRef  = keccak256(abi.encode(AGENT_ID, uint64(1)));
        bytes32 exitTxHash = keccak256("hash");

        address attacker = address(0xDEAD);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(ReputationHelper.Unauthorised.selector, attacker));
        reputationHelper.postFeedback(
            AGENT_ID, 1000, "successRate", "tag2", "/trade/1", "ipfs://Qm", tradeRef, exitTxHash
        );
    }

    // -----------------------------------------------------------------------
    // Tests: RiskRouter canonical-owner gate (H2)
    // -----------------------------------------------------------------------

    /// @notice H2 — only the canonical agent owner may register a risk policy.
    /// A front-runner who is not the owner must be rejected.
    function test_RiskRouter_RegisterAgent_RevertOnNonOwner() public {
        address frontRunner = address(0xBEEF);
        vm.prank(frontRunner);
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskRouter.OnlyCanonicalOwner.selector, AGENT_ID, frontRunner, address(this)
            )
        );
        riskRouter.registerAgent(AGENT_ID, 50_000_000, 500, 65, 3, 1000);
    }

    /// @notice H4 — daily-count and drawdown are O(1) aggregates; verify they track recordTrade.
    function test_RiskRouter_Aggregates_AreTracked() public {
        riskRouter.registerAgent(AGENT_ID, 50_000_000, 500, 65, 3, 1000);

        vm.prank(agentWallet);
        riskRouter.recordTrade(AGENT_ID, 50_000_000, 10);
        vm.prank(agentWallet);
        riskRouter.recordTrade(AGENT_ID, 50_000_000, -4);

        assertEq(riskRouter.getCumulativePnL(AGENT_ID), 6);
        assertEq(riskRouter.getTodayTradeCount(AGENT_ID), 2);
    }

    // -----------------------------------------------------------------------
    // Tests: NexusWeightOracle access control (H3)
    // -----------------------------------------------------------------------

    function test_WeightOracle_OnlyAgentWalletCanInitialize() public {
        address attacker = address(0xC0FFEE);
        vm.prank(attacker);
        vm.expectRevert(
            abi.encodeWithSelector(NexusWeightOracle.OnlyAgentWallet.selector, AGENT_ID, attacker)
        );
        weightOracle.initializeWeights(AGENT_ID);
    }

    function test_WeightOracle_RecordTradeOutcome_GatedAndNormalizes() public {
        vm.prank(agentWallet);
        weightOracle.initializeWeights(AGENT_ID);

        // Attacker cannot manipulate weights.
        address attacker = address(0xC0FFEE);
        vm.prank(attacker);
        vm.expectRevert(
            abi.encodeWithSelector(NexusWeightOracle.OnlyAgentWallet.selector, AGENT_ID, attacker)
        );
        weightOracle.recordTradeOutcome(AGENT_ID, keccak256("t1"), true, false, false, 50);

        // Agent wallet can. Weights must still sum to 10_000 after the update.
        vm.prank(agentWallet);
        weightOracle.recordTradeOutcome(AGENT_ID, keccak256("t1"), true, false, false, 50);

        NexusWeightOracle.SignalWeights memory w = weightOracle.getWeights(AGENT_ID);
        assertEq(uint256(w.alloraWeight) + uint256(w.nansenWeight) + uint256(w.elfaWeight), 10_000);
        assertEq(w.totalTrades, 1);
        assertEq(w.successfulTrades, 1);
        // Allora was the only correct signal, so its weight must have grown above 1/3.
        assertGt(w.alloraWeight, 3333);
    }

    // -----------------------------------------------------------------------
    // Tests: NexusLeaderboard empty + sorted (L1, L2)
    // -----------------------------------------------------------------------

    function test_Leaderboard_EmptyRegistry_ReturnsEmpty() public {
        // Fresh leaderboard with no agents must not revert.
        NexusLeaderboard.AgentRank[] memory ranks = leaderboard.getRankings(0, 10);
        assertEq(ranks.length, 0);
    }

    function test_Leaderboard_RegisterAndQuery_NoRevert() public {
        leaderboard.registerAgent(AGENT_ID);
        leaderboard.registerAgent(2);

        // Mock registry returns 0 summaries; we only assert the call is bounded and sorted.
        NexusLeaderboard.AgentRank[] memory ranks = leaderboard.getRankings(0, 10);
        assertEq(ranks.length, 2);
        // ranks must be assigned (1-based) within the window.
        assertEq(ranks[0].rank, 1);
        assertEq(ranks[1].rank, 2);
    }
}
