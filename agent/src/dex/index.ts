/**
 * NEXUS DEX Execution Layer
 *
 * Routes swaps to:
 *   - Agni SwapRouter (0x319B69888b0d11cEC22caA5034e25FfFBDc88421) for large-cap pairs
 *   - Merchant Moe LB Router (0x013e138EF6008ae5FDFDE29700e3f2Bc61d21E3a) for MNT/USDT
 *
 * Gas fix from ElfaQuant research:
 *   The Mantle DEX QuoterV2 underestimates gas by ~40k due to the transferFrom callback.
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
import { getPublicClient, getAgentWalletClient, activeChain } from "../contracts/index.js";
import type { SwapParams, SwapResult } from "../types/index.js";

// Agni SwapRouter ABI — UniswapV3 ISwapRouter (Agni is a UniswapV3 fork on Mantle)
// Router: 0x319B69888b0d11cEC22caA5034e25FfFBDc88421
const AGNI_ROUTER_ABI = parseAbi([
  // UniswapV3 ISwapRouter.exactInputSingle
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) external payable returns (uint256 amountOut)",
  // V3 quoting — non-view on V3 quoters due to gas simulation; use simulateContract
  "function quoteExactInputSingle(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint160 sqrtPriceLimitX96) external returns (uint256 amountOut)",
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

// NexusRouter routing-oracle ABI — routeSwap emits an on-chain SwapRouted event so the
// agent's venue choice for each trade is independently auditable on Mantlescan.
const NEXUS_ROUTER_ABI = parseAbi([
  "function routeSwap(address tokenIn, address tokenOut, uint256 amountIn) external returns (string venue, address venueRouter, uint256 estimatedGas)",
]);

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/**
 * Emit an on-chain SwapRouted record via NexusRouter before executing a swap, so the venue
 * decision is provable on Mantlescan (this is what the /proof explorer surfaces). No-op when
 * NexusRouter is not configured. Non-fatal: a routing-log failure must not block the swap.
 */
async function routeSwapOnChain(
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint
): Promise<void> {
  const routerAddr = config.contracts.nexusRouter;
  if (!routerAddr || routerAddr.toLowerCase() === ZERO_ADDRESS) return;

  try {
    const walletClient = getAgentWalletClient();
    const publicClient = getPublicClient();
    const account = privateKeyToAccount(config.wallets.agentPrivateKey());
    const hash = await walletClient.writeContract({
      account,
      chain: activeChain,
      address: routerAddr as Address,
      abi: NEXUS_ROUTER_ABI,
      functionName: "routeSwap",
      args: [tokenIn, tokenOut, amountIn],
    });
    await publicClient.waitForTransactionReceipt({ hash });
    console.log(`[DEX/NexusRouter] SwapRouted recorded on-chain: ${hash}`);
  } catch (err) {
    console.warn(
      "[DEX/NexusRouter] routeSwap log failed (non-fatal):",
      (err as Error).message
    );
  }
}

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
    chain: activeChain,
    address: tokenAddress,
    abi: ERC20_ABI,
    functionName: "approve",
    args: [routerAddress, BigInt("0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff")],
  });

  await publicClient.waitForTransactionReceipt({ hash: approveTx });
  console.log(`[DEX] Approval confirmed: ${approveTx}`);
}

/**
 * Get a quote for a swap via Agni (UniswapV3 fork).
 *
 * The V3 Quoter is a separate contract from the Router and quoteExactInputSingle
 * is non-view (requires gas simulation). For simplicity, we estimate amountOutMin
 * as amountIn * 0.97 (3% slippage) when no explicit minimum is provided.
 * For production use, deploy a dedicated Quoter call via publicClient.simulateContract.
 */
async function getAgniQuote(
  _tokenIn: Address,
  _tokenOut: Address,
  amountIn: bigint,
  _publicClient: PublicClient
): Promise<bigint> {
  // V3 quoter is non-view; apply 3% conservative slippage estimate.
  // Callers may override amountOutMin explicitly via SwapParams.amountOutMin.
  return (amountIn * 97n) / 100n;
}

/**
 * Determine the Agni V3 fee tier for a given pair.
 * WMNT/USDT0: 500 bps (0.05%) — tightest spread for the primary pair.
 * All other pairs: 3000 bps (0.3%) — standard V3 tier.
 */
