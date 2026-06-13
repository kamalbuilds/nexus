/**
 * NEXUS DEX Execution Layer
 *
 * Routes swaps to:
 *   - Agni SwapRouter (0x319B69888b0d11cEC22caA5034e25FfFBDc88421) for large-cap pairs
 *   - Merchant Moe LB Router (0x013e138EF6008ae5FDFDE29700e3f2Bc61d21E3a) for MNT/USDT
 *
 * Gas fix from ElfaQuant research:
 *   Fluxion QuoterV2 underestimates gas by ~40k due to transferFrom callback.
 *   Always use: max(quotedGas * 3, 300_000)
 *
 * Token addresses (Mantle Mainnet):
 *   WMNT:  0x78c1b0C915c4FAA5FffA6CAbf0219DA63d7f4cb8
 *   USDT0: 0x779Ded0c9e1022225f8E0630b35a9b54bE713736
 */

import {
  parseAbi,
  parseUnits,
  formatUnits,
  type Address,
  type Hash,
  type WalletClient,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { config } from "../config.js";
import { getPublicClient, getAgentWalletClient, mantleSepolia } from "../contracts/index.js";
import type { SwapParams, SwapResult } from "../types/index.js";

// Minimal Agni SwapRouter ABI (UniswapV2-compatible on Mantle)
const AGNI_ROUTER_ABI = parseAbi([
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) external returns (uint256[] memory amounts)",
  "function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory amounts)",
]);

// ERC-20 ABI for approval
const ERC20_ABI = parseAbi([
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function allowance(address owner, address spender) external view returns (uint256)",
  "function balanceOf(address account) external view returns (uint256)",
  "function decimals() external view returns (uint8)",
]);

// Merchant Moe LB Router V2.1 ABI (minimal)
const MERCHANT_MOE_ROUTER_ABI = parseAbi([
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, tuple(uint256[] pairBinSteps, uint8[] versions, address[] tokenPath) calldata path, address to, uint256 deadline) external returns (uint256 amountOut)",
  "function getSwapOut(address lbPair, uint128 amountIn, bool swapForY) external view returns (uint128 amountInLeft, uint128 amountOut, uint256 fee)",
]);

/**
 * Select the best DEX router for a given token pair.
 * Strategy:
 *   - MNT/USDT -> Merchant Moe LB Router (best liquidity for native MNT pair)
 *   - Other pairs -> Agni SwapRouter
 */
function selectRouter(tokenIn: Address, tokenOut: Address): "agni" | "merchant-moe" {
  const wmnt = config.dex.wmnt.toLowerCase();
  const usdt0 = config.dex.usdt0.toLowerCase();
  const inLower = tokenIn.toLowerCase();
  const outLower = tokenOut.toLowerCase();

  if (
    (inLower === wmnt && outLower === usdt0) ||
    (inLower === usdt0 && outLower === wmnt)
  ) {
    return "merchant-moe";
  }

  return "agni";
}

/**
 * Apply ElfaQuant gas fix: max(quotedGas * 3, 300_000)
 */
function applyGasFix(quotedGas: bigint): bigint {
  const multiplied = quotedGas * BigInt(config.dex.gasMultiplier);
  return multiplied > config.dex.gasMinimum ? multiplied : config.dex.gasMinimum;
}

/**
 * Ensure the agent wallet has approved the router to spend tokenIn.
 * Approves MAX_UINT256 to avoid repeated approvals.
 */
async function ensureApproval(
  tokenAddress: Address,
  routerAddress: Address,
  requiredAmount: bigint,
  walletClient: WalletClient,
  publicClient: PublicClient,
  account: ReturnType<typeof privateKeyToAccount>
): Promise<void> {
  const allowance = await publicClient.readContract({
    address: tokenAddress,
    abi: ERC20_ABI,
    functionName: "allowance",
    args: [account.address, routerAddress],
  }) as bigint;

  if (allowance >= requiredAmount) return;

  console.log(`[DEX] Approving ${routerAddress} to spend ${tokenAddress}...`);

  const approveTx = await walletClient.writeContract({
    account,
    chain: mantleSepolia,
    address: tokenAddress,
    abi: ERC20_ABI,
    functionName: "approve",
    args: [routerAddress, BigInt("0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff")],
  });

  await publicClient.waitForTransactionReceipt({ hash: approveTx });
  console.log(`[DEX] Approval confirmed: ${approveTx}`);
}

/**
 * Get a quote for a swap via Agni.
 * Returns estimated amountOut.
 */
