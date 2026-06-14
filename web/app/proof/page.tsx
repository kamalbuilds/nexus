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
    <div className="max-w-3xl mx-auto px-6 py-10">
      <div className="mb-10">
        <h1 className="text-6xl font-semibold tracking-tight text-[#e2e8f0] leading-none mb-3">
          Proof Explorer
        </h1>
        <p className="text-[#64748b] text-sm leading-relaxed max-w-xl">
          Resolve any commitHash to its full decision provenance trail on Mantle Sepolia.
          Cryptographically proves the decision was locked before execution.
        </p>
      </div>

      {!hasContract && (
        <div className="mb-8 p-4 bg-amber-950/20 border border-amber-900/30 rounded-xl">
          <p className="text-[11px] font-mono text-amber-400">
            NEXT_PUBLIC_DECISION_LOG_ADDRESS not set
          </p>
          <p className="text-[10px] font-mono text-[#334155] mt-1">
            Deploy DecisionLog and set the env var to enable proof lookups.
          </p>
        </div>
      )}

      <Card className="mb-6">
        <CardContent className="pt-5">
          <div className="space-y-4">
            <div>
              <label className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-2 block">
                Commit Hash (0x...)
              </label>
              <input
                type="text"
                value={commitHash}
                onChange={(e) => setCommitHash(e.target.value.trim())}
                placeholder="0xabc123..."
                className="w-full bg-[#070a0f] border border-[#1a2332] rounded-lg px-4 py-2.5 text-[12px] font-mono text-[#94a3b8] placeholder-[#334155] focus:outline-none focus:border-amber-500/50 focus:ring-1 focus:ring-amber-500/20 transition-colors"
              />
            </div>
            <div>
              <label className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-2 block">
                Agent ID (optional)
              </label>
              <input
                type="number"
                value={agentIdInput}
                onChange={(e) => setAgentIdInput(e.target.value.trim())}
                placeholder="1"
                className="w-full bg-[#070a0f] border border-[#1a2332] rounded-lg px-4 py-2.5 text-[12px] font-mono text-[#94a3b8] placeholder-[#334155] focus:outline-none focus:border-amber-500/50 focus:ring-1 focus:ring-amber-500/20 transition-colors"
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
                <p className="text-[11px] font-mono text-[#64748b]">
                  {result.error ?? "No commitment found in the scanned block range."}
                </p>
                <p className="text-[10px] font-mono text-[#334155] mt-2 tabular-nums">
                  Scanned up to {MAX_BLOCKS_PER_SCAN.toString()} blocks from deploy block.
                </p>
              </div>
            )}

            {result.found && (
              <>
                {/* Commit phase */}
                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <div className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    <p className="text-[11px] font-mono font-semibold text-[#e2e8f0]">
                      Phase 1: Commitment
                    </p>
                    <Badge variant="default">Anchored</Badge>
                  </div>
                  <div className="ml-4 pl-4 border-l border-[#1a2332] space-y-2">
                    <ProofRow label="Agent ID" value={`#${result.agentId?.toString()}`} />
                    <ProofRow label="Sequence" value={`#${result.seq?.toString()}`} />
                    <ProofRow label="Block" value={result.commitBlockNumber?.toString()} />
                    <ProofRow label="Timestamp" value={formatTs(result.commitTimestamp ?? 0n)} />
                    {result.commitTxHash && (
                      <ProofRow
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
                      className={`w-1.5 h-1.5 rounded-full ${
                        result.isRevealed ? "bg-emerald-500" : "bg-[#1a2332]"
                      }`}
                    />
                    <p className="text-[11px] font-mono font-semibold text-[#e2e8f0]">
                      Phase 2: Reveal
                    </p>
                    <Badge variant={result.isRevealed ? "success" : "muted"}>
                      {result.isRevealed ? "Complete" : "Pending"}
                    </Badge>
                  </div>
                  {result.isRevealed ? (
                    <div className="ml-4 pl-4 border-l border-[#1a2332] space-y-2">
                      <ProofRow label="Block" value={result.revealBlockNumber?.toString()} />
                      <ProofRow label="Timestamp" value={formatTs(result.revealTimestamp ?? 0n)} />
                      <ProofRow
                        label="Holding"
                        value={`${result.holdingBlocks?.toString()} blocks`}
                      />
                      {result.realizedPnlBps !== undefined && (
                        <div className="flex justify-between items-center">
                          <span className="text-[10px] font-mono text-[#334155]">Realized PnL</span>
                          <span
                            className={`text-[11px] font-mono font-semibold tabular-nums ${pnlColor(
                              result.realizedPnlBps
                            )}`}
                          >
                            {formatBps(result.realizedPnlBps)}
                          </span>
                        </div>
                      )}
                      {result.revealTxHash && (
                        <ProofRow
                          label="Reveal Tx"
                          value={shortHex(result.revealTxHash)}
                          href={mantlescanTx(result.revealTxHash)}
                        />
                      )}
                      {result.exitTxHash && result.exitTxHash !== "0x" + "0".repeat(64) && (
                        <ProofRow
                          label="Exit Tx"
                          value={shortHex(result.exitTxHash as string)}
                        />
                      )}
                    </div>
                  ) : (
                    <p className="ml-4 pl-4 text-[10px] font-mono text-[#334155] border-l border-[#1a2332]">
                      Awaiting reveal. Agent has not yet called revealDecision().
                    </p>
                  )}
                </div>

                {/* Verification summary */}
                <div className="p-3.5 bg-[#070a0f] rounded-xl border border-[#1a2332] space-y-2">
                  <p className="text-[10px] font-mono text-[#64748b] uppercase tracking-wider">
                    Cryptographic Verification
                  </p>
                  <p className="text-[11px] font-mono text-[#64748b] leading-relaxed">
                    Commitment at block{" "}
                    <span className="text-[#94a3b8] tabular-nums">
                      {result.commitBlockNumber?.toString()}
                    </span>{" "}
                    precedes{" "}
                    {result.isRevealed ? (
                      <>
                        exit at block{" "}
                        <span className="text-[#94a3b8] tabular-nums">
                          {result.revealBlockNumber?.toString()}
                        </span>{" "}
                        by{" "}
                        <span className="text-amber-500 tabular-nums">
                          {result.holdingBlocks?.toString()} blocks
                        </span>
                        . Decision was locked before outcome.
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

function ProofRow({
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
      <span className="text-[10px] font-mono text-[#334155]">{label}</span>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[11px] font-mono text-amber-500 hover:text-amber-400 transition-colors tabular-nums"
        >
          {value}
        </a>
      ) : (
        <span className="text-[11px] font-mono text-[#64748b] tabular-nums">{value ?? "--"}</span>
      )}
    </div>
  );
}
