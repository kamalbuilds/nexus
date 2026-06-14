"use client";

import { useDecisionFeed } from "@/lib/hooks/useDecisionFeed";
import { Card, CardHeader, CardTitle, CardContent } from "./ui/card";
import { Badge } from "./ui/badge";
import { formatBps, shortHex, formatTs, mantlescanTx, pnlColor } from "@/lib/utils";
import { NEXUS_AGENT_ID } from "@/lib/contracts";

export function DecisionFeed() {
  const { events, loading, error, lastFetched } = useDecisionFeed(
    NEXUS_AGENT_ID > 0n ? NEXUS_AGENT_ID : undefined
  );

  const hasContract = process.env.NEXT_PUBLIC_DECISION_LOG_ADDRESS;

  return (
    <Card className="h-full">
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle>Decision Feed</CardTitle>
          <div className="flex items-center gap-2">
            {loading && (
              <span className="text-[10px] font-mono text-[#334155] animate-pulse">syncing</span>
            )}
            {lastFetched > 0 && !loading && (
              <span className="text-[10px] font-mono text-[#334155] tabular-nums">
                {new Date(lastFetched).toLocaleTimeString("en-US", { hour12: false })}
              </span>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {!hasContract && (
          <div className="px-5 py-10 text-center">
            <p className="text-[11px] font-mono text-amber-500 mb-1">
              contracts not deployed
            </p>
            <p className="text-[10px] font-mono text-[#334155]">
              Set NEXT_PUBLIC_DECISION_LOG_ADDRESS after deploying to Mantle Sepolia
            </p>
          </div>
        )}
        {hasContract && error && (
          <div className="px-5 py-4">
            <p className="text-[11px] font-mono text-red-400">{error}</p>
          </div>
        )}
        {hasContract && !error && events.length === 0 && !loading && (
          <div className="px-5 py-10 text-center">
            <p className="text-[11px] font-mono text-[#64748b]">
              No decisions in recent blocks
            </p>
            <p className="text-[10px] font-mono text-[#334155] mt-1">
              Events appear once the agent starts committing
            </p>
          </div>
        )}
        <div className="divide-y divide-[#1a2332]">
          {events.map((event, i) => (
            <EventRow key={`${event.type}-${i}`} event={event} />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

type EventRowProps = {
  event: ReturnType<typeof useDecisionFeed>["events"][number];
};

function EventRow({ event }: EventRowProps) {
  if (event.type === "commit") {
    return (
      <div className="px-5 py-3 hover:bg-white/[0.02] transition-colors">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <Badge variant="muted">COMMIT</Badge>
              <span className="text-[10px] font-mono text-[#334155] tabular-nums">
                seq #{event.seq.toString()}
              </span>
            </div>
            <p className="text-[10px] font-mono text-[#64748b] truncate tabular-nums">
              {shortHex(event.commitHash)}
            </p>
            <p className="text-[10px] font-mono text-[#334155] mt-0.5">{formatTs(event.timestamp)}</p>
          </div>
          <a
            href={mantlescanTx(event.txHash)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[10px] font-mono text-amber-500 hover:text-amber-400 whitespace-nowrap transition-colors tabular-nums"
          >
            #{event.blockNumber.toString()}
          </a>
        </div>
      </div>
    );
  }

  if (event.type === "reveal") {
    const isPositive = event.realizedPnlBps >= 0n;
    return (
      <div className="px-5 py-3 hover:bg-white/[0.02] transition-colors">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <Badge variant={isPositive ? "success" : "danger"}>REVEAL</Badge>
              <span className="text-[10px] font-mono text-[#334155] tabular-nums">
                seq #{event.seq.toString()}
              </span>
            </div>
            <div className="flex items-center gap-3 mt-1">
              <span className={`text-sm font-mono font-semibold tabular-nums ${pnlColor(event.realizedPnlBps)}`}>
                {formatBps(event.realizedPnlBps)}
              </span>
              <span className="text-[10px] font-mono text-[#334155] tabular-nums">
                {event.holdingBlocks.toString()} blocks
              </span>
            </div>
            <p className="text-[10px] font-mono text-[#334155] mt-0.5">{formatTs(event.timestamp)}</p>
          </div>
          <a
            href={mantlescanTx(event.txHash)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[10px] font-mono text-amber-500 hover:text-amber-400 whitespace-nowrap transition-colors tabular-nums"
          >
            #{event.blockNumber.toString()}
          </a>
        </div>
      </div>
    );
  }

  if (event.type === "outcome") {
    const isPositive = event.score >= 0n;
    return (
      <div className="px-5 py-3 hover:bg-white/[0.02] transition-colors">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <Badge variant={isPositive ? "default" : "danger"}>OUTCOME</Badge>
              <span className="text-[10px] font-mono text-[#334155] tabular-nums">
                seq #{event.seq.toString()}
              </span>
            </div>
            <span className={`text-sm font-mono font-semibold tabular-nums ${pnlColor(event.score)}`}>
              {formatBps(event.score)}
            </span>
          </div>
          <a
            href={mantlescanTx(event.txHash)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[10px] font-mono text-amber-500 hover:text-amber-400 whitespace-nowrap transition-colors"
          >
            tx
          </a>
        </div>
      </div>
    );
  }

  return null;
}