async function getAgniQuote(
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
  publicClient: PublicClient
): Promise<bigint> {
  try {
    const amounts = await publicClient.readContract({
      address: config.dex.agniSwapRouter as Address,
      abi: AGNI_ROUTER_ABI,
      functionName: "getAmountsOut",
      args: [amountIn, [tokenIn, tokenOut]],
    }) as bigint[];

    return amounts[amounts.length - 1] ?? 0n;
  } catch (error) {
    console.error("[DEX] Agni quote error:", (error as Error).message);
    return 0n;
  }
}

/**
 * Execute a swap via Agni SwapRouter.
 */
async function executeAgniSwap(params: SwapParams): Promise<SwapResult> {
  const publicClient = getPublicClient();
  const walletClient = getAgentWalletClient();
  const account = privateKeyToAccount(config.wallets.agentPrivateKey());

  // Get quote for amountOutMin
  const quotedOut = await getAgniQuote(
    params.tokenIn,
    params.tokenOut,
    params.amountIn,
    publicClient
  );

  let amountOutMin = params.amountOutMin;
  if (quotedOut > 0n && params.amountOutMin === 0n) {
    // Apply slippage to quoted amount
    amountOutMin = (quotedOut * BigInt(10_000 - params.slippageBps)) / 10_000n;
  }

  console.log(
    `[DEX/Agni] Swap ${params.amountIn} ${params.tokenIn} -> ${params.tokenOut} ` +
    `min out: ${amountOutMin} deadline: ${params.deadline}`
  );

  await ensureApproval(
    params.tokenIn,
    config.dex.agniSwapRouter as Address,
    params.amountIn,
    walletClient,
    publicClient,
    account
  );

  // Estimate gas and apply ElfaQuant gas fix
  let gasLimit: bigint;
  try {
    const estimatedGas = await publicClient.estimateContractGas({
      address: config.dex.agniSwapRouter as Address,
      abi: AGNI_ROUTER_ABI,
      functionName: "swapExactTokensForTokens",
      args: [
        params.amountIn,
        amountOutMin,
        [params.tokenIn, params.tokenOut],
        params.recipient,
        params.deadline,
      ],
      account: account.address,
    });
    gasLimit = applyGasFix(estimatedGas);
  } catch {
    gasLimit = config.dex.gasMinimum;
  }

  const txHash = await walletClient.writeContract({
    account,
    chain: mantleSepolia,
    address: config.dex.agniSwapRouter as Address,
    abi: AGNI_ROUTER_ABI,
    functionName: "swapExactTokensForTokens",
    args: [
      params.amountIn,
      amountOutMin,
      [params.tokenIn, params.tokenOut],
      params.recipient,
      params.deadline,
    ],
    gas: gasLimit,
  });

  console.log(`[DEX/Agni] Swap tx submitted: ${txHash}`);

  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });

  // Extract amountOut from transfer logs
  // The last Transfer event to `recipient` is the output amount
  let amountOut = amountOutMin;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() === params.tokenOut.toLowerCase()) {
      // Transfer(from, to, amount) -- topics[2] is `to`
      if (log.topics.length >= 3 && log.data && log.data !== "0x") {
        const toAddr = `0x${log.topics[2]?.slice(-40)}`;
        if (toAddr.toLowerCase() === params.recipient.toLowerCase()) {
          amountOut = BigInt(log.data);
        }
      }
    }
  }

  console.log(`[DEX/Agni] Swap confirmed. amountOut=${amountOut} gasUsed=${receipt.gasUsed}`);

  return {
    txHash,
    amountIn: params.amountIn,
    amountOut,
    router: "agni",
    gasUsed: receipt.gasUsed,
  };
}

/**
 * Execute a swap via Merchant Moe LB Router.
 * Optimized for MNT/USDT pair with best native liquidity.
 */
