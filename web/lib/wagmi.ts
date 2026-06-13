/**
 * Wagmi v2 config for NEXUS dashboard.
 * Supports Mantle Mainnet (5000) and Mantle Sepolia (5003).
 *
 * WalletConnect requires a real Cloud project ID from https://cloud.walletconnect.com.
 * If NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is not set, the WC connector is omitted
 * to avoid silent relay rejection (M5). Injected wallet (MetaMask / Rabby) always works.
 */
import { http, createConfig } from "wagmi";
import { injected, walletConnect } from "wagmi/connectors";
import { mantleSepolia, mantleMainnet } from "./contracts";

const WC_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;

const connectors = WC_PROJECT_ID
  ? [injected(), walletConnect({ projectId: WC_PROJECT_ID })]
  : [injected()];

export const wagmiConfig = createConfig({
  chains: [
    mantleSepolia as Parameters<typeof createConfig>[0]["chains"][number],
    mantleMainnet as Parameters<typeof createConfig>[0]["chains"][number],
  ],
  connectors,
  transports: {
    [mantleSepolia.id]: http("https://rpc.sepolia.mantle.xyz"),
    [mantleMainnet.id]: http("https://rpc.mantle.xyz"),
  },
  ssr: true,
});
