"use client";

import { formatEther } from "viem";
import { useVerifierConsensus, type ConsensusRound } from "@/lib/hooks/useVerifierConsensus";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { shortHex, formatTs } from "@/lib/utils";

const EXPLORER = "https://sepolia.mantlescan.xyz";

function statusVariant(status: string): "success" | "default" | "muted" | "danger" {
  if (status === "Approved") return "success";
  if (status === "Settled") return "default";
  if (status === "Rejected") return "danger";
  return "muted";
}

export default function VerifiersPage() {
  const { config, rounds, loading, error, hasAddress } = useVerifierConsensus(8);

  return (
    <div className="max-w-5xl mx-auto px-6 py-10">
      {/* Hero header */}
      <div className="mb-10">
        <div className="flex items-baseline gap-3 mb-3">
          <h1 className="text-6xl font-semibold tracking-tight text-[#e2e8f0] leading-none">
            Verifier Swarm
          </h1>
        </div>
        <p className="text-[#64748b] max-w-2xl text-sm leading-relaxed">
          N independent ERC-8004 verifier agents each stake an MNT bond, independently simulate
          a pending trade commit, and post an EIP-712 signed vote on-chain. The trade executes
          only on supermajority approval. After the realized outcome, verifiers whose vote
          disagreed with reality are slashed and receive negative ERC-8004 reputation.
          Real multi-agent consensus, no zkSNARK.
        </p>
        <div className="flex items-center gap-4 mt-4 text-[10px] font-mono text-[#334155]">
          <span>staked MNT bonds</span>
          <span className="text-[#1a2332]">|</span>
          <span>EIP-712 signed votes</span>
          <span className="text-[#1a2332]">|</span>
          <span>supermajority required</span>
          <span className="text-[#1a2332]">|</span>
          <span>slash / reward on settlement</span>
        </div>
      </div>

      {!hasAddress && (
        <div className="mb-8 p-4 bg-amber-950/20 border border-amber-900/30 rounded-xl">
          <p className="text-[11px] font-mono text-amber-400">
            NEXT_PUBLIC_VERIFIER_CONSENSUS_ADDRESS not set
          </p>
          <p className="text-[10px] font-mono text-[#334155] mt-1">
            Deploy VerifierConsensus and set the env var to enable live consensus reads.
          </p>
        </div>
      )}

      {/* Swarm Policy */}
      {config && (
        <Card className="mb-8">
          <CardHeader>
            <CardTitle>Swarm Policy</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-6">
              <SwarmStat label="Supermajority" value={`${(config.supermajorityBps / 100).toFixed(0)}%`} accent />
              <SwarmStat label="Min Voters" value={config.minVoters.toString()} />
              <SwarmStat label="Min Bond" value={`${formatEther(config.minBondWei)} MNT`} />
              <SwarmStat label="Slash Rate" value={`${(config.slashBps / 100).toFixed(0)}% / wrong vote`} />
            </div>
            <div className="mt-5 pt-4 border-t border-[#1a2332]">
              <span className="text-[10px] font-mono text-[#334155] tabular-nums">
                {config.roundCount.toString()} verification rounds on-chain
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      {error && (
        <div className="mb-6 p-4 bg-red-950/20 border border-red-900/30 rounded-xl">
          <p className="text-[11px] font-mono text-red-400">Failed to load consensus data</p>
          <p className="text-[10px] font-mono text-[#334155] mt-1">{error}</p>
        </div>
      )}

      {loading && rounds.length === 0 && (
        <div className="space-y-4">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-32 bg-[#0d1117] border border-[#1a2332] rounded-xl animate-pulse" />
          ))}
        </div>
      )}

      {!loading && hasAddress && rounds.length === 0 && !error && (
        <div className="py-16 text-center border border-dashed border-[#1a2332] rounded-xl">
          <p className="text-[11px] font-mono text-[#64748b]">
            No verification rounds submitted yet
          </p>
          <p className="text-[10px] font-mono text-[#334155] mt-1">
            Rounds appear here once the agent submits trade commits for verification
          </p>
        </div>
      )}

      <div className="space-y-4">
        {rounds.map((round) => (
          <RoundCard key={round.roundId.toString()} round={round} />
        ))}
      </div>
    </div>
  );
}

