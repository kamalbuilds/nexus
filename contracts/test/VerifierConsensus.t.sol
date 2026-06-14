// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {Test, console} from "forge-std/Test.sol";
import {VerifierConsensus} from "../src/VerifierConsensus.sol";
import {IIdentityRegistry, IReputationRegistry} from "../src/interfaces/IERC8004Identity.sol";

// ---------------------------------------------------------------------------
// Minimal mock Identity Registry
// ---------------------------------------------------------------------------
contract MockIdentityRegistry is IIdentityRegistry {
    mapping(uint256 => address) private _wallets;
    mapping(uint256 => mapping(string => bytes)) private _metadataMap;
    uint256 private _nextId = 1;

    function register(string memory, MetadataEntry[] calldata) external returns (uint256 agentId) {
        agentId = _nextId++;
    }
    function register(string memory) external returns (uint256 agentId) { agentId = _nextId++; }
    function register() external returns (uint256 agentId) { agentId = _nextId++; }

    function setAgentWallet(uint256 agentId, address agentWallet, uint256, bytes calldata) external {
        _wallets[agentId] = agentWallet;
    }
    function getAgentWallet(uint256 agentId) external view returns (address) {
        return _wallets[agentId];
    }
    function setMetadata(uint256 agentId, string calldata k, bytes calldata v) external {
        _metadataMap[agentId][k] = v;
    }
    function getMetadata(uint256 agentId, string calldata k) external view returns (bytes memory) {
        return _metadataMap[agentId][k];
    }
    function mockSetWallet(uint256 agentId, address wallet) external { _wallets[agentId] = wallet; }
}

// ---------------------------------------------------------------------------
// Minimal mock Reputation Registry that records every feedback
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
        uint8,
        string calldata tag1,
        string calldata,
        string calldata,
        string calldata,
        bytes32 feedbackHash
    ) external {
        feedbacks.push(FeedbackRecord(agentId, value, tag1, feedbackHash));
    }

    function getSummary(uint256, address[] calldata, string calldata, string calldata)
        external pure returns (uint64, int128, uint8) { return (0, 0, 0); }

    function count() external view returns (uint256) { return feedbacks.length; }
    function valueAt(uint256 i) external view returns (int128) { return feedbacks[i].value; }
    function agentAt(uint256 i) external view returns (uint256) { return feedbacks[i].agentId; }
    function tagAt(uint256 i) external view returns (string memory) { return feedbacks[i].tag1; }
}

