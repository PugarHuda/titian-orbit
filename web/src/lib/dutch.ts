// Offers whose price falls until somebody buys (contracts/dutch). Anyone may write the price due now into the escrow; when
// people look at the offers, the relay does it for them, at most once a minute. If it stops, a buyer still can.
import { DUTCH_ID } from "./config.ts";
import { limited } from "./http.ts";
import { channel } from "./channels.ts";
import { keyClient, type Offer, readClient } from "./ramp.ts";

export async function keepFalling(offers: Offer[]) {
  const floating = offers.filter((o) => o.premium_bps != null);
  if (!floating.length || (await limited("dutch:tick", 1, 60))) return;
  const [c, dutch] = await Promise.all([readClient(), readClient(DUTCH_ID)]);
  for (const o of floating) {
    const offer_id = BigInt(o.id);
    if ((await c.manager({ offer_id })).result?.who !== DUTCH_ID) continue;
    const due = await dutch.premium({ offer_id }).then((r) => Number(r.result), () => null); // named, but no fall started
    if (due === null || due >= o.premium_bps!) continue;
    const relay = await keyClient((await channel("relay")).kp.secret(), DUTCH_ID);
    await (await relay.tick({ offer_id })).signAndSend();
  }
}
