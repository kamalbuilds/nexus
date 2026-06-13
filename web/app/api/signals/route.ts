/**
 * GET /api/signals — returns current signal state from all three oracles
 * and MEV shield status. All real API calls, no mocks.
 *
 * Oracle sources:
 *   - Allora: price inference for BTC/ETH
 *   - Nansen: smart money netflow on Mantle chain
 *   - Elfa: trending narratives / sentiment
 *   - Silicon DNA: MEV circuit breaker
 */

import { NextResponse } from "next/server";

const ALLORA_API_KEY = process.env.ALLORA_API_KEY ?? "";
const NANSEN_API_KEY = process.env.NANSEN_API_KEY ?? "";
const ELFA_API_KEY = process.env.ELFA_API_KEY ?? "";

export const dynamic = "force-dynamic";
export const revalidate = 0;

async function fetchAlloraSignal(): Promise<{
  btcInference: number | null;
  ethInference: number | null;
  direction: "bullish" | "bearish" | "neutral";
  raw: unknown;
}> {
  if (!ALLORA_API_KEY) {
    return { btcInference: null, ethInference: null, direction: "neutral", raw: null };
  }

  const [btcRes, ethRes] = await Promise.allSettled([
    fetch(
      "https://allora-api.testnet.allora.network/emissions/v7/network/inference/1",
      {
        headers: {
          "x-api-key": ALLORA_API_KEY,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(8_000),
      }
    ),
    fetch(
      "https://allora-api.testnet.allora.network/emissions/v7/network/inference/3",
      {
        headers: {
          "x-api-key": ALLORA_API_KEY,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(8_000),
      }
    ),
  ]);

  let btcInference: number | null = null;
  let ethInference: number | null = null;
  let btcRaw: unknown = null;
  let ethRaw: unknown = null;

  if (btcRes.status === "fulfilled" && btcRes.value.ok) {
    const data = await btcRes.value.json();
    btcRaw = data;
    const norm = data?.inference_data?.network_inference_normalized;
    if (typeof norm === "number") btcInference = norm;
  }

  if (ethRes.status === "fulfilled" && ethRes.value.ok) {
    const data = await ethRes.value.json();
    ethRaw = data;
    const norm = data?.inference_data?.network_inference_normalized;
    if (typeof norm === "number") ethInference = norm;
  }

  const avgInference =
    btcInference !== null && ethInference !== null
      ? (btcInference + ethInference) / 2
      : btcInference ?? ethInference;

  const direction =
    avgInference === null ? "neutral" : avgInference > 0.05 ? "bullish" : avgInference < -0.05 ? "bearish" : "neutral";

  return { btcInference, ethInference, direction, raw: { btc: btcRaw, eth: ethRaw } };
}

async function fetchNansenSignal(): Promise<{
  netFlow24h: number | null;
  smartMoneyBuying: boolean;
  raw: unknown;
}> {
  if (!NANSEN_API_KEY) {
    return { netFlow24h: null, smartMoneyBuying: false, raw: null };
  }

  try {
    const res = await fetch("https://api.nansen.ai/api/v1/smart-money/netflow", {
      method: "POST",
      headers: {
        apikey: NANSEN_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        chains: ["mantle"],
        filters: {
          include_smart_money_labels: ["Fund", "Smart Trader", "30D Smart Trader"],
        },
        order_by: [{ field: "net_flow_24h_usd", direction: "DESC" }],
        pagination: { page: 1, per_page: 20 },
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      console.error("[signals/nansen] HTTP error:", res.status);
      return { netFlow24h: null, smartMoneyBuying: false, raw: null };
    }

    const data = await res.json();
    const items = data?.data ?? [];
    const totalNetFlow = items.reduce(
      (acc: number, item: { net_flow_24h_usd?: number }) =>
        acc + (item.net_flow_24h_usd ?? 0),
      0
    );

    return {
      netFlow24h: totalNetFlow,
      smartMoneyBuying: totalNetFlow > 0,
      raw: data,
    };
  } catch (err) {
    console.error("[signals/nansen] fetch failed:", err);
    return { netFlow24h: null, smartMoneyBuying: false, raw: null };
  }
}

async function fetchElfaSignal(): Promise<{
  topNarrative: string | null;
  sentiment: "positive" | "negative" | "neutral";
  raw: unknown;
}> {
  if (!ELFA_API_KEY) {
    return { topNarrative: null, sentiment: "neutral", raw: null };
  }

  try {
    const res = await fetch(
      "https://api.elfa.ai/v2/data/trending-narratives?timeWindow=4h",
      {
        headers: { "x-elfa-api-key": ELFA_API_KEY },
        signal: AbortSignal.timeout(8_000),
      }
    );

    if (!res.ok) {
      console.error("[signals/elfa] HTTP error:", res.status);
      return { topNarrative: null, sentiment: "neutral", raw: null };
    }

    const data = await res.json();
    const narratives = data?.data ?? [];
    const top = narratives[0];

    return {
      topNarrative: top?.narrative ?? null,
      sentiment: top?.sentiment ?? "neutral",
      raw: data,
    };
  } catch (err) {
    console.error("[signals/elfa] fetch failed:", err);
    return { topNarrative: null, sentiment: "neutral", raw: null };
  }
}

async function fetchMevShield(): Promise<{
  arbRevertRatio: number | null;
  mevStress: boolean;
  raw: unknown;
}> {
  try {
    const res = await fetch("https://rtt.phoenix-ai.work/api/public-feed", {
      signal: AbortSignal.timeout(6_000),
    });

    if (!res.ok) {
      // If feed is unreachable, default to mevStress=false per risk mitigation plan
      console.error("[signals/siliconDNA] HTTP error:", res.status);
      return { arbRevertRatio: null, mevStress: false, raw: null };
    }

    const data = await res.json();
    const ratio = data?.arb_revert_ratio ?? null;

    return {
      arbRevertRatio: typeof ratio === "number" ? ratio : null,
      mevStress: typeof ratio === "number" ? ratio > 0.721 : false,
      raw: data,
    };
  } catch (err) {
    // If feed is down, default to mevStress=false (logged, trading permitted)
    console.error("[signals/siliconDNA] fetch failed — defaulting to mevStress=false:", err);
    return { arbRevertRatio: null, mevStress: false, raw: null };
  }
}

export async function GET() {
  const [allora, nansen, elfa, mev] = await Promise.allSettled([
    fetchAlloraSignal(),
    fetchNansenSignal(),
    fetchElfaSignal(),
    fetchMevShield(),
  ]);

  const alloraData =
    allora.status === "fulfilled" ? allora.value : { btcInference: null, ethInference: null, direction: "neutral", raw: null };
  const nansenData =
    nansen.status === "fulfilled" ? nansen.value : { netFlow24h: null, smartMoneyBuying: false, raw: null };
  const elfaData =
    elfa.status === "fulfilled" ? elfa.value : { topNarrative: null, sentiment: "neutral", raw: null };
  const mevData =
    mev.status === "fulfilled" ? mev.value : { arbRevertRatio: null, mevStress: false, raw: null };

  return NextResponse.json({
    allora: alloraData,
    nansen: nansenData,
    elfa: elfaData,
    mevShield: mevData,
    fetchedAt: Date.now(),
  });
}
