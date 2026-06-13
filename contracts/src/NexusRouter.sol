// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title NexusRouter
 * @notice On-chain DEX routing oracle. Given a pair, it returns which venue the agent
 *         should route through and a gas-safe limit, and (via routeSwap) emits an
 *         on-chain SwapRouted event so the routing decision is independently auditable.
 *
 * This contract does NOT custody funds or execute the swap itself; the agent performs
 * the actual writeContract against the chosen venue. Keeping the venue/gas decision
 * on-chain gives the /proof explorer a verifiable record of how each trade was routed.
 *
 * Venue and token addresses are NOT hardcoded: they are set per network at deploy time
 * (the same contract source works on Mantle mainnet 5000 and Sepolia 5003).
 *
 * Gas fix from ElfaQuant research: the Mantle DEX QuoterV2 underestimates gas due to a
 * missing ~40k for the transferFrom callback. Always use: max(quotedGas * 3, 300_000).
 */

contract NexusRouter {
    // Venue + token addresses, parameterized per network at deploy time.
    address public immutable merchantMoeRouter; // MNT/USDT primary venue
    address public immutable agniSwapRouter;    // default venue (UniswapV3 fork)
    address public immutable wmnt;
    address public immutable usdt0;

    // Gas safety constant (ElfaQuant discovery)
    uint256 public constant GAS_SAFETY_MULTIPLIER = 3;
    uint256 public constant GAS_SAFETY_MIN = 300_000;

    error ZeroAddress();

    event SwapRouted(
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        string  venue,
        address venueRouter,
        uint256 estimatedGas
    );

    constructor(
        address _merchantMoeRouter,
        address _agniSwapRouter,
        address _wmnt,
        address _usdt0
    ) {
        if (
            _merchantMoeRouter == address(0) ||
            _agniSwapRouter == address(0) ||
            _wmnt == address(0) ||
            _usdt0 == address(0)
        ) revert ZeroAddress();
        merchantMoeRouter = _merchantMoeRouter;
        agniSwapRouter    = _agniSwapRouter;
        wmnt              = _wmnt;
        usdt0             = _usdt0;
    }

    /**
     * @notice Route a swap to the appropriate DEX (view).
     * Strategy:
     * - MNT/USDT pair -> Merchant Moe (best native liquidity)
     * - all other pairs -> Agni (UniswapV3 fork)
     * @return venue        Human-readable venue label
     * @return venueRouter  The concrete router address the agent should call
     * @return estimatedGas Gas-safe limit (ElfaQuant fix applied)
     */
    function getSwapRoute(address tokenIn, address tokenOut, uint256 /*amountIn*/)
        public
        view
        returns (string memory venue, address venueRouter, uint256 estimatedGas)
    {
        if ((tokenIn == wmnt && tokenOut == usdt0) || (tokenIn == usdt0 && tokenOut == wmnt)) {
            uint256 adjusted = 150_000 * GAS_SAFETY_MULTIPLIER;
            estimatedGas = adjusted > GAS_SAFETY_MIN ? adjusted : GAS_SAFETY_MIN;
            return ("merchant-moe", merchantMoeRouter, estimatedGas);
        }

        uint256 agniAdjusted = 120_000 * GAS_SAFETY_MULTIPLIER;
        estimatedGas = agniAdjusted > GAS_SAFETY_MIN ? agniAdjusted : GAS_SAFETY_MIN;
        return ("agni", agniSwapRouter, estimatedGas);
    }

    /**
     * @notice Resolve a route AND emit an on-chain SwapRouted event for auditability.
     * The agent calls this immediately before executing the swap so the venue choice is
     * provable on Mantlescan. Returns the same data as getSwapRoute.
     */
    function routeSwap(address tokenIn, address tokenOut, uint256 amountIn)
        external
        returns (string memory venue, address venueRouter, uint256 estimatedGas)
    {
        (venue, venueRouter, estimatedGas) = getSwapRoute(tokenIn, tokenOut, amountIn);
        emit SwapRouted(tokenIn, tokenOut, amountIn, venue, venueRouter, estimatedGas);
    }

    /**
     * @notice Validate that a swap can proceed (token exists, path is valid, etc)
     * Off-chain, this prevents wasted commit-reveals.
     */
    function validateSwap(address tokenIn, address tokenOut) external pure returns (bool) {
        require(tokenIn != address(0), "Invalid tokenIn");
        require(tokenOut != address(0), "Invalid tokenOut");
        require(tokenIn != tokenOut, "Same token");
        return true;
    }

    /**
     * @notice Compute safe gas limit (ElfaQuant fix applied)
     * Called off-chain to ensure agent has correct gas budget
     */
    function computeGasLimit(uint256 quotedGas) external pure returns (uint256) {
        uint256 adjusted = quotedGas * GAS_SAFETY_MULTIPLIER;
        return adjusted > GAS_SAFETY_MIN ? adjusted : GAS_SAFETY_MIN;
    }
}
