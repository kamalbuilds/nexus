/**
 * NEXUS Signal Fusion Engine
 *
 * Pulls live signals from:
 *   - Allora Network: ML ensemble price inference (BTC/ETH topics 1 & 3)
 *   - Nansen: Smart-money wallet netflow on Mantle chain
 *   - Elfa AI: Trending crypto narratives + social sentiment
 *   - Bybit V5: OHLC/kline market data as fallback/validation signal
 *   - Silicon DNA: MEV circuit breaker (arb_revert_ratio > 72.1%)
 *
 * Attribution-weighted fusion: each source carries a dynamic weight that
 * can be updated on-chain via NexusWeightOracle based on recent accuracy.
 */

import { config } from "../config.js";
import type {
  FusedSignal,
  SignalData,
  MevStressStatus,
  AlloraInference,
} from "../types/index.js";

// Nansen response cache (5 min TTL to respect rate limits)
let nansenCache: { data: SignalData; expiresAt: number } | null = null;

export class SignalFusionEngine {
  // Dynamic weights (normalized fractions, sum = 1.0)
  // These mirror the on-chain NexusWeightOracle and update post-trade
  private alloraWeight = 0.40;
  private nansenWeight = 0.35;
  private elfaWeight = 0.25;

  /**
   * Load weights from on-chain NexusWeightOracle if available.
   * Falls back to defaults if oracle not deployed or weights are 0.
   */
  setWeightsFromOnChain(alloraFraction: number, nansenFraction: number, elfaFraction: number): void {
    const total = alloraFraction + nansenFraction + elfaFraction;
    if (total === 0) return;
    this.alloraWeight = alloraFraction / total;
    this.nansenWeight = nansenFraction / total;
    this.elfaWeight = elfaFraction / total;
  }

  /**
   * Fetch Allora Network ML inference for BTC (topic 1) and ETH (topic 3).
   * Returns the normalized inference value (0-1) and confidence.
   *
   * API: GET /v2/price-inference/{token}/{timeframe}
   */
  async getAlloraSignal(): Promise<SignalData | null> {
    const apiKey = config.signals.allora.apiKey();
    try {
      // Fetch BTC 8h inference (topic 1)
      const btcResponse = await fetch(
        `${config.signals.allora.baseUrl}/v2/price-inference/BTC/8h`,
        {
          headers: {
            "x-api-key": apiKey,
            "Accept": "application/json",
          },
        }
      );

      if (!btcResponse.ok) {
        const errText = await btcResponse.text();
        console.error(`[Allora] BTC inference HTTP ${btcResponse.status}: ${errText}`);

        // Fallback to legacy topic-based endpoint
        const topicResponse = await fetch(
          `${config.signals.allora.baseUrl}/v1/predictions?topics=${config.signals.allora.topicIds.join(",")}`,
          {
            headers: {
              "Authorization": `Bearer ${apiKey}`,
              "Accept": "application/json",
            },
          }
        );

        if (!topicResponse.ok) {
          console.error(`[Allora] Topic inference HTTP ${topicResponse.status}`);
          return null;
        }

        const topicData = (await topicResponse.json()) as Record<string, unknown>;
        const normalizedValue: unknown = (topicData as Record<string, Record<string, unknown>>)
          ?.inference_data?.network_inference_normalized;

        if (typeof normalizedValue !== "number") {
          console.error("[Allora] Unexpected response structure:", JSON.stringify(topicData).slice(0, 200));
          return null;
        }

        return this.buildAlloraSignal(normalizedValue, topicData);
      }

      const btcData = (await btcResponse.json()) as {
        inference_data?: AlloraInference;
        data?: AlloraInference;
      };

      const inference: AlloraInference | undefined =
        btcData.inference_data ?? (btcData.data as AlloraInference | undefined);

      if (!inference?.network_inference_normalized) {
        console.error("[Allora] Missing network_inference_normalized in response");
        return null;
      }

      return this.buildAlloraSignal(inference.network_inference_normalized, btcData as Record<string, unknown>);
    } catch (error) {
      console.error("[Allora] Error fetching inference:", (error as Error).message);
      return null;
    }
  }

