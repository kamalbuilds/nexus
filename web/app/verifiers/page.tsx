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
    <div className="max-w-4xl mx-auto px-6 py-8">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-100">Staked Verifier Swarm</h1>
        <p className="text-sm text-gray-500 mt-1 max-w-2xl">
          N independent ERC-8004 verifier agents stake an MNT bond, each independently simulate a
          pending trade commit, and post an EIP-712 signed vote on-chain. The trade executes only on
          supermajority approval. After the realized outcome, verifiers whose vote disagreed with
          reality are slashed and given negative ERC-8004 reputation. Real multi-agent consensus, no
          zkSNARK.
        </p>
      </div>

      {!hasAddress && (
        <div className="mb-6 p-4 bg-yellow-900/20 border border-yellow-800/40 rounded-xl">
          <p className="text-sm text-yellow-400">VerifierConsensus contract address not set</p>
          <p className="text-xs text-gray-500 mt-1">
            Set NEXT_PUBLIC_VERIFIER_CONSENSUS_ADDRESS to enable live consensus reads.
          </p>
        </div>
      )}

      {config && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>Swarm Policy</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
              <Stat label="Supermajority" value={`${(config.supermajorityBps / 100).toFixed(0)}%`} />
              <Stat label="Min Voters" value={config.minVoters.toString()} />
              <Stat label="Min Bond" value={`${formatEther(config.minBondWei)} MNT`} />
              <Stat label="Slash / wrong vote" value={`${(config.slashBps / 100).toFixed(0)}%`} />
            </div>
            <div className="mt-4 text-xs text-gray-500">
              {config.roundCount.toString()} total verification rounds on-chain
            </div>
          </CardContent>
        </Card>
      )}

      {error && (
        <div className="mb-6 p-4 bg-red-900/20 border border-red-800/40 rounded-xl">
          <p className="text-sm text-red-400">Failed to load consensus data</p>
          <p className="text-xs text-gray-500 mt-1 font-mono">{error}</p>
        </div>
      )}

      {loading && rounds.length === 0 && (
        <p className="text-sm text-gray-500">Loading live consensus rounds…</p>
      )}

      {!loading && hasAddress && rounds.length === 0 && !error && (
        <p className="text-sm text-gray-500">No verification rounds yet.</p>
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
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle>
            Round #{round.roundId.toString()}
            <span className="ml-2 text-xs font-normal text-gray-500">
              trade agent #{round.tradeAgentId.toString()} · seq {round.seq.toString()}
            </span>
          </CardTitle>
          <Badge variant={statusVariant(round.status)}>{round.status}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <span className="text-gray-500">
            Tally:{" "}
            <span className="font-mono text-emerald-400">{round.approvals} approve</span>
            {" / "}
            <span className="font-mono text-red-400">{round.rejections} reject</span>
            {" of "}
            <span className="font-mono text-gray-300">{totalVotes}</span>
          </span>
          <a
            href={`${EXPLORER}/address/${round.opener}`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono text-blue-400 hover:text-blue-300"
          >
            commit {shortHex(round.commitHash)}
          </a>
          <span className="text-gray-600">{formatTs(round.openedAt)}</span>
        </div>

        {/* Per-verifier signed votes */}
        <div className="space-y-2">
          {round.votes.map((v) => {
            // After settlement we know which side was correct.
            let outcomeTag: { text: string; cls: string } | null = null;
            if (round.settled && round.realizedProfitable !== undefined) {
              const agreed = v.approve === round.realizedProfitable;
              outcomeTag = agreed
                ? { text: "rewarded", cls: "text-emerald-400 border-emerald-500/30" }
                : { text: "slashed", cls: "text-red-400 border-red-500/30" };
            }
            return (
              <div
                key={v.verifierAgentId.toString()}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-gray-950/50 border border-white/5 text-xs"
              >
                <div className="flex items-center gap-3">
                  <span className="font-mono text-gray-300">verifier #{v.verifierAgentId.toString()}</span>
                  <a
                    href={`${EXPLORER}/address/${v.verifier}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-gray-500 hover:text-gray-300"
                  >
                    {shortHex(v.verifier)}
                  </a>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`font-mono font-semibold ${
                      v.approve ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {v.approve ? "APPROVE" : "REJECT"}
                  </span>
                  {outcomeTag && (
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] uppercase ${outcomeTag.cls}`}>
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
          <div className="p-3 bg-gray-950/60 rounded-xl border border-white/5 text-xs space-y-1">
            <p className="text-gray-400 font-medium">Settlement</p>
            <p className="text-gray-500">
              Realized outcome:{" "}
              <span className={round.realizedProfitable ? "text-emerald-400" : "text-red-400"}>
                {round.realizedProfitable ? "profitable" : "loss"}
              </span>
              {round.totalSlashed !== undefined && (
                <>
                  {" "}· total slashed{" "}
                  <span className="font-mono text-red-400">
                    {formatEther(round.totalSlashed)} MNT
                  </span>
                </>
              )}
              . Verifiers whose vote disagreed with reality were slashed and given negative ERC-8004
              reputation.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-gray-500 text-xs">{label}</p>
      <p className="text-gray-100 font-mono font-semibold mt-0.5">{value}</p>
    </div>
  );
}
