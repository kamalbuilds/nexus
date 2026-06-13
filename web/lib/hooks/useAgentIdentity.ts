/**
 * useAgentIdentity — reads ERC-8004 agent identity from NexusAgentIdentity
 * contract and ERC-8004 IdentityRegistry on Mantle Sepolia.
 */
"use client";

import { useState, useEffect } from "react";
import { sepoliaClient, withRpcRetry } from "../viem";
import {
  NEXUS_ADDRESSES,
  ERC8004_ADDRESSES,
  AGENT_IDENTITY_ABI,
  IDENTITY_REGISTRY_ABI,
  REPUTATION_REGISTRY_ABI,
} from "../contracts";

export type AgentIdentity = {
  agentId: bigint;
  owner: string;
  agentWallet: string;
  metadataURI: string;
  isRegistered: boolean;
  reputation: {
    successRateSummary: bigint;
    feedbackCount: bigint;
  };
};

export function useAgentIdentity(agentId: bigint) {
  const [identity, setIdentity] = useState<AgentIdentity | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const contractAddr = NEXUS_ADDRESSES.agentIdentity;
  const hasAddress = !!contractAddr;

  useEffect(() => {
    if (!hasAddress || agentId === 0n) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    withRpcRetry(async () => {
      const [isRegistered, owner, agentWallet, metadataURI] = await Promise.all([
        sepoliaClient.readContract({
          address: contractAddr,
          abi: AGENT_IDENTITY_ABI,
          functionName: "registered",
          args: [agentId],
        }),
        sepoliaClient.readContract({
          address: contractAddr,
          abi: AGENT_IDENTITY_ABI,
          functionName: "getOwner",
          args: [agentId],
        }),
        sepoliaClient.readContract({
          address: contractAddr,
          abi: AGENT_IDENTITY_ABI,
          functionName: "getAgentWallet",
          args: [agentId],
        }),
        sepoliaClient.readContract({
          address: contractAddr,
          abi: AGENT_IDENTITY_ABI,
          functionName: "getMetadataURI",
          args: [agentId],
        }),
      ]);

      // Fetch reputation from ERC-8004 registry.
      // getSummary(agentId, clientAddresses, tag1, tag2) -> (count, summaryValue, decimals)
      // Pass empty clientAddresses to get global summary; tag2="" for any network.
      const repResult = await sepoliaClient.readContract({
        address: ERC8004_ADDRESSES.sepolia.reputation,
        abi: REPUTATION_REGISTRY_ABI,
        functionName: "getSummary",
        args: [agentId, [], "successRate", ""],
      });

      // Return tuple order: (uint64 count, int128 summaryValue, uint8 decimals)
      const repTuple = repResult as readonly [bigint, bigint, number];
      const feedbackCount = repTuple[0];
      const summaryValue = repTuple[1];

      return {
        agentId,
        isRegistered: isRegistered as boolean,
        owner: owner as string,
        agentWallet: agentWallet as string,
        metadataURI: metadataURI as string,
        reputation: {
          successRateSummary: summaryValue,
          feedbackCount,
        },
      };
    })
      .then((result) => {
        if (!cancelled) setIdentity(result);
      })
      .catch((err) => {
        console.error("[useAgentIdentity] fetch failed:", err);
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to fetch identity");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [contractAddr, agentId, hasAddress]);

  return { identity, loading, error };
}
