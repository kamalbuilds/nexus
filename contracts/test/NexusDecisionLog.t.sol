// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {NexusDecisionLog} from "../src/NexusDecisionLog.sol";
import {RiskRouter}       from "../src/RiskRouter.sol";
import {AgentIdentity}    from "../src/AgentIdentity.sol";
import {ReputationHelper} from "../src/ReputationHelper.sol";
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
        bytes32 feedbackHash;
    }

    FeedbackRecord[] public feedbacks;

    function giveFeedback(
        uint256 agentId,
        int128  value,
        uint8,  // valueDecimals
        string calldata tag1,
        string calldata, // tag2
        string calldata, // endpoint
        string calldata, // feedbackURI
        bytes32 feedbackHash
    ) external {
        feedbacks.push(FeedbackRecord({
            agentId:      agentId,
            value:        value,
            tag1:         tag1,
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

        // Set up agent in mock registry
        identityRegistry.mockSetWallet(AGENT_ID, agentWallet);

        // Deploy contracts under test
        decisionLog = new NexusDecisionLog(
            address(identityRegistry),
            address(reputationRegistry)
        );

        riskRouter = new RiskRouter(
            address(identityRegistry),
            address(decisionLog)
        );

        agentIdentity = new AgentIdentity(
            address(identityRegistry),
            address(reputationRegistry)
        );

        reputationHelper = new ReputationHelper(
            address(identityRegistry),
            address(reputationRegistry)
        );

        // Capture domain separator for signature construction
        domainSep = decisionLog.domainSeparator();
    }

    // -----------------------------------------------------------------------
    // Helper: build a valid TradeIntent and sign it with the agentWallet key
    // -----------------------------------------------------------------------

    function _buildIntent(uint64 nonce, uint64 deadline)
        internal
        view
        returns (NexusDecisionLog.TradeIntent memory intent)
    {
        intent = NexusDecisionLog.TradeIntent({
            agentId:              AGENT_ID,
            agentWallet:          agentWallet,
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

    function _buildAndSignIntent(uint64 nonce, uint64 deadline)
        internal
        view
        returns (NexusDecisionLog.TradeIntent memory intent, bytes memory sig, bytes32 commitHash)
    {
        intent = _buildIntent(nonce, deadline);
        sig    = _signIntent(intent);

        // Build commitHash = keccak256(abi.encode(keccak256(abi.encode(intent)), blockNumber, salt))
        // intentHash for commitHash = keccak256(abi.encode(intent))
        bytes32 payloadHash = keccak256(abi.encode(intent));
        bytes32 salt        = keccak256("test-salt");
        commitHash          = keccak256(abi.encode(payloadHash, block.number, salt));
    }

    // -----------------------------------------------------------------------
    // Tests: commitDecision
    // -----------------------------------------------------------------------

    function test_CommitDecision_Success() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        (
            NexusDecisionLog.TradeIntent memory intent,
            bytes memory sig,
            bytes32 commitHash
        ) = _buildAndSignIntent(0, deadline);

        bytes32 payloadHash = keccak256(abi.encode(intent));

        vm.prank(agentWallet);
        uint64 seq = decisionLog.commitDecision(
            AGENT_ID,
            keccak256("TRADE"),
            commitHash,
            payloadHash,
            "ipfs://QmTest",
            sig,
            intent
        );

        assertEq(seq, 1, "First commit should have seq=1");

        NexusDecisionLog.CommitRecord memory record = decisionLog.getCommitBySeq(AGENT_ID, seq);
        assertEq(record.blockNumber, block.number);
        assertFalse(record.revealed);
        assertFalse(record.outcomeRecorded);
    }

    function test_CommitDecision_IncreasesSeqCounter() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);

        // First commit
        (
            NexusDecisionLog.TradeIntent memory intent1,
            bytes memory sig1,
            bytes32 commitHash1
        ) = _buildAndSignIntent(0, deadline);
        bytes32 payloadHash1 = keccak256(abi.encode(intent1));

        vm.prank(agentWallet);
        uint64 seq1 = decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash1, payloadHash1, "", sig1, intent1
        );

        // Second commit (different nonce, different commitHash)
        NexusDecisionLog.TradeIntent memory intent2 = _buildIntent(1, deadline);
        intent2.amountUsdScaled = 30_000_000; // different amount to get different hash
        bytes memory sig2    = _signIntent(intent2);
        bytes32 payloadHash2 = keccak256(abi.encode(intent2));
        bytes32 salt2        = keccak256("test-salt-2");
        bytes32 commitHash2  = keccak256(abi.encode(payloadHash2, block.number, salt2));

        vm.prank(agentWallet);
        uint64 seq2 = decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash2, payloadHash2, "", sig2, intent2
        );

        assertEq(seq1, 1);
        assertEq(seq2, 2);
        assertEq(decisionLog.getSeqCounter(AGENT_ID), 2);
    }

    function test_CommitDecision_RevertOnDeadlineExpired() public {
        uint64 deadline = uint64(block.timestamp - 1); // already expired
        (
            NexusDecisionLog.TradeIntent memory intent,
            bytes memory sig,
            bytes32 commitHash
        ) = _buildAndSignIntent(0, deadline);
        bytes32 payloadHash = keccak256(abi.encode(intent));

        vm.prank(agentWallet);
        vm.expectRevert(abi.encodeWithSelector(NexusDecisionLog.DeadlineExpired.selector, deadline));
        decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig, intent
        );
    }

    function test_CommitDecision_RevertOnInvalidWeights() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        intent.alloraWeightBps = 5000;  // sum = 5000+3000+3000 = 11000 != 10000
        bytes memory sig      = _signIntent(intent);
        bytes32 payloadHash   = keccak256(abi.encode(intent));
        bytes32 commitHash    = keccak256(abi.encode(payloadHash, block.number, keccak256("salt")));

        vm.prank(agentWallet);
        vm.expectRevert(abi.encodeWithSelector(NexusDecisionLog.InvalidWeights.selector, 11000));
        decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig, intent
        );
    }

    function test_CommitDecision_RevertOnDuplicateCommitHash() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        (
            NexusDecisionLog.TradeIntent memory intent,
            bytes memory sig,
            bytes32 commitHash
        ) = _buildAndSignIntent(0, deadline);
        bytes32 payloadHash = keccak256(abi.encode(intent));

        vm.prank(agentWallet);
        decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig, intent
        );

        // Build a second intent with nonce=1 (correct nonce) but REUSE the same commitHash.
        // This should fail with CommitAlreadyExists (not NonceMismatch).
        NexusDecisionLog.TradeIntent memory intent2 = _buildIntent(1, deadline);
        bytes memory sig2 = _signIntent(intent2);

        vm.prank(agentWallet);
        vm.expectRevert(
            abi.encodeWithSelector(NexusDecisionLog.CommitAlreadyExists.selector, AGENT_ID, commitHash)
        );
        decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig2, intent2
        );
    }

    function test_CommitDecision_RevertOnWrongAgentWallet() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        (
            NexusDecisionLog.TradeIntent memory intent,
            bytes memory sig,
            bytes32 commitHash
        ) = _buildAndSignIntent(0, deadline);
        bytes32 payloadHash = keccak256(abi.encode(intent));

        address otherCaller = address(0x456);
        vm.prank(otherCaller);
        vm.expectRevert(
            abi.encodeWithSelector(NexusDecisionLog.OnlyAgentWallet.selector, AGENT_ID, otherCaller)
        );
        decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig, intent
        );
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
        assertFalse(record.revealed);
    }

    // -----------------------------------------------------------------------
    // Tests: revealDecision
    // -----------------------------------------------------------------------

    function test_RevealDecision_Success() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory sig      = _signIntent(intent);
        bytes memory payload  = abi.encode(intent);
        bytes32 payloadHash   = keccak256(payload);
        bytes32 salt          = keccak256("reveal-salt");
        bytes32 commitHash    = keccak256(abi.encode(payloadHash, block.number, salt));

        vm.prank(agentWallet);
        uint64 seq = decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig, intent
        );

        // Advance a block (simulates time passing while swap executes)
        vm.roll(block.number + 5);

        bytes32 exitTxHash = keccak256("swap-tx-hash");

        vm.prank(agentWallet);
        decisionLog.revealDecision(
            AGENT_ID,
            seq,
            payload,
            salt,
            exitTxHash,
            45 // +0.45% PnL in bps
        );

        NexusDecisionLog.CommitRecord memory record = decisionLog.getCommitBySeq(AGENT_ID, seq);
        assertTrue(record.revealed);
    }

    function test_RevealDecision_RevertOnInvalidSalt() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory sig      = _signIntent(intent);
        bytes memory payload  = abi.encode(intent);
        bytes32 payloadHash   = keccak256(payload);
        bytes32 salt          = keccak256("correct-salt");
        bytes32 commitHash    = keccak256(abi.encode(payloadHash, block.number, salt));

        vm.prank(agentWallet);
        uint64 seq = decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig, intent
        );

        bytes32 wrongSalt = keccak256("wrong-salt");

        vm.prank(agentWallet);
        vm.expectRevert(NexusDecisionLog.InvalidReveal.selector);
        decisionLog.revealDecision(
            AGENT_ID, seq, payload, wrongSalt, bytes32("exit-tx"), 45
        );
    }

    function test_RevealDecision_RevertOnDoubleReveal() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory sig      = _signIntent(intent);
        bytes memory payload  = abi.encode(intent);
        bytes32 payloadHash   = keccak256(payload);
        bytes32 salt          = keccak256("double-reveal-salt");
        bytes32 commitHash    = keccak256(abi.encode(payloadHash, block.number, salt));

        vm.prank(agentWallet);
        uint64 seq = decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig, intent
        );

        bytes32 exitTxHash = keccak256("swap-tx");

        vm.prank(agentWallet);
        decisionLog.revealDecision(AGENT_ID, seq, payload, salt, exitTxHash, 45);

        // Second reveal should revert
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
        bytes memory sig      = _signIntent(intent);
        bytes memory payload  = abi.encode(intent);
        bytes32 payloadHash   = keccak256(payload);
        bytes32 salt          = keccak256("outcome-salt");
        bytes32 commitHash    = keccak256(abi.encode(payloadHash, block.number, salt));
        bytes32 exitTxHash    = keccak256("exit-swap-tx");

        // Commit
        vm.prank(agentWallet);
        uint64 seq = decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig, intent
        );

        // Reveal
        vm.roll(block.number + 3);
        vm.prank(agentWallet);
        decisionLog.revealDecision(AGENT_ID, seq, payload, salt, exitTxHash, 38);

        // Record outcome -> should call giveFeedback on the mock reputation registry
        vm.prank(agentWallet);
        decisionLog.recordOutcome(
            AGENT_ID,
            seq,
            38,
            exitTxHash,
            "ipfs://QmOutcomeJson"
        );

        NexusDecisionLog.CommitRecord memory record = decisionLog.getCommitBySeq(AGENT_ID, seq);
        assertTrue(record.outcomeRecorded);

        // Verify the reputation registry received the feedback
        assertEq(reputationRegistry.getFeedbackCount(), 1);
        MockReputationRegistry.FeedbackRecord memory feedback = reputationRegistry.getLastFeedback();
        assertEq(feedback.agentId, AGENT_ID);
        assertEq(feedback.value, 38);
    }

    function test_RecordOutcome_RevertOnNotYetRevealed() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory sig      = _signIntent(intent);
        bytes memory payload  = abi.encode(intent);
        bytes32 payloadHash   = keccak256(payload);
        bytes32 salt          = keccak256("salt-x");
        bytes32 commitHash    = keccak256(abi.encode(payloadHash, block.number, salt));

        vm.prank(agentWallet);
        uint64 seq = decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig, intent
        );

        // Try to record outcome without revealing first
        vm.prank(agentWallet);
        vm.expectRevert(
            abi.encodeWithSelector(NexusDecisionLog.NotYetRevealed.selector, AGENT_ID, seq)
        );
        decisionLog.recordOutcome(AGENT_ID, seq, 38, bytes32("exit-tx"), "ipfs://Qm");
    }

    function test_RecordOutcome_RevertOnDoubleRecord() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        NexusDecisionLog.TradeIntent memory intent = _buildIntent(0, deadline);
        bytes memory sig      = _signIntent(intent);
        bytes memory payload  = abi.encode(intent);
        bytes32 payloadHash   = keccak256(payload);
        bytes32 salt          = keccak256("double-outcome-salt");
        bytes32 commitHash    = keccak256(abi.encode(payloadHash, block.number, salt));
        bytes32 exitTxHash    = keccak256("exit-tx-double");

        vm.prank(agentWallet);
        uint64 seq = decisionLog.commitDecision(
            AGENT_ID, keccak256("TRADE"), commitHash, payloadHash, "", sig, intent
        );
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
}
