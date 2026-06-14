"use client";

import { useAgentIdentity } from "@/lib/hooks/useAgentIdentity";
import { NEXUS_AGENT_ID, ERC8004_ADDRESSES } from "@/lib/contracts";
import { Card, CardHeader, CardTitle, CardContent } from "./ui/card";
import { Badge } from "./ui/badge";
import { formatBps, shortHex, mantlescanAddr } from "@/lib/utils";

export function AgentIdentityCard() {
  const agentId = NEXUS_AGENT_ID;
  const { identity, loading, error } = useAgentIdentity(agentId);

  const hasAgent = agentId > 0n;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle>ERC-8004 Identity</CardTitle>
          {identity?.isRegistered && (
            <Badge variant="success">Registered</Badge>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {!hasAgent && (
          <div className="py-6 text-center">
            <p className="text-[11px] font-mono text-amber-500 mb-1">agent not deployed</p>
            <p className="text-[10px] font-mono text-[#334155]">
              Set NEXT_PUBLIC_NEXUS_AGENT_ID after registering
            </p>
          </div>
        )}

        {hasAgent && loading && (
          <div className="space-y-3 py-2">
            {[3, 2, 2.5].map((w, i) => (
              <div
                key={i}
                className={`h-3 bg-[#1a2332] rounded animate-pulse`}
                style={{ width: `${w * 33}%` }}
              />
            ))}
          </div>
        )}

        {hasAgent && error && (
          <p className="text-[11px] font-mono text-red-400">{error}</p>
        )}

        {hasAgent && identity && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-1">
                  Agent ID
                </p>
                <p className="font-mono text-xl font-semibold text-amber-500 tabular-nums">
                  #{identity.agentId.toString()}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-1">
                  Status
                </p>
                <Badge variant={identity.isRegistered ? "success" : "muted"}>
                  {identity.isRegistered ? "Active" : "Unregistered"}
                </Badge>
              </div>
            </div>

            <div className="border-t border-[#1a2332] pt-3 space-y-3">
              <div>
                <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-1">
                  Owner
                </p>
                <a
                  href={mantlescanAddr(identity.owner)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-[11px] text-[#64748b] hover:text-amber-400 transition-colors"
                >
                  {shortHex(identity.owner)}
                </a>
              </div>

              <div>
                <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-1">
                  Hot Signer
                </p>
                <a
                  href={mantlescanAddr(identity.agentWallet)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-[11px] text-[#64748b] hover:text-amber-400 transition-colors"
                >
                  {identity.agentWallet === "0x0000000000000000000000000000000000000000"
                    ? "not assigned"
                    : shortHex(identity.agentWallet)}
                </a>
              </div>

              {identity.metadataURI && (
                <div>
                  <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-1">
                    Metadata URI
                  </p>
                  <a
                    href={identity.metadataURI}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] font-mono text-amber-500 hover:text-amber-400 truncate block max-w-full"
                  >
                    {identity.metadataURI}
                  </a>
                </div>
              )}
            </div>

            <div className="border-t border-[#1a2332] pt-3">
              <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-3">
                Reputation
              </p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-[10px] font-mono text-[#334155] mb-1">Success Rate</p>
                  <p
                    className={`font-mono text-lg font-semibold tabular-nums ${
                      identity.reputation.successRateSummary >= 0n
                        ? "text-emerald-400"
                        : "text-red-400"
                    }`}
                  >
                    {formatBps(identity.reputation.successRateSummary)}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-mono text-[#334155] mb-1">Feedback</p>
                  <p className="font-mono text-lg font-semibold text-[#94a3b8] tabular-nums">
                    {identity.reputation.feedbackCount.toString()}
                  </p>
                </div>
              </div>
            </div>

            <div className="border-t border-[#1a2332] pt-3">
              <p className="text-[10px] font-mono text-[#334155] uppercase tracking-wider mb-2">
                Registry Contracts
              </p>
              <div className="space-y-1">
                <div className="flex justify-between items-center">
                  <span className="text-[10px] font-mono text-[#334155]">Identity</span>
                  <a
                    href={mantlescanAddr(ERC8004_ADDRESSES.sepolia.identity)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-[10px] text-[#334155] hover:text-amber-400"
                  >
                    {shortHex(ERC8004_ADDRESSES.sepolia.identity)}
                  </a>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-[10px] font-mono text-[#334155]">Reputation</span>
                  <a
                    href={mantlescanAddr(ERC8004_ADDRESSES.sepolia.reputation)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-[10px] text-[#334155] hover:text-amber-400"
                  >
                    {shortHex(ERC8004_ADDRESSES.sepolia.reputation)}
                  </a>
                </div>
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