function RoundCard({ round }: { round: ConsensusRound }) {
  const totalVotes = round.approvals + round.rejections;
  const approvalPct = totalVotes > 0 ? (round.approvals / totalVotes) * 100 : 0;

  return (
    <Card className="hover:border-[#2d3f52] transition-all">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-baseline gap-3">
            <h3 className="text-sm font-mono font-semibold text-[#e2e8f0] tabular-nums">
              Round #{round.roundId.toString()}
            </h3>
            <span className="text-[10px] font-mono text-[#334155] tabular-nums">
              agent #{round.tradeAgentId.toString()} seq {round.seq.toString()}
            </span>
          </div>
          <Badge variant={statusVariant(round.status)}>{round.status}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {/* Vote tally bar */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-4 text-[11px] font-mono tabular-nums">
              <span className="text-emerald-400">{round.approvals} approve</span>
              <span className="text-[#334155]">/</span>
              <span className="text-red-400">{round.rejections} reject</span>
              <span className="text-[#334155]">of {totalVotes} votes</span>
            </div>
            <span className="text-[10px] font-mono text-[#64748b] tabular-nums">
              {approvalPct.toFixed(0)}% approval
            </span>
          </div>
          {totalVotes > 0 && (
            <div className="h-1 bg-[#1a2332] rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-500 rounded-full transition-all duration-500"
                style={{ width: `${approvalPct}%` }}
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[10px] font-mono">
          <a
            href={`${EXPLORER}/address/${round.opener}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-amber-500 hover:text-amber-400 transition-colors"
          >
            commit {shortHex(round.commitHash)}
          </a>
          <span className="text-[#334155]">{formatTs(round.openedAt)}</span>
        </div>

        {/* Per-verifier votes */}
        <div className="space-y-1.5">
          {round.votes.map((v) => {
            let outcomeTag: { text: string; cls: string } | null = null;
            if (round.settled && round.realizedProfitable !== undefined) {
              const agreed = v.approve === round.realizedProfitable;
              outcomeTag = agreed
                ? { text: "rewarded", cls: "text-emerald-400 border-emerald-500/20 bg-emerald-500/5" }
                : { text: "slashed", cls: "text-red-400 border-red-500/20 bg-red-500/5" };
            }
            return (
              <div
                key={v.verifierAgentId.toString()}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-[#070a0f] border border-[#1a2332] text-[10px] font-mono"
              >
                <div className="flex items-center gap-3">
                  <span className="text-[#64748b] tabular-nums">
                    verifier #{v.verifierAgentId.toString()}
                  </span>
                  <a
                    href={`${EXPLORER}/address/${v.verifier}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#334155] hover:text-[#64748b] transition-colors tabular-nums"
                  >
                    {shortHex(v.verifier)}
                  </a>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`font-semibold tabular-nums ${
                      v.approve ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {v.approve ? "APPROVE" : "REJECT"}
                  </span>
                  {outcomeTag && (
                    <span
                      className={`px-1.5 py-0.5 rounded border uppercase tracking-wider ${outcomeTag.cls}`}
                    >
                      {outcomeTag.text}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Settlement summary */}
        {round.settled && round.realizedProfitable !== undefined && (
          <div className="p-3.5 bg-[#070a0f] rounded-xl border border-[#1a2332] space-y-1">
            <p className="text-[10px] font-mono text-[#64748b] uppercase tracking-wider">
              Settlement
            </p>
            <p className="text-[11px] font-mono text-[#64748b]">
              Realized outcome:{" "}
              <span className={round.realizedProfitable ? "text-emerald-400" : "text-red-400"}>
                {round.realizedProfitable ? "profitable" : "loss"}
              </span>
              {round.totalSlashed !== undefined && (
                <>
                  {"  "}total slashed{" "}
                  <span className="text-red-400 tabular-nums">
                    {formatEther(round.totalSlashed)} MNT
                  </span>
                </>
              )}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SwarmStat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div>
      <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-1.5">
        {label}
      </p>
      <p className={`font-mono text-lg font-semibold tabular-nums ${accent ? "text-amber-500" : "text-[#e2e8f0]"}`}>
        {value}
      </p>
    </div>
  );
}
