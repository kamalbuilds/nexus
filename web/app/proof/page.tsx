"use client";

import { useState } from "react";
import { isHex, parseAbiItem } from "viem";
import { sepoliaClient, withRpcRetry } from "@/lib/viem";
import {
  NEXUS_ADDRESSES,
  DEPLOY_BLOCK,
  MAX_BLOCKS_PER_SCAN,
} from "@/lib/contracts";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatBps, shortHex, formatTs, mantlescanTx, pnlColor } from "@/lib/utils";

type ProofResult = {
  found: boolean;
  agentId?: bigint;
  seq?: bigint;
  commitBlockNumber?: bigint;
  commitTimestamp?: bigint;
  commitTxHash?: string;
  revealBlockNumber?: bigint;
  revealTimestamp?: bigint;
  revealTxHash?: string;
  holdingBlocks?: bigint;
  realizedPnlBps?: bigint;
  intentHash?: string;
  exitTxHash?: string;
  isRevealed?: boolean;
  error?: string;
};

const COMMITTED_TOPIC = parseAbiItem(
  "event DecisionCommitted(uint256 indexed agentId, bytes32 indexed commitHash, bytes32 indexed payloadHash, uint64 seq, bytes32 decisionType, string payloadURI, uint256 blockNumber, uint256 timestamp)"
);
const REVEALED_TOPIC = parseAbiItem(
  "event DecisionRevealed(uint256 indexed agentId, bytes32 indexed commitHash, bytes32 indexed intentHash, uint64 seq, bytes32 exitTxHash, int128 realizedPnlBps, uint64 holdingBlocks, uint256 blockNumber, uint256 timestamp)"
);