contract VerifierConsensusTest is Test {
    VerifierConsensus     public consensus;
    MockIdentityRegistry  public identity;
    MockReputationRegistry public reputation;

    // Trading agent
    uint256 constant TRADE_AGENT_ID = 100;
    uint256 traderKey;
    address trader;

    // Three verifiers (key, addr, agentId)
    uint256 vk1; address va1; uint256 constant VID1 = 201;
    uint256 vk2; address va2; uint256 constant VID2 = 202;
    uint256 vk3; address va3; uint256 constant VID3 = 203;

    uint256 constant MIN_BOND = 0.01 ether;
    uint32  constant SUPERMAJORITY_BPS = 6600; // 66% (passes 2/3, fails 1/2)
    uint32  constant MIN_VOTERS = 2;
    uint32  constant SLASH_BPS = 2000; // 20%

    bytes32 constant COMMIT_HASH = keccak256("commit-1");
    bytes32 constant INTENT_HASH = keccak256("intent-1");

    function setUp() public {
        identity = new MockIdentityRegistry();
        reputation = new MockReputationRegistry();
        consensus = new VerifierConsensus(
            address(identity),
            address(reputation),
            MIN_BOND,
            SUPERMAJORITY_BPS,
            MIN_VOTERS,
            SLASH_BPS
        );

        (trader, traderKey) = makeAddrAndKey("trader");
        (va1, vk1) = makeAddrAndKey("verifier1");
        (va2, vk2) = makeAddrAndKey("verifier2");
        (va3, vk3) = makeAddrAndKey("verifier3");

        identity.mockSetWallet(TRADE_AGENT_ID, trader);
        identity.mockSetWallet(VID1, va1);
        identity.mockSetWallet(VID2, va2);
        identity.mockSetWallet(VID3, va3);

        vm.deal(trader, 10 ether);
        vm.deal(va1, 1 ether);
        vm.deal(va2, 1 ether);
        vm.deal(va3, 1 ether);

        _register(va1, VID1);
        _register(va2, VID2);
        _register(va3, VID3);
    }

    function _register(address who, uint256 agentId) internal {
        vm.prank(who);
        consensus.registerVerifier{value: MIN_BOND}(agentId);
    }

    // ---- EIP-712 vote signing helper ----
    function _signVote(
        uint256 signerKey,
        uint256 roundId,
        uint256 verifierAgentId,
        bytes32 commitHash,
        bool approve,
        uint64 nonce
    ) internal view returns (VerifierConsensus.VerifierVote memory vote, bytes memory sig) {
        vote = VerifierConsensus.VerifierVote({
            roundId:         roundId,
            verifierAgentId: verifierAgentId,
            commitHash:      commitHash,
            approve:         approve,
            rationaleHash:   keccak256(abi.encode("rationale", verifierAgentId, approve)),
            nonce:           nonce,
            deadline:        uint64(block.timestamp + 1 hours)
        });
        bytes32 digest = consensus.hashVote(vote);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, digest);
        sig = abi.encodePacked(r, s, v);
    }

    function _openRound() internal returns (uint256 roundId) {
        vm.prank(trader);
        roundId = consensus.openRound(TRADE_AGENT_ID, 1, COMMIT_HASH, INTENT_HASH, 1 hours);
    }

    // -------------------------------------------------------------------------
    // Registration
    // -------------------------------------------------------------------------

    function test_RegisterVerifier() public {
        VerifierConsensus.Verifier memory v = consensus.getVerifier(va1);
        assertEq(v.agentId, VID1);
        assertEq(v.bond, MIN_BOND);
        assertTrue(v.active);
        assertEq(consensus.verifierByAgentId(VID1), va1);
    }

    function test_RevertWhen_BondTooLow() public {
        (address noob, ) = makeAddrAndKey("noob");
        identity.mockSetWallet(300, noob);
        vm.deal(noob, 1 ether);
        vm.prank(noob);
        vm.expectRevert();
        consensus.registerVerifier{value: MIN_BOND - 1}(300);
    }

    function test_RevertWhen_NotAgentWallet() public {
        (address attacker, ) = makeAddrAndKey("attacker");
        vm.deal(attacker, 1 ether);
        vm.prank(attacker);
        vm.expectRevert();
        consensus.registerVerifier{value: MIN_BOND}(999);
    }

    // -------------------------------------------------------------------------
    // Round + signed voting
    // -------------------------------------------------------------------------

    function test_OpenRound_OnlyTradeWallet() public {
        uint256 roundId = _openRound();
        VerifierConsensus.Round memory r = consensus.getRound(roundId);
        assertEq(r.tradeAgentId, TRADE_AGENT_ID);
        assertEq(r.commitHash, COMMIT_HASH);
        assertEq(uint8(r.status), uint8(VerifierConsensus.RoundStatus.Open));
        assertEq(consensus.roundByCommit(COMMIT_HASH), roundId);
    }

    function test_RevertWhen_OpenRound_NotTradeWallet() public {
        vm.prank(va1);
        vm.expectRevert();
        consensus.openRound(TRADE_AGENT_ID, 1, COMMIT_HASH, INTENT_HASH, 1 hours);
    }

    function test_SubmitSignedVote() public {
        uint256 roundId = _openRound();
        (VerifierConsensus.VerifierVote memory vote, bytes memory sig) =
            _signVote(vk1, roundId, VID1, COMMIT_HASH, true, 0);

        // Anyone (relayer) can broadcast, the signer is bound on-chain.
        consensus.submitVote(vote, sig);

        VerifierConsensus.Round memory r = consensus.getRound(roundId);
        assertEq(r.approvals, 1);
        assertEq(consensus.getVoteCount(roundId), 1);
        assertTrue(consensus.hasVoted(roundId, va1));
        assertEq(consensus.voteNonces(va1), 1);
    }

    function test_RevertWhen_VoteSignatureMismatch() public {
        uint256 roundId = _openRound();
        // Sign with vk2 but claim verifier agent VID1 -> recovered signer != registered wallet.
        (VerifierConsensus.VerifierVote memory vote, bytes memory sig) =
            _signVote(vk2, roundId, VID1, COMMIT_HASH, true, 0);
        vm.expectRevert();
        consensus.submitVote(vote, sig);
    }

    function test_RevertWhen_DoubleVote() public {
        uint256 roundId = _openRound();
        (VerifierConsensus.VerifierVote memory vote, bytes memory sig) =
            _signVote(vk1, roundId, VID1, COMMIT_HASH, true, 0);
        consensus.submitVote(vote, sig);

        (VerifierConsensus.VerifierVote memory vote2, bytes memory sig2) =
            _signVote(vk1, roundId, VID1, COMMIT_HASH, true, 1);
        vm.expectRevert();
        consensus.submitVote(vote2, sig2);
    }

    function test_RevertWhen_NonceReplay() public {
        uint256 roundId = _openRound();
        (VerifierConsensus.VerifierVote memory vote, bytes memory sig) =
            _signVote(vk1, roundId, VID1, COMMIT_HASH, true, 5); // wrong nonce (expected 0)
        vm.expectRevert();
        consensus.submitVote(vote, sig);
    }

    // -------------------------------------------------------------------------
    // Supermajority finalization
    // -------------------------------------------------------------------------

    function test_FinalizeApproved_Supermajority() public {
        uint256 roundId = _openRound();
        _castVote(vk1, roundId, VID1, true, 0);
        _castVote(vk2, roundId, VID2, true, 0);
        _castVote(vk3, roundId, VID3, false, 0); // 2/3 approve == 6667 bps -> meets threshold

        bool approved = consensus.finalizeRound(roundId);
        assertTrue(approved);
        assertTrue(consensus.isTradeApproved(COMMIT_HASH));
        VerifierConsensus.Round memory r = consensus.getRound(roundId);
        assertEq(uint8(r.status), uint8(VerifierConsensus.RoundStatus.Approved));
    }

    function test_FinalizeRejected_NoSupermajority() public {
        uint256 roundId = _openRound();
        _castVote(vk1, roundId, VID1, true, 0);
        _castVote(vk2, roundId, VID2, false, 0); // 1/2 approve == 5000 bps < 6667 -> rejected

        bool approved = consensus.finalizeRound(roundId);
        assertFalse(approved);
        assertFalse(consensus.isTradeApproved(COMMIT_HASH));
        VerifierConsensus.Round memory r = consensus.getRound(roundId);
        assertEq(uint8(r.status), uint8(VerifierConsensus.RoundStatus.Rejected));
    }

    function test_RevertWhen_FinalizeNotEnoughVoters() public {
        uint256 roundId = _openRound();
        _castVote(vk1, roundId, VID1, true, 0); // only 1 voter < MIN_VOTERS(2)
        vm.expectRevert();
        consensus.finalizeRound(roundId);
    }

    // -------------------------------------------------------------------------
    // Settlement + slashing + reputation
    // -------------------------------------------------------------------------

    function test_SettleSlashesWrongVerifiers_OnLosingTrade() public {
        uint256 roundId = _openRound();
        // v1,v2 approve (wrong if trade loses), v3 rejects (correct if trade loses)
        _castVote(vk1, roundId, VID1, true, 0);
        _castVote(vk2, roundId, VID2, true, 0);
        _castVote(vk3, roundId, VID3, false, 0);
        consensus.finalizeRound(roundId); // approved (2/3)

        uint256 bondBefore1 = consensus.getVerifier(va1).bond;
        uint256 openerBefore = trader.balance;

        // Trade realized as a LOSS -> approvers (v1,v2) were wrong, rejector (v3) correct.
        vm.prank(trader);
        uint256 totalSlashed = consensus.settleRound(roundId, false, "ipfs://outcome");

        uint256 expectedSlashEach = (bondBefore1 * SLASH_BPS) / 10000;
        assertEq(consensus.getVerifier(va1).bond, bondBefore1 - expectedSlashEach);
        assertEq(consensus.getVerifier(va2).bond, bondBefore1 - expectedSlashEach);
        // v3 was correct -> bond untouched
        assertEq(consensus.getVerifier(va3).bond, MIN_BOND);
        assertEq(totalSlashed, expectedSlashEach * 2);
        assertEq(trader.balance, openerBefore + totalSlashed);

        // Reputation: v1 & v2 negative, v3 positive. 3 feedbacks total.
        assertEq(reputation.count(), 3);
        // Verify accuracy counters
        assertEq(consensus.getVerifier(va1).wrongVotes, 1);
        assertEq(consensus.getVerifier(va3).correctVotes, 1);

        VerifierConsensus.Round memory r = consensus.getRound(roundId);
        assertEq(uint8(r.status), uint8(VerifierConsensus.RoundStatus.Settled));
    }

    function test_SettleSlashesRejectors_OnWinningTrade() public {
        uint256 roundId = _openRound();
        _castVote(vk1, roundId, VID1, true, 0);
        _castVote(vk2, roundId, VID2, true, 0);
        _castVote(vk3, roundId, VID3, false, 0);
        consensus.finalizeRound(roundId);

        // Trade realized as a WIN -> approvers correct, rejector(v3) wrong.
        vm.prank(trader);
        uint256 totalSlashed = consensus.settleRound(roundId, true, "ipfs://outcome");

        uint256 expectedSlash = (MIN_BOND * SLASH_BPS) / 10000;
        assertEq(consensus.getVerifier(va3).bond, MIN_BOND - expectedSlash);
        assertEq(consensus.getVerifier(va1).bond, MIN_BOND); // correct
        assertEq(totalSlashed, expectedSlash);
        assertEq(consensus.getVerifier(va3).wrongVotes, 1);
        assertEq(consensus.getVerifier(va1).correctVotes, 1);

        // Find v3's negative feedback among the records.
        bool foundNeg;
        for (uint256 i = 0; i < reputation.count(); i++) {
            if (reputation.agentAt(i) == VID3) {
                assertEq(reputation.valueAt(i), int128(-100));
                assertEq(reputation.tagAt(i), "verifierAccuracy");
                foundNeg = true;
            }
        }
        assertTrue(foundNeg);
    }

    function test_RevertWhen_SettleNotOpener() public {
        uint256 roundId = _openRound();
        _castVote(vk1, roundId, VID1, true, 0);
        _castVote(vk2, roundId, VID2, true, 0);
        consensus.finalizeRound(roundId);
        vm.prank(va1);
        vm.expectRevert();
        consensus.settleRound(roundId, true, "ipfs://x");
    }

    function test_RevertWhen_SettleBeforeFinalize() public {
        uint256 roundId = _openRound();
        _castVote(vk1, roundId, VID1, true, 0);
        vm.prank(trader);
        vm.expectRevert();
        consensus.settleRound(roundId, true, "ipfs://x");
    }

    function test_RevertWhen_DoubleSettle() public {
        uint256 roundId = _openRound();
        _castVote(vk1, roundId, VID1, true, 0);
        _castVote(vk2, roundId, VID2, true, 0);
        consensus.finalizeRound(roundId);
        vm.prank(trader);
        consensus.settleRound(roundId, true, "ipfs://x");
        vm.prank(trader);
        vm.expectRevert();
        consensus.settleRound(roundId, true, "ipfs://x");
    }

    // -------------------------------------------------------------------------
    // Withdraw + topUp
    // -------------------------------------------------------------------------

    function test_TopUpAndWithdraw() public {
        vm.prank(va1);
        consensus.topUp{value: 0.005 ether}();
        assertEq(consensus.getVerifier(va1).bond, MIN_BOND + 0.005 ether);

        uint256 balBefore = va1.balance;
        vm.prank(va1);
        consensus.withdraw();
        assertEq(va1.balance, balBefore + MIN_BOND + 0.005 ether);
        assertFalse(consensus.getVerifier(va1).active);
    }

    // ---- helper ----
    function _castVote(
        uint256 key,
        uint256 roundId,
        uint256 agentId,
        bool approve,
        uint64 nonce
    ) internal {
        (VerifierConsensus.VerifierVote memory vote, bytes memory sig) =
            _signVote(key, roundId, agentId, COMMIT_HASH, approve, nonce);
        consensus.submitVote(vote, sig);
    }
}