async function executeMerchantMoeSwap(params: SwapParams): Promise<SwapResult> {
  const publicClient = getPublicClient();
  const walletClient = getAgentWalletClient();
  const account = privateKeyToAccount(config.wallets.agentPrivateKey());
  const routerAddress = config.dex.merchantMoeLbRouter as Address;

  // LB path structure for Merchant Moe V2.1
  // binStep=25 is standard for MNT/USDT pair on Merchant Moe
  const lbPath = {
    pairBinSteps: [25n],
    versions: [2],       // V2.1 = version 2
    tokenPath: [params.tokenIn, params.tokenOut],
  };

  console.log(
    `[DEX/MerchantMoe] Swap ${params.amountIn} ${params.tokenIn} -> ${params.tokenOut} ` +
    `min out: ${params.amountOutMin}`
  );

  await ensureApproval(
    params.tokenIn,
    routerAddress,
    params.amountIn,
    walletClient,
    publicClient,
    account
  );

  let gasLimit: bigint;
  try {
    const estimatedGas = await publicClient.estimateContractGas({
      address: routerAddress,
      abi: MERCHANT_MOE_ROUTER_ABI,
      functionName: "swapExactTokensForTokens",
      args: [params.amountIn, params.amountOutMin, lbPath, params.recipient, params.deadline],
      account: account.address,
    });
    gasLimit = applyGasFix(estimatedGas);
  } catch {
    gasLimit = config.dex.gasMinimum;
  }

  const txHash = await walletClient.writeContract({
    account,
    chain: mantleSepolia,
    address: routerAddress,
    abi: MERCHANT_MOE_ROUTER_ABI,
    functionName: "swapExactTokensForTokens",
    args: [params.amountIn, params.amountOutMin, lbPath, params.recipient, params.deadline],
    gas: gasLimit,
  });

  console.log(`[DEX/MerchantMoe] Swap tx submitted: ${txHash}`);

  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });

  // Extract amountOut from Transfer events
  let amountOut = params.amountOutMin;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() === params.tokenOut.toLowerCase()) {
      if (log.topics.length >= 3 && log.data && log.data !== "0x") {
        const toAddr = `0x${log.topics[2]?.slice(-40)}`;
        if (toAddr.toLowerCase() === params.recipient.toLowerCase()) {
          amountOut = BigInt(log.data);
        }
      }
    }
  }

  console.log(`[DEX/MerchantMoe] Swap confirmed. amountOut=${amountOut} gasUsed=${receipt.gasUsed}`);

  return {
    txHash,
    amountIn: params.amountIn,
    amountOut,
    router: "merchant-moe",
    gasUsed: receipt.gasUsed,
  };
}

/**
 * Execute a swap, automatically routing to the best DEX.
 * Handles ERC-20 approval, gas estimation, and receipt parsing.
 */
export async function executeSwap(params: SwapParams): Promise<SwapResult> {
  const router = selectRouter(params.tokenIn, params.tokenOut);

  console.log(`[DEX] Routing ${params.tokenIn} -> ${params.tokenOut} via ${router}`);

  if (router === "merchant-moe") {
    return executeMerchantMoeSwap(params);
  }

  return executeAgniSwap(params);
}

/**
 * Get the current token balance for the agent wallet.
 */
export async function getTokenBalance(tokenAddress: Address): Promise<bigint> {
  const publicClient = getPublicClient();
  const agentAddress = privateKeyToAccount(config.wallets.agentPrivateKey()).address;

  const balance = await publicClient.readContract({
    address: tokenAddress,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [agentAddress],
  }) as bigint;

  return balance;
}

/**
 * Get token decimals.
 */
export async function getTokenDecimals(tokenAddress: Address): Promise<number> {
  const publicClient = getPublicClient();
  const decimals = await publicClient.readContract({
    address: tokenAddress,
    abi: ERC20_ABI,
    functionName: "decimals",
  }) as number;
  return decimals;
}

/**
 * Helper: scale USD amount to token units based on decimals and price.
 * amountUsd: plain dollar amount (e.g., 50 for $50)
 * tokenDecimals: e.g., 18 for WMNT
 * tokenPriceUsd: current price in USD
 */
export function usdToTokenAmount(
  amountUsd: number,
  tokenDecimals: number,
  tokenPriceUsd: number
): bigint {
  if (tokenPriceUsd <= 0) throw new Error("Invalid token price");
  const tokenAmount = amountUsd / tokenPriceUsd;
  return parseUnits(tokenAmount.toFixed(tokenDecimals), tokenDecimals);
}

/**
 * Compute realized PnL in basis points from swap result.
 * pnlBps = ((amountOut / amountIn) - 1) * 10000
 * For simplicity, uses the token ratio (pre-fee pricing assumed captured in amountOut).
 */
export function computePnlBps(amountIn: bigint, amountOut: bigint): number {
  if (amountIn === 0n) return 0;
  const ratio = Number(amountOut) / Number(amountIn);
  return Math.round((ratio - 1) * 10_000);
}

// Re-export formatUnits for convenience
export { formatUnits };
