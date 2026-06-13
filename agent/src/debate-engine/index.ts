/**
 * NEXUS Debate Engine
 *
 * Multi-agent debate architecture (adapted from TauricResearch/TradingAgents, Apache-2.0):
 *   Bull Analyst  -> builds bullish thesis from fused signal
 *   Bear Analyst  -> builds bearish thesis from fused signal
 *   Referee       -> synthesizes debate into conviction score 0-100
 *
 * Uses OpenRouter for all LLM calls (model-agnostic).
 * Hard timeout: 45 seconds per debate cycle.
 * Debate transcript hash anchored in NexusDecisionLog commit.
 */

import OpenAI from "openai";
import { createHash } from "node:crypto";
import { config } from "../config.js";
import type { FusedSignal, DebateRound, DebateResult } from "../types/index.js";
import { encodeHex } from "../utils/encoding.js";

interface RefereeOutput {
  conviction: number;
  direction: "BULLISH" | "BEARISH" | "NEUTRAL";
  reasoning: string;
}

export class DebateEngine {
  private client: OpenAI;
  private transcript: DebateRound[] = [];

  constructor() {
    this.client = new OpenAI({
      apiKey: config.openrouter.apiKey(),
      baseURL: config.openrouter.baseUrl,
      defaultHeaders: {
        "HTTP-Referer": config.openrouter.siteUrl,
        "X-Title": config.openrouter.siteName,
      },
    });
  }

  private formatSignalContext(signal: FusedSignal): string {
    const lines: string[] = [
      `=== NEXUS Multi-Oracle Signal Report ===`,
      `Fused Direction: ${signal.direction}`,
      `Fused Strength: ${signal.strength.toFixed(1)}/100`,
      `Timestamp: ${new Date(signal.timestamp).toISOString()}`,
      ``,
      `--- Oracle Breakdown ---`,
    ];

    if (signal.alloraSignal) {
      lines.push(
        `Allora ML Inference (weight ${(signal.weights.allora * 100).toFixed(0)}%):`,
        `  Direction: ${signal.alloraSignal.direction}`,
        `  Confidence: ${signal.alloraSignal.confidence.toFixed(1)}%`,
        `  Normalized Value: ${signal.alloraSignal.value.toFixed(4)}`,
      );
    } else {
      lines.push(`Allora ML Inference: UNAVAILABLE`);
    }

    if (signal.nansenSignal) {
      lines.push(
        `Nansen Smart Money Netflow (weight ${(signal.weights.nansen * 100).toFixed(0)}%):`,
        `  Direction: ${signal.nansenSignal.direction}`,
        `  Confidence: ${signal.nansenSignal.confidence.toFixed(1)}%`,
        `  Flow Signal: ${signal.nansenSignal.value > 0.5 ? "Net inflow" : "Net outflow"}`,
      );
    } else {
      lines.push(`Nansen Smart Money: UNAVAILABLE`);
    }

    if (signal.elfaSignal) {
      lines.push(
        `Elfa AI Sentiment (weight ${(signal.weights.elfa * 100).toFixed(0)}%):`,
        `  Direction: ${signal.elfaSignal.direction}`,
        `  Confidence: ${signal.elfaSignal.confidence.toFixed(1)}%`,
        `  Social Sentiment: ${signal.elfaSignal.value > 0.5 ? "Positive" : "Negative"}`,
      );
    } else {
      lines.push(`Elfa AI Sentiment: UNAVAILABLE`);
    }

    if (signal.bybitSignal) {
      lines.push(
        `Bybit Market Data (validation):`,
        `  Direction: ${signal.bybitSignal.direction}`,
        `  Technical Confidence: ${signal.bybitSignal.confidence.toFixed(1)}%`,
      );
    }

    lines.push(``, `Market: MNT/USDT on Mantle chain`);
    return lines.join("\n");
  }

  /**
   * Bull Analyst: Constructs the most compelling bullish argument.
   */
  private async bullAnalyst(signal: FusedSignal): Promise<string> {
    const signalContext = this.formatSignalContext(signal);

    const completion = await this.client.chat.completions.create({
      model: config.openrouter.models.analyst,
      max_tokens: 500,
      messages: [
        {
          role: "system",
          content: config.debate.bullSystemPrompt,
        },
        {
          role: "user",
          content: `${signalContext}\n\nConstruct your bullish case for a MNT/USDT long position:`,
        },
      ],
    });

    const text = completion.choices[0]?.message?.content ?? "";
    if (!text) throw new Error("[DebateEngine] Bull analyst returned empty response");
    return text;
  }

  /**
   * Bear Analyst: Constructs the most compelling bearish argument.
   */
  private async bearAnalyst(signal: FusedSignal): Promise<string> {
    const signalContext = this.formatSignalContext(signal);

    const completion = await this.client.chat.completions.create({
      model: config.openrouter.models.analyst,
      max_tokens: 500,
      messages: [
        {
          role: "system",
          content: config.debate.bearSystemPrompt,
        },
        {
          role: "user",
          content: `${signalContext}\n\nConstruct your bearish case against a MNT/USDT long position:`,
        },
      ],
    });

    const text = completion.choices[0]?.message?.content ?? "";
    if (!text) throw new Error("[DebateEngine] Bear analyst returned empty response");
    return text;
  }

