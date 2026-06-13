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
  bull_error: "Bull Analyst (Error)",
  bear_start: "Bear Analyst",
  bear: "Bear Analyst",
  bear_error: "Bear Analyst (Error)",
  referee_start: "Referee",
  referee: "Referee",
  referee_error: "Referee (Error)",
  done: "Complete",
  error: "Error",
};

const ROLE_COLORS: Record<string, string> = {
  system: "text-gray-400",
  bull_start: "text-emerald-400",
  bull: "text-emerald-400",
  bear_start: "text-red-400",
  bear: "text-red-400",
  referee_start: "text-violet-400",
  referee: "text-violet-400",
  done: "text-blue-400",
  error: "text-red-500",
  bull_error: "text-red-400",
  bear_error: "text-red-400",
  referee_error: "text-red-400",
};

const ROLE_BADGES: Record<string, React.ReactNode> = {
  system: <Badge variant="muted">Context</Badge>,
  bull_start: <Badge variant="success">Bull</Badge>,
  bull: <Badge variant="success">Bull</Badge>,
  bear_start: <Badge variant="danger">Bear</Badge>,
  bear: <Badge variant="danger">Bear</Badge>,
  referee_start: <Badge variant="default">Referee</Badge>,
  referee: <Badge variant="default">Referee</Badge>,
  done: <Badge variant="success">Done</Badge>,
  error: <Badge variant="danger">Error</Badge>,
};

export default function DebatePage() {
  const [messages, setMessages] = useState<DebateMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conviction, setConviction] = useState<number | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const hasApiKey = true; // Server-side check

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

            // Extract conviction from referee content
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

  return (
    <div className="max-w-4xl mx-auto px-6 py-8">
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-100">Live Debate Stream</h1>
          <p className="text-sm text-gray-500 mt-1">
            Bull Analyst vs Bear Analyst — Referee synthesizes conviction score via OpenRouter
          </p>
        </div>
        <div className="flex items-center gap-3">
          {conviction !== null && (
            <div className="text-center">
              <p className="text-xs text-gray-500">Conviction</p>
              <p
                className={`font-mono text-2xl font-bold ${
                  conviction >= 65
                    ? "text-emerald-400"
                    : conviction >= 40
                    ? "text-yellow-400"
                    : "text-red-400"
                }`}
              >
                {conviction}/100
              </p>
            </div>
          )}
          <Button
            onClick={startDebate}
            loading={streaming}
            disabled={streaming}
          >
            {streaming ? "Debating..." : "Start New Debate"}
          </Button>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 bg-red-900/20 border border-red-800/40 rounded-xl">
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>Debate Transcript</CardTitle>
            {streaming && (
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span className="text-xs text-emerald-400">Live</span>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {messages.length === 0 && !streaming && (
            <div className="px-6 py-12 text-center">
              <p className="text-gray-500 text-sm mb-1">No debate running</p>
              <p className="text-xs text-gray-600">
                Click "Start New Debate" to trigger a Bull vs Bear analysis using live market signals
              </p>
            </div>
          )}

          <div className="divide-y divide-white/5">
            {messages
              .filter((m) => m.role !== "done")
              .map((msg, i) => {
                const isLoading =
                  msg.role.endsWith("_start") &&
                  i === messages.length - 1 &&
                  streaming;

                if (msg.role === "system") {
                  return (
                    <div key={i} className="px-6 py-4 bg-gray-900/40">
                      <div className="flex items-center gap-2 mb-2">
                        <Badge variant="muted">Market Context</Badge>
                        <span className="text-xs text-gray-600">
                          {new Date(msg.ts).toLocaleTimeString()}
                        </span>
                      </div>
                      <pre className="text-xs text-gray-400 whitespace-pre-wrap font-mono leading-5">
                        {msg.content}
                      </pre>
                    </div>
                  );
                }

                return (
                  <div key={i} className="px-6 py-4">
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-2">
                        {ROLE_BADGES[msg.role] ?? <Badge variant="muted">{msg.role}</Badge>}
                        <span className={`text-xs font-medium ${ROLE_COLORS[msg.role] ?? "text-gray-400"}`}>
                          {ROLE_LABELS[msg.role] ?? msg.role}
                        </span>
                        {msg.model && (
                          <span className="text-xs text-gray-600 font-mono">{msg.model}</span>
                        )}
                      </div>
                      <span className="text-xs text-gray-600">
                        {new Date(msg.ts).toLocaleTimeString()}
                      </span>
                    </div>

                    {isLoading ? (
                      <div className="flex items-center gap-2 text-xs text-gray-500">
                        <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                        </svg>
                        {msg.content}
                      </div>
                    ) : (
                      <p className={`text-sm leading-relaxed whitespace-pre-wrap ${ROLE_COLORS[msg.role] ?? "text-gray-300"}`}>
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
        <div className="mt-4 p-3 bg-gray-900/40 border border-white/5 rounded-xl text-xs text-gray-500">
          <p>
            This debate transcript will be hashed and anchored in{" "}
            <code className="font-mono bg-gray-800 px-1 rounded">TradeIntent.debateTranscriptHash</code>{" "}
            before execution, proving the AI reasoning preceded the trade decision.
          </p>
        </div>
      )}
    </div>
  );
}
