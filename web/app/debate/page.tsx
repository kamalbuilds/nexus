"use client";

import { useState, useRef, useEffect } from "react";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type DebateMessage = {
  role: string;
  content: string;
  model?: string;
  ts: number;
};

const ROLE_LABELS: Record<string, string> = {
  system: "Market Context",
  bull_start: "Bull Analyst",
  bull: "Bull Analyst",
  bull_error: "Bull Analyst",
  bear_start: "Bear Analyst",
  bear: "Bear Analyst",
  bear_error: "Bear Analyst",
  referee_start: "Referee",
  referee: "Referee",
  referee_error: "Referee",
  done: "Complete",
  error: "Error",
};

const ROLE_COLORS: Record<string, string> = {
  system: "text-[#64748b]",
  bull_start: "text-emerald-400",
  bull: "text-emerald-400",
  bear_start: "text-red-400",
  bear: "text-red-400",
  referee_start: "text-amber-400",
  referee: "text-amber-400",
  done: "text-amber-500",
  error: "text-red-400",
  bull_error: "text-red-400",
  bear_error: "text-red-400",
  referee_error: "text-red-400",
};

function RoleBadge({ role }: { role: string }) {
  if (role.startsWith("bull")) return <Badge variant="success">Bull</Badge>;
  if (role.startsWith("bear")) return <Badge variant="danger">Bear</Badge>;
  if (role.startsWith("referee")) return <Badge variant="default">Referee</Badge>;
  if (role === "system") return <Badge variant="muted">Context</Badge>;
  if (role === "done") return <Badge variant="success">Done</Badge>;
  if (role === "error") return <Badge variant="danger">Error</Badge>;
  return <Badge variant="muted">{role}</Badge>;
}

export default function DebatePage() {
  const [messages, setMessages] = useState<DebateMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conviction, setConviction] = useState<number | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  function scrollToBottom() {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  async function startDebate() {
    setMessages([]);
    setConviction(null);
    setError(null);
    setStreaming(true);

    try {
      const res = await fetch("/api/debate?stream=1");
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const raw = line.slice(6).trim();
          if (!raw) continue;

          try {
            const msg: DebateMessage = JSON.parse(raw);
            setMessages((prev) => [...prev, msg]);

            if (msg.role === "referee" && msg.content) {
              const match = msg.content.match(/CONVICTION:\s*(\d+)/);
              if (match) setConviction(parseInt(match[1], 10));
            }
          } catch {
            // non-JSON SSE line, skip
          }
        }
      }
    } catch (err) {
      console.error("[debate] stream error:", err);
      setError(err instanceof Error ? err.message : "Stream failed");
    } finally {
      setStreaming(false);
    }
  }

  const convictionColor =
    conviction !== null
      ? conviction >= 65
        ? "text-amber-500"
        : conviction >= 40
        ? "text-amber-400"
        : "text-red-400"
      : "text-[#64748b]";

  return (
    <div className="max-w-4xl mx-auto px-6 py-10">
      <div className="mb-10 flex items-end justify-between">
        <div>
          <h1 className="text-6xl font-semibold tracking-tight text-[#e2e8f0] leading-none mb-3">
            Live Debate
          </h1>
          <p className="text-[#64748b] text-sm leading-relaxed">
            Bull Analyst vs Bear Analyst. Referee synthesizes a conviction score via OpenRouter.
            Transcript hash anchored to DecisionLog before execution.
          </p>
        </div>
        <div className="flex items-center gap-5 pb-1">
          {conviction !== null && (
            <div className="text-right">
              <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-0.5">
                Conviction
              </p>
              <p className={`font-mono text-2xl font-semibold tabular-nums ${convictionColor}`}>
                {conviction}<span className="text-[#334155] text-sm">/100</span>
              </p>
            </div>
          )}
          <Button
            onClick={startDebate}
            loading={streaming}
            disabled={streaming}
          >
            {streaming ? "Debating..." : "Start Debate"}
          </Button>
        </div>
      </div>

      {error && (
        <div className="mb-5 p-3 bg-red-950/20 border border-red-900/30 rounded-xl">
          <p className="text-[11px] font-mono text-red-400">{error}</p>
        </div>
      )}

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>Transcript</CardTitle>
            {streaming && (
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                <span className="text-[10px] font-mono text-amber-500">live</span>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {messages.length === 0 && !streaming && (
            <div className="px-5 py-14 text-center">
              <p className="text-[11px] font-mono text-[#64748b] mb-1">
                No debate running
              </p>
              <p className="text-[10px] font-mono text-[#334155]">
                Start a debate to trigger Bull vs Bear analysis using live market signals
              </p>
            </div>
          )}

          <div className="divide-y divide-[#1a2332]">
            {messages
              .filter((m) => m.role !== "done")
              .map((msg, i) => {
                const isLoading =
                  msg.role.endsWith("_start") &&
                  i === messages.length - 1 &&
                  streaming;

                if (msg.role === "system") {
                  return (
                    <div key={i} className="px-5 py-4 bg-[#070a0f]">
                      <div className="flex items-center gap-2 mb-2">
                        <Badge variant="muted">Context</Badge>
                        <span className="text-[10px] font-mono text-[#334155] tabular-nums">
                          {new Date(msg.ts).toLocaleTimeString("en-US", { hour12: false })}
                        </span>
                      </div>
                      <pre className="text-[10px] text-[#64748b] whitespace-pre-wrap font-mono leading-5">
                        {msg.content}
                      </pre>
                    </div>
                  );
                }

                return (
                  <div key={i} className="px-5 py-4">
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-2">
                        <RoleBadge role={msg.role} />
                        <span className={`text-[10px] font-mono font-medium ${ROLE_COLORS[msg.role] ?? "text-[#64748b]"}`}>
                          {ROLE_LABELS[msg.role] ?? msg.role}
                        </span>
                        {msg.model && (
                          <span className="text-[10px] font-mono text-[#334155]">{msg.model}</span>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-[#334155] tabular-nums">
                        {new Date(msg.ts).toLocaleTimeString("en-US", { hour12: false })}
                      </span>
                    </div>

                    {isLoading ? (
                      <div className="flex items-center gap-2 text-[11px] font-mono text-[#64748b]">
                        <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                        </svg>
                        {msg.content}
                      </div>
                    ) : (
                      <p className={`text-[12px] leading-relaxed whitespace-pre-wrap font-mono ${ROLE_COLORS[msg.role] ?? "text-[#94a3b8]"}`}>
                        {msg.content}
                      </p>
                    )}
                  </div>
                );
              })}
          </div>
          <div ref={bottomRef} />
        </CardContent>
      </Card>

      {messages.length > 0 && !streaming && (
        <div className="mt-4 p-3.5 bg-[#0d1117] border border-[#1a2332] rounded-xl">
          <p className="text-[10px] font-mono text-[#334155] leading-relaxed">
            Transcript is hashed and anchored in{" "}
            <code className="text-amber-500 bg-[#070a0f] px-1 py-0.5 rounded border border-[#1a2332]">
              TradeIntent.debateTranscriptHash
            </code>{" "}
            before execution, proving AI reasoning preceded the trade decision.
          </p>
        </div>
      )}
    </div>
  );
}