function getAgniFeeTier(tokenIn: Address, tokenOut: Address): number {
  const wmnt = config.dex.wmnt.toLowerCase();
  const usdt0 = config.dex.usdt0.toLowerCase();
  const inLower = tokenIn.toLowerCase();
  const outLower = tokenOut.toLowerCase();

  if (
    (inLower === wmnt && outLower === usdt0) ||
    (inLower === usdt0 && outLower === wmnt)
  ) {
    return 500; // 0.05% — primary MNT/USDT pair
  }

  return 3000; // 0.3% — standard V3 tier
}

/**
 * Execute a swap via Agni SwapRouter (UniswapV3 ISwapRouter.exactInputSingle).
 * Fee tier is selected automatically: 500 bps for WMNT/USDT0, 3000 bps otherwise.
 */
async function executeAgniSwap(params: SwapParams): Promise<SwapResult> {
  const publicClient = getPublicClient();
  const walletClient = getAgentWalletClient();
  const account = privateKeyToAccount(config.wallets.agentPrivateKey());

  // Determine amountOutMin: use provided value or fall back to 3% slippage estimate
  const quotedOut = await getAgniQuote(
    params.tokenIn,
    params.tokenOut,
    params.amountIn,
    publicClient
  );

  let amountOutMin = params.amountOutMin;
  if (params.amountOutMin === 0n) {
    // Apply caller's slippage to the 3% estimate baseline
    amountOutMin = (quotedOut * BigInt(10_000 - params.slippageBps)) / 10_000n;
  }

  const fee = getAgniFeeTier(params.tokenIn, params.tokenOut);

  const exactInputParams = {
    tokenIn: params.tokenIn,
    tokenOut: params.tokenOut,
    fee,
    recipient: params.recipient,
    deadline: params.deadline,
    amountIn: params.amountIn,
    amountOutMinimum: amountOutMin,
    sqrtPriceLimitX96: 0n,  // no price limit — let pool route freely
  } as const;

  console.log(
    `[DEX/Agni-V3] exactInputSingle ${params.amountIn} ${params.tokenIn} -> ${params.tokenOut} ` +
    `fee=${fee} minOut=${amountOutMin} deadline=${params.deadline}`
  );

  // Approval goes to the AGNI_SWAP_ROUTER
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
      functionName: "exactInputSingle",
      args: [exactInputParams],
      account: account.address,
    });
    gasLimit = applyGasFix(estimatedGas);
  } catch {
    gasLimit = config.dex.gasMinimum;
  }

  const txHash = await walletClient.writeContract({
    account,
    chain: activeChain,
    address: config.dex.agniSwapRouter as Address,
    abi: AGNI_ROUTER_ABI,
    functionName: "exactInputSingle",
    args: [exactInputParams],
    gas: gasLimit,
  });

  console.log(`[DEX/Agni-V3] Swap tx submitted: ${txHash}`);

  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });

  // Extract amountOut from Transfer events — last Transfer to recipient is the output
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

  console.log(`[DEX/Agni-V3] Swap confirmed. amountOut=${amountOut} gasUsed=${receipt.gasUsed}`);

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
    chain: activeChain,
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

  // Record the venue decision on-chain (NexusRouter.SwapRouted) so the /proof explorer can
  // independently verify how this trade was routed. No-op when NexusRouter is undeployed.
  await routeSwapOnChain(params.tokenIn, params.tokenOut, params.amountIn);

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
 * Compute realized PnL in basis points from a round-trip entry/exit, decimals-normalized.
 *
 * PnL is only meaningful across a CLOSED position: enter (USD spent) then exit (USD
 * received). Comparing the raw token amounts of a single cross-decimal leg (e.g. 18-dec
 * WMNT in vs 6-dec USDT0 out) produces a ~-99,999,999 bps garbage number; that is exactly
 * the bug this replaces.
 *
 * @param entryValueUsd USD value committed when the position opened
 * @param exitValueUsd  USD value realized when the position closed
 * @returns pnlBps = (exitValueUsd - entryValueUsd) / entryValueUsd * 10000
 */
export function computePnlBps(entryValueUsd: number, exitValueUsd: number): number {
  if (!(entryValueUsd > 0) || !Number.isFinite(exitValueUsd)) return 0;
  return Math.round(((exitValueUsd - entryValueUsd) / entryValueUsd) * 10_000);
}

/**
 * Convert a raw on-chain token amount to a USD value using its decimals and unit price.
 * Used to normalize entry/exit legs to comparable USD before computing PnL.
 */
export function tokenAmountToUsd(amount: bigint, decimals: number, priceUsd: number): number {
  return Number(formatUnits(amount, decimals)) * priceUsd;
}

// Re-export formatUnits for convenience
export { formatUnits };
