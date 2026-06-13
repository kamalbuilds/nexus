"use client";

import { useAccount, useConnect, useDisconnect, useChainId, useSwitchChain } from "wagmi";
import { injected } from "wagmi/connectors";
import { shortHex, mantlescanAddr } from "@/lib/utils";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";

const MANTLE_SEPOLIA_ID = 5003;

export function ConnectButton() {
  const { address, isConnected } = useAccount();
  const { connect } = useConnect();
  const { disconnect } = useDisconnect();
  const chainId = useChainId();
  const { switchChain } = useSwitchChain();

  const isCorrectChain = chainId === MANTLE_SEPOLIA_ID;

  if (!isConnected) {
    return (
      <Button
        variant="primary"
        size="sm"
        onClick={() => connect({ connector: injected() })}
      >
        Connect Wallet
      </Button>
    );
  }

  return (
    <div className="flex items-center gap-2">
      {!isCorrectChain && (
        <Button
          variant="danger"
          size="sm"
          onClick={() => switchChain({ chainId: MANTLE_SEPOLIA_ID })}
        >
          Switch to Mantle Sepolia
        </Button>
      )}
      {isCorrectChain && (
        <Badge variant="success">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
          Mantle Sepolia
        </Badge>
      )}
      <a
        href={mantlescanAddr(address!, chainId)}
        target="_blank"
        rel="noopener noreferrer"
        className="font-mono text-xs text-gray-400 hover:text-gray-200 transition-colors"
      >
        {shortHex(address!)}
      </a>
      <Button variant="ghost" size="sm" onClick={() => disconnect()}>
        Disconnect
      </Button>
    </div>
  );
}
