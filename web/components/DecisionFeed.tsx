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
          <CardTitle>Live Decision Feed</CardTitle>
          <div className="flex items-center gap-2">
            {loading && (
              <span className="text-xs text-gray-500 animate-pulse">Syncing...</span>
            )}
            {lastFetched > 0 && (
              <span className="text-xs text-gray-600">
                {new Date(lastFetched).toLocaleTimeString()}
              </span>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {!hasContract && (
          <div className="px-6 py-8 text-center">
            <p className="text-sm text-yellow-400 font-medium mb-1">Contracts not deployed</p>
            <p className="text-xs text-gray-500">
              Set NEXT_PUBLIC_DECISION_LOG_ADDRESS after deploying to Mantle Sepolia
            </p>
          </div>
        )}
        {hasContract && error && (
          <div className="px-6 py-4">
            <p className="text-xs text-red-400">{error}</p>
          </div>
        )}
        {hasContract && !error && events.length === 0 && !loading && (
          <div className="px-6 py-8 text-center">
            <p className="text-sm text-gray-500">No events found in recent blocks</p>
            <p className="text-xs text-gray-600 mt-1">
              Events will appear here once the agent starts committing decisions
            </p>
          </div>
        )}
        <div className="divide-y divide-white/5">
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
      <div className="px-6 py-3 hover:bg-white/3 transition-colors">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <Badge variant="default">COMMIT</Badge>
              <span className="text-xs text-gray-500 font-mono">
                seq #{event.seq.toString()}
              </span>
            </div>
            <p className="text-xs font-mono text-gray-400 truncate">
              {shortHex(event.commitHash)}
            </p>
            <p className="text-xs text-gray-600 mt-0.5">{formatTs(event.timestamp)}</p>
          </div>
          <a
            href={mantlescanTx(event.txHash)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-blue-400 hover:text-blue-300 whitespace-nowrap"
          >
            Block {event.blockNumber.toString()}
          </a>
        </div>
      </div>
    );
  }

  if (event.type === "reveal") {
    const isPositive = event.realizedPnlBps >= 0n;
    return (
      <div className="px-6 py-3 hover:bg-white/3 transition-colors">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <Badge variant={isPositive ? "success" : "danger"}>REVEAL</Badge>
              <span className="text-xs text-gray-500 font-mono">
                seq #{event.seq.toString()}
              </span>
            </div>
            <div className="flex items-center gap-3 mt-1">
              <span className={`text-sm font-mono font-bold ${pnlColor(event.realizedPnlBps)}`}>
                {formatBps(event.realizedPnlBps)}
              </span>
              <span className="text-xs text-gray-500">
                held {event.holdingBlocks.toString()} blocks
              </span>
            </div>
            <p className="text-xs text-gray-600 mt-0.5">{formatTs(event.timestamp)}</p>
          </div>
          <a
            href={mantlescanTx(event.txHash)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-blue-400 hover:text-blue-300 whitespace-nowrap"
          >
            Block {event.blockNumber.toString()}
          </a>
        </div>
      </div>
    );
  }

  if (event.type === "outcome") {
    const isPositive = event.score >= 0n;
    return (
      <div className="px-6 py-3 hover:bg-white/3 transition-colors">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <Badge variant="warning">OUTCOME</Badge>
              <span className="text-xs text-gray-500 font-mono">
                seq #{event.seq.toString()}
              </span>
            </div>
            <span className={`text-sm font-mono font-bold ${pnlColor(event.score)}`}>
              Score: {formatBps(event.score)}
            </span>
          </div>
          <a
            href={mantlescanTx(event.txHash)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-blue-400 hover:text-blue-300 whitespace-nowrap"
          >
            Tx
          </a>
        </div>
      </div>
    );
  }

  return null;
}
