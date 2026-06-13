/**
 * GET /api/mev-shield — polls Silicon DNA public feed for MEV stress.
 * Returns current arb_revert_ratio and threshold status.
 */

import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const res = await fetch("https://rtt.phoenix-ai.work/api/public-feed", {
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      return NextResponse.json(
        { arbRevertRatio: null, mevStress: false, error: `HTTP ${res.status}`, fetchedAt: Date.now() },
        { status: 200 }
      );
    }

    const data = await res.json();
    const ratio = typeof data?.arb_revert_ratio === "number" ? data.arb_revert_ratio : null;

    return NextResponse.json({
      arbRevertRatio: ratio,
      mevStress: ratio !== null ? ratio > 0.721 : false,
      threshold: 0.721,
      rawData: data,
      fetchedAt: Date.now(),
    });
  } catch (err) {
    console.error("[mev-shield] feed unreachable:", err);
    return NextResponse.json({
      arbRevertRatio: null,
      mevStress: false,
      error: "Feed unreachable — defaulting to mevStress=false",
      fetchedAt: Date.now(),
    });
  }
}