  private buildAlloraSignal(normalizedValue: number, rawData: Record<string, unknown>): SignalData {
    const direction: "BULLISH" | "BEARISH" | "NEUTRAL" =
      normalizedValue > 0.52 ? "BULLISH" : normalizedValue < 0.48 ? "BEARISH" : "NEUTRAL";
    const confidence = Math.min(Math.abs((normalizedValue - 0.5) * 200), 100);

    return {
      source: "allora",
      value: normalizedValue,
      direction,
      confidence,
      timestamp: Date.now(),
      rawData,
    };
  }

  /**
   * Fetch Nansen smart-money netflow on Mantle chain.
   * Looks for net buying/selling pressure from Fund, Smart Trader labels.
   * Results cached 5 min to respect rate limits (20 req/sec max).
   *
   * API: POST /api/v1/smart-money/netflow
   */
  async getNansenSignal(): Promise<SignalData | null> {
    // Check cache first
    if (nansenCache && Date.now() < nansenCache.expiresAt) {
      console.log("[Nansen] Using cached signal (TTL active)");
      return nansenCache.data;
    }

    const apiKey = config.signals.nansen.apiKey();
    try {
      const response = await fetch(`${config.signals.nansen.baseUrl}/api/v1/smart-money/netflow`, {
        method: "POST",
        headers: {
          "apikey": apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          chains: config.signals.nansen.chains,
          filters: {
            include_smart_money_labels: ["Fund", "Smart Trader", "30D Smart Trader"],
          },
          order_by: [{ field: "net_flow_24h_usd", direction: "DESC" }],
          pagination: { page: 1, per_page: 20 },
        }),
      });

      if (!response.ok) {
        const errText = await response.text();
        console.error(`[Nansen] HTTP ${response.status}: ${errText}`);
        return null;
      }

      const data = (await response.json()) as {
        data?: Array<{
          net_flow_24h_usd?: number;
          net_flow_7d_usd?: number;
          token_symbol?: string;
        }>;
      };

      const items = data.data ?? [];
      let totalNetFlow24h = 0;
      let totalNetFlow7d = 0;

      for (const item of items) {
        if (typeof item.net_flow_24h_usd === "number") {
          totalNetFlow24h += item.net_flow_24h_usd;
        }
        if (typeof item.net_flow_7d_usd === "number") {
          totalNetFlow7d += item.net_flow_7d_usd;
        }
      }

      // 7d provides trend context at 10% weight
      const alignedFlow = totalNetFlow24h + totalNetFlow7d * 0.1;
      const direction: "BULLISH" | "BEARISH" | "NEUTRAL" =
        alignedFlow > 1000 ? "BULLISH" : alignedFlow < -1000 ? "BEARISH" : "NEUTRAL";

      // Normalize: $100k in flow = 100 confidence
      const confidence = Math.min(Math.abs(alignedFlow) / 1_000, 100);
      const value = direction === "BULLISH" ? 1 : direction === "BEARISH" ? 0 : 0.5;

      const signal: SignalData = {
        source: "nansen",
        value,
        direction,
        confidence,
        timestamp: Date.now(),
        rawData: data as Record<string, unknown>,
      };

      nansenCache = {
        data: signal,
        expiresAt: Date.now() + (config.signals.nansen.cacheTtlMs ?? 300_000),
      };

      return signal;
    } catch (error) {
      console.error("[Nansen] Error fetching netflow:", (error as Error).message);
      return null;
    }
  }

  /**
   * Fetch Elfa AI trending narratives + social sentiment for crypto.
   * Returns aggregated directional signal based on narrative sentiment.
   *
   * API: GET /v2/data/trending-narratives
   */
  async getElfaSignal(): Promise<SignalData | null> {
    const apiKey = config.signals.elfa.apiKey();
    try {
      const response = await fetch(
        `${config.signals.elfa.baseUrl}/v2/data/trending-narratives?timeWindow=${config.signals.elfa.timeWindow}`,
        {
          headers: {
            "x-elfa-api-key": apiKey,
            "Accept": "application/json",
          },
        }
      );

      if (!response.ok) {
        const errText = await response.text();
        console.error(`[Elfa] HTTP ${response.status}: ${errText}`);

        // Fallback: smart-mentions endpoint
        const mentionsResponse = await fetch(
          `${config.signals.elfa.baseUrl}/v1/mentions?ticker=MNT&limit=50`,
          {
            headers: {
              "x-elfa-api-key": apiKey,
              "Accept": "application/json",
            },
          }
        );

        if (!mentionsResponse.ok) {
          console.error(`[Elfa] Mentions fallback HTTP ${mentionsResponse.status}`);
          return null;
        }

        const mentionsData = (await mentionsResponse.json()) as {
          data?: Array<{ sentiment_score?: number }>;
        };

        const mentions = mentionsData.data ?? [];
        if (mentions.length === 0) return null;

        const avgSentiment =
          mentions.reduce((sum, m) => sum + (m.sentiment_score ?? 0), 0) / mentions.length;

        return this.buildElfaSignal(avgSentiment, mentionsData as Record<string, unknown>);
      }

      type ElfaNarrative = {
        sentiment?: number;
        sentiment_score?: number;
        trend_score?: number;
        mentions_24h?: number;
      };

      const data = (await response.json()) as {
        narratives?: ElfaNarrative[];
        data?: ElfaNarrative[];
      };

      const narratives = data.narratives ?? data.data ?? [];

      if (narratives.length === 0) {
        console.warn("[Elfa] No trending narratives returned");
        return null;
      }

      let weightedSentiment = 0;
      let totalWeight = 0;

      for (const n of narratives) {
        const sentiment = n.sentiment ?? n.sentiment_score ?? 0;
        const weight = n.trend_score ?? n.mentions_24h ?? 1;
        weightedSentiment += sentiment * weight;
        totalWeight += weight;
      }

      const avgSentiment = totalWeight > 0 ? weightedSentiment / totalWeight : 0;
      return this.buildElfaSignal(avgSentiment, data as Record<string, unknown>);
    } catch (error) {
      console.error("[Elfa] Error fetching narratives:", (error as Error).message);
      return null;
    }
  }

  private buildElfaSignal(avgSentiment: number, rawData: Record<string, unknown>): SignalData {
    const direction: "BULLISH" | "BEARISH" | "NEUTRAL" =
      avgSentiment > 0.1 ? "BULLISH" : avgSentiment < -0.1 ? "BEARISH" : "NEUTRAL";
    const confidence = Math.min(Math.abs(avgSentiment) * 100, 100);

    return {
      source: "elfa",
      value: Math.max(0, Math.min(1, (avgSentiment + 1) / 2)),
      direction,
      confidence,
      timestamp: Date.now(),
      rawData,
    };
  }

  /**
   * Fetch Bybit V5 OHLC kline data for MNTUSDT.
   * Used as fallback signal and price context for position sizing.
   * No authentication required for market data.
   *
   * API: GET /v5/market/kline
   */
  async getBybitSignal(): Promise<SignalData | null> {
    try {
      const params = new URLSearchParams({
        category: "spot",
        symbol: config.signals.bybit.symbol,
        interval: config.signals.bybit.klineInterval,
        limit: "24",
      });

      const response = await fetch(
        `${config.signals.bybit.baseUrl}/v5/market/kline?${params.toString()}`,
        {
          headers: { "Accept": "application/json" },
        }
      );

      if (!response.ok) {
        console.error(`[Bybit] HTTP ${response.status}`);
        return null;
      }

      const data = (await response.json()) as {
        retCode: number;
        retMsg: string;
        result?: { list?: string[][] };
      };

      if (data.retCode !== 0) {
        console.error(`[Bybit] API error: ${data.retMsg}`);
        return null;
      }

      const candles = data.result?.list ?? [];
      if (candles.length < 4) {
        console.warn("[Bybit] Insufficient kline data");
        return null;
      }

      // Candle format: [startTime, open, high, low, close, volume, turnover]
      // Bybit returns newest first
      const latestClose = parseFloat(candles[0][4]);
      const previousClose = parseFloat(candles[1][4]);

      if (isNaN(latestClose) || isNaN(previousClose) || previousClose === 0) {
        console.error("[Bybit] Invalid candle data");
        return null;
      }

      const closes = candles.map((c: string[]) => parseFloat(c[4])).filter((v: number) => !isNaN(v));
      const ema12 = computeEMA(closes, 12);
      const sma24 = closes.reduce((s: number, v: number) => s + v, 0) / closes.length;

      const trendSignal = ema12 > sma24 ? 1 : ema12 < sma24 ? -1 : 0;
      const pctChange = (latestClose - previousClose) / previousClose;
      const momentumSignal = pctChange > 0.005 ? 1 : pctChange < -0.005 ? -1 : 0;

      const combinedSignal = trendSignal * 0.6 + momentumSignal * 0.4;
      const direction: "BULLISH" | "BEARISH" | "NEUTRAL" =
        combinedSignal > 0.1 ? "BULLISH" : combinedSignal < -0.1 ? "BEARISH" : "NEUTRAL";
      const confidence = Math.min(Math.abs(combinedSignal) * 100, 100);

      return {
        source: "bybit",
        value: Math.max(0, Math.min(1, (combinedSignal + 1) / 2)),
        direction,
        confidence,
        timestamp: Date.now(),
        rawData: { list: candles.slice(0, 3), latestClose, ema12, sma24 } as Record<string, unknown>,
      };
    } catch (error) {
      console.error("[Bybit] Error fetching kline:", (error as Error).message);
      return null;
    }
  }

  /**
   * Fetch Silicon DNA MEV stress index from public feed.
   * Circuit breaker: if arb_revert_ratio > 72.1%, halt execution.
   * If feed is unreachable, fail-open (permit trading).
   */
  async getMevStressStatus(): Promise<MevStressStatus> {
    try {
      const response = await fetch(config.signals.siliconDna.feedUrl, {
        signal: AbortSignal.timeout(5_000),
      });

      if (!response.ok) {
        console.warn(`[SiliconDNA] Feed HTTP ${response.status} - defaulting to not-stressed`);
        return { arbRevertRatio: 0, isStressed: false, timestamp: Date.now() };
      }

      const data = (await response.json()) as {
        arb_revert_ratio?: number;
        arbRevertRatio?: number;
        metrics?: { arb_revert_ratio?: number };
      };

      const arbRevertRatio =
        data.arb_revert_ratio ??
        data.arbRevertRatio ??
        data.metrics?.arb_revert_ratio ??
        0;

      const isStressed = arbRevertRatio > config.signals.siliconDna.stressThreshold;

      if (isStressed) {
        console.warn(
          `[SiliconDNA] MEV STRESS: arb_revert_ratio=${arbRevertRatio.toFixed(3)} > ${config.signals.siliconDna.stressThreshold} - halting execution`
        );
      }

      return { arbRevertRatio, isStressed, timestamp: Date.now() };
    } catch (error) {
      console.warn("[SiliconDNA] Feed unreachable, defaulting to not-stressed:", (error as Error).message);
      return { arbRevertRatio: 0, isStressed: false, timestamp: Date.now() };
    }
  }

  /**
   * Fuse all signals into a single weighted directional signal.
   * Weight normalization handles missing sources gracefully.
   * Bybit serves as a minor validation/tiebreaker signal.
   */
  async fuseSignals(): Promise<FusedSignal> {
    console.log("[SignalFusion] Fetching all oracle signals in parallel...");

    const [alloraSignal, nansenSignal, elfaSignal, bybitSignal] = await Promise.all([
      this.getAlloraSignal(),
      this.getNansenSignal(),
      this.getElfaSignal(),
      this.getBybitSignal(),
    ]);

    const parts: string[] = [
      alloraSignal ? `Allora:${alloraSignal.direction}(${alloraSignal.confidence.toFixed(1)}%)` : "Allora:N/A",
      nansenSignal ? `Nansen:${nansenSignal.direction}(${nansenSignal.confidence.toFixed(1)}%)` : "Nansen:N/A",
      elfaSignal ? `Elfa:${elfaSignal.direction}(${elfaSignal.confidence.toFixed(1)}%)` : "Elfa:N/A",
      bybitSignal ? `Bybit:${bybitSignal.direction}(${bybitSignal.confidence.toFixed(1)}%)` : "Bybit:N/A",
    ];
    console.log("[SignalFusion] Raw:", parts.join(" | "));

    let effectiveAlloraW = alloraSignal ? this.alloraWeight : 0;
    let effectiveNansenW = nansenSignal ? this.nansenWeight : 0;
    let effectiveElfaW = elfaSignal ? this.elfaWeight : 0;

    const totalPrimary = effectiveAlloraW + effectiveNansenW + effectiveElfaW;

    if (totalPrimary === 0) {
      if (bybitSignal) {
        // All primary signals failed — use Bybit with full weight as fallback
        return {
          direction: bybitSignal.direction,
          strength: bybitSignal.confidence,
          alloraSignal: null,
          nansenSignal: null,
          elfaSignal: null,
          bybitSignal,
          weights: { allora: 0, nansen: 0, elfa: 0 },
          weightsBps: { allora: 0, nansen: 0, elfa: 0 },
          timestamp: Date.now(),
        };
      }
      // No signals at all
      return {
        direction: "NEUTRAL",
        strength: 0,
        alloraSignal: null,
        nansenSignal: null,
        elfaSignal: null,
        bybitSignal: null,
        weights: { allora: 0.33, nansen: 0.33, elfa: 0.34 },
        weightsBps: { allora: 3300, nansen: 3300, elfa: 3400 },
        timestamp: Date.now(),
      };
    }

    // Normalize to available sources
    effectiveAlloraW /= totalPrimary;
    effectiveNansenW /= totalPrimary;
    effectiveElfaW /= totalPrimary;

    const toScore = (s: SignalData | null): number => {
      if (!s) return 0;
      const sign = s.direction === "BULLISH" ? 1 : s.direction === "BEARISH" ? -1 : 0;
      return sign * (s.confidence / 100);
    };

    let fusedScore =
      toScore(alloraSignal) * effectiveAlloraW +
      toScore(nansenSignal) * effectiveNansenW +
      toScore(elfaSignal) * effectiveElfaW;

    // Bybit as 10% tiebreaker on top of primary signals
    if (bybitSignal) {
      fusedScore = fusedScore * 0.9 + toScore(bybitSignal) * 0.1;
    }

    const direction: "BULLISH" | "BEARISH" | "NEUTRAL" =
      fusedScore > 0.05 ? "BULLISH" : fusedScore < -0.05 ? "BEARISH" : "NEUTRAL";
    const strength = Math.min(Math.abs(fusedScore) * 100, 100);

    const allBps = Math.round(effectiveAlloraW * 10_000);
    const nansenBps = Math.round(effectiveNansenW * 10_000);
    const elfaBps = 10_000 - allBps - nansenBps;

    console.log(
      `[SignalFusion] Fused: ${direction} strength=${strength.toFixed(1)} ` +
      `(allora=${(effectiveAlloraW * 100).toFixed(0)}% nansen=${(effectiveNansenW * 100).toFixed(0)}% elfa=${(effectiveElfaW * 100).toFixed(0)}%)`
    );

    return {
      direction,
      strength,
      alloraSignal,
      nansenSignal,
      elfaSignal,
      bybitSignal,
      weights: {
        allora: effectiveAlloraW,
        nansen: effectiveNansenW,
        elfa: effectiveElfaW,
      },
      weightsBps: {
        allora: allBps,
        nansen: nansenBps,
        elfa: elfaBps,
      },
      timestamp: Date.now(),
    };
  }
}

/**
 * Compute EMA of a series (newest-first order from Bybit API).
 */
function computeEMA(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (period + 1);
  const reversed = [...values].reverse();
  let ema = reversed[0];
  for (let i = 1; i < Math.min(reversed.length, period * 3); i++) {
    ema = reversed[i] * k + ema * (1 - k);
  }
  return ema;
}