export default function ProofExplorerPage() {
  const [commitHash, setCommitHash] = useState("");
  const [agentIdInput, setAgentIdInput] = useState("");
  const [result, setResult] = useState<ProofResult | null>(null);
  const [loading, setLoading] = useState(false);

  const contractAddr = NEXUS_ADDRESSES.decisionLog;
  const hasContract = !!contractAddr;

  async function lookupProof() {
    if (!commitHash || !isHex(commitHash)) return;
    if (!hasContract) {
      setResult({ found: false, error: "Decision log contract not deployed" });
      return;
    }

    setLoading(true);
    setResult(null);

    try {
      const currentBlock = await withRpcRetry(() => sepoliaClient.getBlockNumber());
      const fromBlock =
        DEPLOY_BLOCK > 0n
          ? DEPLOY_BLOCK
          : currentBlock > MAX_BLOCKS_PER_SCAN
          ? currentBlock - MAX_BLOCKS_PER_SCAN
          : 0n;

      const agentIdFilter =
        agentIdInput && agentIdInput !== ""
          ? [BigInt(agentIdInput)]
          : undefined;

      const [commitLogs, revealLogs] = await withRpcRetry(() =>
        Promise.all([
          sepoliaClient.getLogs({
            address: contractAddr,
            event: COMMITTED_TOPIC,
            args: {
              ...(agentIdFilter ? { agentId: agentIdFilter } : {}),
              commitHash: [commitHash as `0x${string}`],
            },
            fromBlock,
            toBlock: currentBlock,
          }),
          sepoliaClient.getLogs({
            address: contractAddr,
            event: REVEALED_TOPIC,
            args: {
              ...(agentIdFilter ? { agentId: agentIdFilter } : {}),
              commitHash: [commitHash as `0x${string}`],
            },
            fromBlock,
            toBlock: currentBlock,
          }),
        ])
      );

      if (commitLogs.length === 0) {
        setResult({ found: false });
        return;
      }

      const commitLog = commitLogs[0];
      const revealLog = revealLogs[0] ?? null;

      setResult({
        found: true,
        agentId: commitLog.args?.agentId,
        seq: commitLog.args?.seq,
        commitBlockNumber: commitLog.args?.blockNumber,
        commitTimestamp: commitLog.args?.timestamp,
        commitTxHash: commitLog.transactionHash ?? undefined,
        isRevealed: revealLog !== null,
        revealBlockNumber: revealLog?.args?.blockNumber,
        revealTimestamp: revealLog?.args?.timestamp,
        revealTxHash: revealLog?.transactionHash ?? undefined,
        holdingBlocks: revealLog?.args?.holdingBlocks,
        realizedPnlBps: revealLog?.args?.realizedPnlBps !== undefined
          ? revealLog.args.realizedPnlBps
          : undefined,
        intentHash: revealLog?.args?.intentHash ?? undefined,
        exitTxHash: revealLog?.args?.exitTxHash !== undefined
          ? (revealLog.args.exitTxHash as string)
          : undefined,
      });
    } catch (err) {
      console.error("[proof] lookup failed:", err);
      setResult({
        found: false,
        error: err instanceof Error ? err.message : "Lookup failed",
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="max-w-3xl mx-auto px-6 py-8">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-100">Proof Explorer</h1>
        <p className="text-sm text-gray-500 mt-1">
          Resolve any commitHash to its full decision provenance trail on Mantle Sepolia
        </p>
      </div>

      {!hasContract && (
        <div className="mb-6 p-4 bg-yellow-900/20 border border-yellow-800/40 rounded-xl">
          <p className="text-sm text-yellow-400">Decision log contract not deployed</p>
          <p className="text-xs text-gray-500 mt-1">
            Set NEXT_PUBLIC_DECISION_LOG_ADDRESS to enable proof lookups
          </p>
        </div>
      )}

      <Card className="mb-6">
        <CardContent className="pt-6">
          <div className="space-y-4">
            <div>
              <label className="text-xs text-gray-400 mb-1.5 block">
                Commit Hash (0x...)
              </label>
              <input
                type="text"
                value={commitHash}
                onChange={(e) => setCommitHash(e.target.value.trim())}
                placeholder="0xabc123..."
                className="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-2.5 text-sm font-mono text-gray-200 placeholder-gray-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/50"
              />
            </div>
            <div>
              <label className="text-xs text-gray-400 mb-1.5 block">
                Agent ID (optional — leave blank to search all agents)
              </label>
              <input
                type="number"
                value={agentIdInput}
                onChange={(e) => setAgentIdInput(e.target.value.trim())}
                placeholder="e.g. 1"
                className="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-2.5 text-sm font-mono text-gray-200 placeholder-gray-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/50"
              />
            </div>
            <Button
              onClick={lookupProof}
              loading={loading}
              disabled={!commitHash || !isHex(commitHash)}
              className="w-full justify-center"
            >
              {loading ? "Searching..." : "Lookup Proof"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {result && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>Proof Trail</CardTitle>
              {result.found ? (
                <Badge variant="success">Found</Badge>
              ) : (
                <Badge variant="muted">Not Found</Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            {!result.found && (
              <div>
                <p className="text-sm text-gray-500">
                  {result.error ?? "No commitment found for this hash in the scanned block range."}
                </p>
                <p className="text-xs text-gray-600 mt-2">
                  Scanning up to {MAX_BLOCKS_PER_SCAN.toString()} blocks from deploy block.
                  If the event is older, it may be outside the scan window.
                </p>
              </div>
            )}

            {result.found && (
              <>
                {/* Commit phase */}
                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <div className="w-2 h-2 rounded-full bg-blue-500" />
                    <p className="text-sm font-semibold text-gray-200">Phase 1: Commitment</p>
                    <Badge variant="default">Anchored</Badge>
                  </div>
                  <div className="ml-5 pl-4 border-l border-white/10 space-y-2 text-xs">
                    <Row label="Agent ID" value={`#${result.agentId?.toString()}`} />
                    <Row label="Sequence" value={`#${result.seq?.toString()}`} />
                    <Row label="Block" value={result.commitBlockNumber?.toString()} />
                    <Row label="Timestamp" value={formatTs(result.commitTimestamp ?? 0n)} />
                    {result.commitTxHash && (
                      <Row
                        label="Tx"
                        value={shortHex(result.commitTxHash)}
                        href={mantlescanTx(result.commitTxHash)}
                      />
                    )}
                  </div>
                </div>

                {/* Reveal phase */}
                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <div
                      className={`w-2 h-2 rounded-full ${
                        result.isRevealed ? "bg-emerald-500" : "bg-gray-600"
                      }`}
                    />
                    <p className="text-sm font-semibold text-gray-200">Phase 2: Reveal</p>
                    <Badge variant={result.isRevealed ? "success" : "muted"}>
                      {result.isRevealed ? "Complete" : "Pending"}
                    </Badge>
                  </div>
                  {result.isRevealed ? (
                    <div className="ml-5 pl-4 border-l border-white/10 space-y-2 text-xs">
                      <Row label="Block" value={result.revealBlockNumber?.toString()} />
                      <Row label="Timestamp" value={formatTs(result.revealTimestamp ?? 0n)} />
                      <Row
                        label="Holding Time"
                        value={`${result.holdingBlocks?.toString()} blocks`}
                      />
                      {result.realizedPnlBps !== undefined && (
                        <div className="flex justify-between">
                          <span className="text-gray-500">Realized PnL</span>
                          <span
                            className={`font-mono font-bold ${pnlColor(
                              result.realizedPnlBps
                            )}`}
                          >
                            {formatBps(result.realizedPnlBps)}
                          </span>
                        </div>
                      )}
                      {result.revealTxHash && (
                        <Row
                          label="Reveal Tx"
                          value={shortHex(result.revealTxHash)}
                          href={mantlescanTx(result.revealTxHash)}
                        />
                      )}
                      {result.exitTxHash && result.exitTxHash !== "0x" + "0".repeat(64) && (
                        <Row
                          label="Exit Tx Hash"
                          value={shortHex(result.exitTxHash as string)}
                        />
                      )}
                    </div>
                  ) : (
                    <p className="ml-5 pl-4 text-xs text-gray-500 border-l border-white/10">
                      Awaiting reveal — agent has not yet called revealDecision()
                    </p>
                  )}
                </div>

                {/* Verification summary */}
                <div className="p-4 bg-gray-950/60 rounded-xl border border-white/5 text-xs space-y-2">
                  <p className="text-gray-400 font-medium">Cryptographic Verification</p>
                  <p className="text-gray-500">
                    The commitment at block{" "}
                    <span className="font-mono text-gray-300">
                      {result.commitBlockNumber?.toString()}
                    </span>{" "}
                    precedes{" "}
                    {result.isRevealed ? (
                      <>
                        the exit at block{" "}
                        <span className="font-mono text-gray-300">
                          {result.revealBlockNumber?.toString()}
                        </span>{" "}
                        by{" "}
                        <span className="font-mono text-emerald-400">
                          {result.holdingBlocks?.toString()} blocks
                        </span>
                        . The decision was locked before the outcome.
                      </>
                    ) : (
                      "execution. Awaiting reveal to complete proof."
                    )}
                  </p>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Row({
  label,
  value,
  href,
}: {
  label: string;
  value?: string;
  href?: string;
}) {
  return (
    <div className="flex justify-between items-center gap-4">
      <span className="text-gray-500">{label}</span>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="font-mono text-blue-400 hover:text-blue-300 transition-colors"
        >
          {value}
        </a>
      ) : (
        <span className="font-mono text-gray-300">{value ?? "—"}</span>
      )}
    </div>
  );
}
