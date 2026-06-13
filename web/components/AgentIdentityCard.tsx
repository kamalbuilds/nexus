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
          <CardTitle>ERC-8004 Agent Identity</CardTitle>
          {identity?.isRegistered && (
            <Badge variant="success">Registered</Badge>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {!hasAgent && (
          <div className="text-center py-4">
            <p className="text-sm text-yellow-400 font-medium mb-1">Agent not deployed</p>
            <p className="text-xs text-gray-500">
              Set NEXT_PUBLIC_NEXUS_AGENT_ID after registering via AgentIdentity contract
            </p>
          </div>
        )}

        {hasAgent && loading && (
          <div className="space-y-3 animate-pulse">
            <div className="h-4 bg-gray-800 rounded w-3/4" />
            <div className="h-4 bg-gray-800 rounded w-1/2" />
            <div className="h-4 bg-gray-800 rounded w-2/3" />
          </div>
        )}

        {hasAgent && error && (
          <p className="text-xs text-red-400">{error}</p>
        )}

        {hasAgent && identity && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-xs text-gray-500 mb-1">Agent ID</p>
                <p className="font-mono text-lg font-bold text-blue-400">
                  #{identity.agentId.toString()}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-500 mb-1">Status</p>
                <Badge variant={identity.isRegistered ? "success" : "muted"}>
                  {identity.isRegistered ? "Active" : "Unregistered"}
                </Badge>
              </div>
            </div>

            <div className="border-t border-white/5 pt-4 space-y-3">
              <div>
                <p className="text-xs text-gray-500 mb-1">Owner Wallet</p>
                <a
                  href={mantlescanAddr(identity.owner)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-xs text-gray-300 hover:text-blue-400 transition-colors"
                >
                  {shortHex(identity.owner)}
                </a>
              </div>

              <div>
                <p className="text-xs text-gray-500 mb-1">Agent Wallet (hot signer)</p>
                <a
                  href={mantlescanAddr(identity.agentWallet)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-xs text-gray-300 hover:text-blue-400 transition-colors"
                >
                  {identity.agentWallet === "0x0000000000000000000000000000000000000000"
                    ? "Not assigned"
                    : shortHex(identity.agentWallet)}
                </a>
              </div>

              {identity.metadataURI && (
                <div>
                  <p className="text-xs text-gray-500 mb-1">Metadata URI</p>
                  <a
                    href={identity.metadataURI}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-blue-400 hover:text-blue-300 truncate block max-w-full"
                  >
                    {identity.metadataURI}
                  </a>
                </div>
              )}
            </div>

            <div className="border-t border-white/5 pt-4">
              <p className="text-xs text-gray-500 mb-3">ERC-8004 Reputation</p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-gray-600 mb-1">Success Rate</p>
                  <p
                    className={`font-mono text-xl font-bold ${
                      identity.reputation.successRateSummary >= 0n
                        ? "text-emerald-400"
                        : "text-red-400"
                    }`}
                  >
                    {formatBps(identity.reputation.successRateSummary)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-gray-600 mb-1">Feedback Count</p>
                  <p className="font-mono text-xl font-bold text-gray-200">
                    {identity.reputation.feedbackCount.toString()}
                  </p>
                </div>
              </div>
            </div>

            <div className="border-t border-white/5 pt-3">
              <p className="text-xs text-gray-600 mb-2">ERC-8004 Registry</p>
              <div className="space-y-1">
                <div className="flex justify-between items-center">
                  <span className="text-xs text-gray-500">Identity</span>
                  <a
                    href={mantlescanAddr(ERC8004_ADDRESSES.sepolia.identity)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-xs text-gray-500 hover:text-blue-400"
                  >
                    {shortHex(ERC8004_ADDRESSES.sepolia.identity)}
                  </a>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs text-gray-500">Reputation</span>
                  <a
                    href={mantlescanAddr(ERC8004_ADDRESSES.sepolia.reputation)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-xs text-gray-500 hover:text-blue-400"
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
