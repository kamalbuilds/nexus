"use client";

import { useAccount, useConnect, useDisconnect, useChainId, useSwitchChain } from "wagmi";
import { injected } from "wagmi/connectors";
import { shortHex, mantlescanAddr } from "@/lib/utils";
import { Button } from "./ui/button";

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
    <div className="flex items-center gap-3">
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
        <div className="flex items-center gap-1.5 text-[10px] font-mono text-emerald-500">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
          SEPOLIA
        </div>
      )}
      <a
        href={mantlescanAddr(address!, chainId)}
        target="_blank"
        rel="noopener noreferrer"
        className="font-mono text-[11px] text-[#64748b] hover:text-[#94a3b8] transition-colors tabular-nums"
      >
        {shortHex(address!)}
      </a>
      <Button variant="ghost" size="sm" onClick={() => disconnect()}>
        Disconnect
      </Button>
    </div>
  );
}
