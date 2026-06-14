/**
 * GET /api/debate?stream=1 — streams a multi-agent debate transcript using
 * Server-Sent Events. Bull and Bear analysts debate the current fused signal,
 * Referee synthesizes conviction score.
 *
 * Uses OpenRouter (model-agnostic, OPENROUTER_API_KEY).
 * Default models: Bull/Bear = meta-llama/llama-3.3-70b-instruct:free, Referee = meta-llama/llama-3.3-70b-instruct:free
 */

import { NextRequest, NextResponse } from "next/server";

const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY ?? "";

const BULL_MODEL = process.env.DEBATE_BULL_MODEL ?? "meta-llama/llama-3.3-70b-instruct:free";
const BEAR_MODEL = process.env.DEBATE_BEAR_MODEL ?? "meta-llama/llama-3.3-70b-instruct:free";
const REFEREE_MODEL = process.env.DEBATE_REFEREE_MODEL ?? "meta-llama/llama-3.3-70b-instruct:free";

async function callLLM(
  model: string,
  systemPrompt: string,
  userPrompt: string,
  streaming = false
): Promise<Response> {
  return fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://nexus.mantle.xyz",
      "X-Title": "NEXUS Trading Agent",
    },
    body: JSON.stringify({
      model,
      stream: streaming,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      max_tokens: 500,
      temperature: 0.4,
    }),
    signal: AbortSignal.timeout(45_000),
  });
}

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!OPENROUTER_API_KEY) {
    return NextResponse.json({ error: "OPENROUTER_API_KEY not configured" }, { status: 503 });
  }

  // Fetch current signals to ground the debate
  const signalsUrl = new URL("/api/signals", req.url);
  const signalsRes = await fetch(signalsUrl.toString());
  const signals = signalsRes.ok ? await signalsRes.json() : null;

  const alloraDirection = signals?.allora?.direction ?? "neutral";
  const btcInference = signals?.allora?.btcInference;
  const nansenFlow = signals?.nansen?.netFlow24h;
  const elfaNarrative = signals?.elfa?.topNarrative ?? "no dominant narrative";
  const mevStress = signals?.mevShield?.mevStress ?? false;

  const marketContext = `
Current market signals:
- Allora price inference direction: ${alloraDirection.toUpperCase()}${btcInference !== null ? ` (normalized: ${btcInference.toFixed(4)})` : ""}
- Nansen smart money netflow (Mantle, 24h): ${nansenFlow !== null ? `$${nansenFlow.toLocaleString()}` : "unavailable"}
- Elfa trending narrative: "${elfaNarrative}"
- Silicon DNA MEV stress: ${mevStress ? "HIGH (arb_revert_ratio > 72.1%)" : "NORMAL"}
`.trim();

  const bullSystem = `You are the Bull Analyst in a quantitative trading debate for NEXUS, a verifiable multi-oracle trading agent on Mantle.
Your role: argue FOR executing a LONG position based on the signal data. Be specific, cite the signals, give concrete reasoning.
Limit to 150 words. End with "Bull conviction: XX/100".`;

  const bearSystem = `You are the Bear Analyst in a quantitative trading debate for NEXUS, a verifiable multi-oracle trading agent on Mantle.
Your role: argue AGAINST executing a long position — highlight risk factors, unfavorable signals, and market hazards.
Limit to 150 words. End with "Bear concern level: XX/100".`;

  const refereeSystem = `You are the Referee Agent in the NEXUS multi-agent trading debate.
You synthesize a Bull Analyst and Bear Analyst debate into a final conviction score.
Output format (strictly):
CONVICTION: [0-100]
ACTION: [EXECUTE_LONG | EXECUTE_SHORT | HOLD]
REASON: [1-2 sentences]
SIGNAL_ATTRIBUTION: Allora [X]% | Nansen [Y]% | Elfa [Z]% (sum = 100)`;

  const useStreaming = req.nextUrl.searchParams.get("stream") === "1";

  if (useStreaming) {
    // SSE streaming
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        function send(data: string) {
          controller.enqueue(encoder.encode(`data: ${data}\n\n`));
        }

        try {
          send(JSON.stringify({ role: "system", content: marketContext, ts: Date.now() }));

          // Bull analyst — capture text at outer scope so referee can use it
          send(JSON.stringify({ role: "bull_start", content: "Bull Analyst deliberating...", ts: Date.now() }));
          const bullRes = await callLLM(BULL_MODEL, bullSystem, marketContext, false);
          let capturedBullText = "Bull case unavailable";
          if (bullRes.ok) {
            const bullData = await bullRes.json();
            capturedBullText = bullData.choices?.[0]?.message?.content ?? "";
            send(JSON.stringify({ role: "bull", content: capturedBullText, model: BULL_MODEL, ts: Date.now() }));
          } else {
            send(JSON.stringify({ role: "bull_error", content: `Bull analyst error: ${bullRes.status}`, ts: Date.now() }));
          }

          // Bear analyst
          send(JSON.stringify({ role: "bear_start", content: "Bear Analyst deliberating...", ts: Date.now() }));
          const bearRes = await callLLM(BEAR_MODEL, bearSystem, marketContext, false);
          if (bearRes.ok) {
            const bearData = await bearRes.json();
            const bearText = bearData.choices?.[0]?.message?.content ?? "";
            send(JSON.stringify({ role: "bear", content: bearText, model: BEAR_MODEL, ts: Date.now() }));

            // Referee uses capturedBullText (the real bull case) and bearText
            send(JSON.stringify({ role: "referee_start", content: "Referee synthesizing...", ts: Date.now() }));
            const refereePrompt = `Market context:\n${marketContext}\n\nBull Analyst:\n${capturedBullText}\n\nBear Analyst:\n${bearText}\n\nSynthesize the above debate into a final conviction.`;
            const refRes = await callLLM(REFEREE_MODEL, refereeSystem, refereePrompt, false);
            if (refRes.ok) {
              const refData = await refRes.json();
              const refText = refData.choices?.[0]?.message?.content ?? "";
              send(JSON.stringify({ role: "referee", content: refText, model: REFEREE_MODEL, ts: Date.now() }));
            } else {
              send(JSON.stringify({ role: "referee_error", content: `Referee error: ${refRes.status}`, ts: Date.now() }));
            }
          }

          send(JSON.stringify({ role: "done", ts: Date.now() }));
        } catch (err) {
          console.error("[debate] stream error:", err);
          send(JSON.stringify({ role: "error", content: err instanceof Error ? err.message : "Unknown error", ts: Date.now() }));
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  }

  // Non-streaming: return full debate synchronously
  try {
    const [bullRes, bearRes] = await Promise.all([
      callLLM(BULL_MODEL, bullSystem, marketContext),
      callLLM(BEAR_MODEL, bearSystem, marketContext),
    ]);

    const bullData = bullRes.ok ? await bullRes.json() : null;
    const bearData = bearRes.ok ? await bearRes.json() : null;
    const bullText = bullData?.choices?.[0]?.message?.content ?? "Bull analyst unavailable";
    const bearText = bearData?.choices?.[0]?.message?.content ?? "Bear analyst unavailable";

    const refereePrompt = `Market context:\n${marketContext}\n\nBull Analyst:\n${bullText}\n\nBear Analyst:\n${bearText}\n\nSynthesize the above debate into a final conviction.`;
    const refRes = await callLLM(REFEREE_MODEL, refereeSystem, refereePrompt);
    const refData = refRes.ok ? await refRes.json() : null;
    const refereeText = refData?.choices?.[0]?.message?.content ?? "Referee unavailable";

    // Parse conviction score from referee output
    const convictionMatch = refereeText.match(/CONVICTION:\s*(\d+)/);
    const conviction = convictionMatch ? parseInt(convictionMatch[1], 10) : null;

    return NextResponse.json({
      marketContext,
      bull: { content: bullText, model: BULL_MODEL },
      bear: { content: bearText, model: BEAR_MODEL },
      referee: { content: refereeText, model: REFEREE_MODEL },
      conviction,
      signals,
      completedAt: Date.now(),
    });
  } catch (err) {
    console.error("[debate] non-stream error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Debate failed" },
      { status: 500 }
    );
  }
}
