import { anchorKeypair } from "@/lib/anchor";
import { demoSellerKey } from "@/lib/escrow";
import { RAILS, VOUCH_ID } from "@/lib/config";
import { json } from "@/lib/http";
import { after, connection } from "next/server";
import { keepFalling } from "@/lib/dutch";
import { buyerDeposits, listOffers, readClient } from "@/lib/ramp";
import { contractError } from "@/lib/relay";


// ?seller=G… lists all of that seller's offers, including ones with only a bond or open
// orders left, so they can be closed.
export async function GET(req: Request) {
  await connection();
  const seller = new URL(req.url).searchParams.get("seller");
  const [all, c] = await Promise.all([listOffers(!!seller), readClient()]);
  const offers = seller ? all.filter((o) => o.seller === seller) : all;
  after(() => keepFalling(offers).catch((e) => console.error("falling prices", e)));
  const [cfgR, poolR] = await Promise.all([c.config(), c.pool()]);
  const cfg = cfgR.result;
  const currencies = [...new Set(offers.map((o) => o.currency))];
  // v1.5's oracle guards can refuse a currency (missing quorum, divergence, USDC depeg): that pauses
  // its orders, not the whole page, so each currency reports its own price or the refusal
  const fairOf = async (cur: string): Promise<[string, number | null, string | null]> => {
    try {
      const r = await c.fair_price({ currency: cur });
      if ((r.result as { isErr?: () => boolean })?.isErr?.()) throw new Error(String((r.result as { error?: unknown }).error ?? "refused"));
      return [cur, Number(r.result) / 1e7, null];
    } catch (e) {
      return [cur, null, contractError(e)];
    }
  };
  const priced = await Promise.all(currencies.map(fairOf));
  const fair = Object.fromEntries(priced.map(([cur, f]) => [cur, f]));
  const paused = Object.fromEntries(priced.map(([cur, , why]) => [cur, why]));
  // how many independent price sources back each currency (contract v1.5's guards)
  const sourcesOf = async (cur: string) => [cur, await c.price_sources({ currency: cur }).then((r) => Number(r.result), () => null)] as const;
  const sources = Object.fromEntries(await Promise.all([...currencies, "USDC"].map(sourcesOf)));
  const reps = Object.fromEntries(
    await Promise.all([...new Set(offers.map((o) => o.seller))].map(async (s) => [s, (await c.reputation({ seller: s })).result])),
  );
  // USDC others put behind each seller; the list must not depend on it
  const vouch = await readClient(VOUCH_ID).catch(() => null);
  const backed = Object.fromEntries(
    await Promise.all(Object.keys(reps).map(async (s) => [s, vouch ? await vouch.backing({ seller: s }).then((r) => Number(r.result) / 1e7, () => 0) : 0])),
  );
  const optimistic = Object.fromEntries(
    await Promise.all(offers.map(async (o) => [o.id, (await c.optimistic_window({ offer_id: BigInt(o.id) })).result ?? null])),
  );
  const deposits = await buyerDeposits(offers.map((o) => o.id));
  return json({
    feeBps: Number(cfg.fee_bps),
    bondBps: Number(cfg.bond_bps),
    arbiters: cfg.arbiters,
    arbiterK: Number(cfg.arbiter_k),
    pool: poolR.result,
    jurorStake: Number(cfg.juror_stake) / 1e7,
    anchor: anchorKeypair().publicKey(),
    sources,
    priceRefused: paused,
    offers: offers.map((o) => ({
      id: o.id,
      seller: o.seller,
      currency: o.currency,
      price: Number(o.price_e7) / 1e7,
      fair: fair[o.currency],
      provider: o.provider,
      rail: RAILS[o.provider]?.label ?? o.provider,
      available: Number(o.available) / 1e7,
      locked: Number(o.locked) / 1e7,
      bond: Number(o.bond) / 1e7,
      min: Number(o.min_order) / 1e7,
      max: Number(o.max_order) / 1e7,
      gated: !!o.gate,
      premiumBps: o.premium_bps ?? null,
      paused: o.paused,
      // refundable deposit this seller asks buyers for while an order is open
      depositBps: deposits[o.id] ?? 0,
      sold: Number(o.sold) / 1e7,
      expires: Number(o.expires),
      // seconds the seller gives themselves to object to an unproven "I paid"; null = proof only
      optimistic: optimistic[o.id] == null ? null : Number(optimistic[o.id]),
      fills: reps[o.seller]?.fills ?? 0,
      volume: Number(reps[o.seller]?.volume ?? 0) / 1e7,
      // average minutes from reservation to release, and disputes the panel ruled against them
      avgMin: reps[o.seller]?.fills ? Math.round(Number(reps[o.seller].secs) / reps[o.seller].fills / 60) : null,
      lost: reps[o.seller]?.lost ?? 0,
      backed: backed[o.seller] ?? 0,
      // the anchor's own testnet seller, topped up for judge mode: not a market maker
      demo: o.seller === demoSellerKey(),
    })),
  });
}