  /**
   * Referee: Synthesizes the bull/bear debate into a conviction score.
   * Uses a more capable model (claude-sonnet-4) for nuanced synthesis.
   */
  private async refereeAgent(
    bullCase: string,
    bearCase: string,
    signal: FusedSignal
  ): Promise<RefereeOutput> {
    const debateContext = [
      `=== BULL ANALYST CASE ===`,
      bullCase,
      ``,
      `=== BEAR ANALYST CASE ===`,
      bearCase,
      ``,
      `=== SIGNAL CONTEXT ===`,
      `Fused Direction: ${signal.direction}`,
      `Fused Strength: ${signal.strength.toFixed(1)}/100`,
      `Active Sources: ${[
        signal.alloraSignal ? "Allora" : null,
        signal.nansenSignal ? "Nansen" : null,
        signal.elfaSignal ? "Elfa" : null,
      ].filter(Boolean).join(", ")}`,
    ].join("\n");

    const completion = await this.client.chat.completions.create({
      model: config.openrouter.models.referee,
      max_tokens: 400,
      messages: [
        {
          role: "system",
          content: config.debate.refereeSystemPrompt,
        },
        {
          role: "user",
          content: `${debateContext}\n\nSynthesize the debate and provide your verdict as JSON:`,
        },
      ],
      response_format: { type: "json_object" },
    });

    const responseText = completion.choices[0]?.message?.content ?? "{}";

    let parsed: Partial<RefereeOutput> = {};
    try {
      // Extract JSON even if model wraps it in markdown
      const jsonMatch = responseText.match(/\{[\s\S]*\}/);
      parsed = jsonMatch ? (JSON.parse(jsonMatch[0]) as Partial<RefereeOutput>) : {};
    } catch {
      console.error("[DebateEngine] Failed to parse referee JSON:", responseText.slice(0, 200));
      parsed = {};
    }

    const conviction = Math.min(Math.max(Number(parsed.conviction ?? 50), 0), 100);
    const dir = String(parsed.direction ?? "NEUTRAL").toUpperCase();
    const direction: "BULLISH" | "BEARISH" | "NEUTRAL" =
      dir === "BULLISH" ? "BULLISH" : dir === "BEARISH" ? "BEARISH" : "NEUTRAL";

    return {
      conviction,
      direction,
      reasoning: String(parsed.reasoning ?? "No reasoning provided"),
    };
  }

  /**
   * Compute a deterministic hash of the debate transcript for on-chain anchoring.
   * The hash anchors the debate to the NexusDecisionLog commit pre-execution.
   */
  private computeTranscriptHash(): `0x${string}` {
    const transcriptJson = JSON.stringify(this.transcript);
    const hash = createHash("sha256").update(transcriptJson, "utf8").digest();
    return encodeHex(hash);
  }

  /**
   * Run a complete bull/bear/referee debate cycle.
   * Hard timeout: 45 seconds. On timeout, returns last cached conviction.
   */
  async runDebate(signal: FusedSignal): Promise<DebateResult> {
    this.transcript = [];

    const timeoutMs = config.debate.timeoutSeconds * 1_000;

    const debatePromise = this.executeDebate(signal);
    const timeoutPromise = new Promise<DebateResult>((_, reject) =>
      setTimeout(() => reject(new Error("Debate timeout")), timeoutMs)
    );

    try {
      return await Promise.race([debatePromise, timeoutPromise]);
    } catch (error) {
      if ((error as Error).message === "Debate timeout") {
        console.warn(`[DebateEngine] Timeout after ${config.debate.timeoutSeconds}s - using neutral conviction`);
        // Return a conservative neutral result on timeout (do not trade)
        return {
          conviction: 0,
          direction: "NEUTRAL",
          transcript: [
            {
              role: "referee",
              message: "Debate timed out - conservative neutral conviction assigned",
              conviction: 0,
              timestamp: Date.now(),
            },
          ],
          transcriptHash: encodeHex(Buffer.from("timeout")),
          timestamp: Date.now(),
        };
      }
      throw error;
    }
  }

  private async executeDebate(signal: FusedSignal): Promise<DebateResult> {
    console.log("[DebateEngine] Starting bull/bear debate for", signal.direction, "signal...");

    // Run bull and bear analysts in parallel
    const [bullMessage, bearMessage] = await Promise.all([
      this.bullAnalyst(signal),
      this.bearAnalyst(signal),
    ]);

    this.transcript.push({
      role: "bull",
      message: bullMessage,
      timestamp: Date.now(),
    });

    this.transcript.push({
      role: "bear",
      message: bearMessage,
      timestamp: Date.now(),
    });

    console.log("[DebateEngine] Bull/Bear arguments complete. Running referee synthesis...");

    const refereeOutput = await this.refereeAgent(bullMessage, bearMessage, signal);

    this.transcript.push({
      role: "referee",
      message: refereeOutput.reasoning,
      conviction: refereeOutput.conviction,
      timestamp: Date.now(),
    });

    const transcriptHash = this.computeTranscriptHash();

    console.log(
      `[DebateEngine] Debate complete. Conviction: ${refereeOutput.conviction}/100 | Direction: ${refereeOutput.direction}`
    );
    console.log(`[DebateEngine] Transcript hash: ${transcriptHash}`);

    return {
      conviction: refereeOutput.conviction,
      direction: refereeOutput.direction,
      transcript: [...this.transcript],
      transcriptHash,
      timestamp: Date.now(),
    };
  }
}
