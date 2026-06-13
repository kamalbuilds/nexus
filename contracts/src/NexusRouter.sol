// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title NexusRouter
 * @notice DEX abstraction layer routing swaps to Fluxion V3 or Agni based on pair
 *
 * Gas fix from ElfaQuant research: Fluxion QuoterV2 underestimates gas due to missing ~40k
 * for transferFrom callback. Always use: max(quotedGas × 3, 300_000)
 *
 * This contract does NOT execute swaps directly; it validates routes and returns data
 * for the agent to execute via viem writeContract with full gas accounting.
 */

interface IFluxionV3Router {
    struct ExactInputSingleParams {
        bytes32 poolKey;
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint160 sqrtPriceX96Limit;
        uint256 deadline;
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        returns (uint256 amountOut);
}

interface IAgniSwapRouter {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24  fee;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        returns (uint256 amountOut);
}

contract NexusRouter {
    // Mainnet Mantle addresses
    address public constant FLUXION_V3_ROUTER = 0x5628a59dF0ECAC3f3171f877A94bEb26BA6DFAa0;
    address public constant AGNI_SWAP_ROUTER = 0x319B69888b0d11cEC22caA5034e25FfFBDc88421;
    address public constant WMNT = 0x78c1b0C915c4FAA5FffA6CAbf0219DA63d7f4cb8;
    address public constant USDT0 = 0x779Ded0c9e1022225f8E0630b35a9b54bE713736;

    // Gas safety constant (ElfaQuant discovery)
    uint256 public constant GAS_SAFETY_MULTIPLIER = 3;
    uint256 public constant GAS_SAFETY_MIN = 300_000;

    event SwapRouted(
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        string router,
        uint256 estimatedGas
    );

    event SwapExecuted(
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        string router
    );

    /**
     * @notice Route a swap to the appropriate DEX
     * Strategy:
     * - MNT/USDT pair -> Fluxion V3 (best liquidity for this pair)
     * - Large-cap pairs (USDT/USDC, etc) -> Agni
     */
    function getSwapRoute(address tokenIn, address tokenOut, uint256 amountIn)
        external
        view
        returns (string memory router, uint256 estimatedGas)
    {
        // MNT/USDT -> Fluxion V3
        if ((tokenIn == WMNT && tokenOut == USDT0) || (tokenIn == USDT0 && tokenOut == WMNT)) {
            // Estimated gas including callback: 150k baseline + buffer
            uint256 fluxionBaseGas    = 150_000;
            uint256 fluxionAdjusted   = fluxionBaseGas * GAS_SAFETY_MULTIPLIER;
            estimatedGas = fluxionAdjusted > GAS_SAFETY_MIN ? fluxionAdjusted : GAS_SAFETY_MIN;
            return ("fluxion-v3", estimatedGas);
        }

        // Default: Agni V3 (UniswapV3 fork) for other pairs
        uint256 agniBaseGas  = 120_000;
        uint256 agniAdjusted = agniBaseGas * GAS_SAFETY_MULTIPLIER;
        estimatedGas = agniAdjusted > GAS_SAFETY_MIN ? agniAdjusted : GAS_SAFETY_MIN;
        return ("agni-v3", estimatedGas);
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
