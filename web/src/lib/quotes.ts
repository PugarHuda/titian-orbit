// SEP-38 pricing from live offers. Price = fiat per 1 USDC from the cheapest offer that can
// fill the order; the protocol fee is taken in USDC on release.
import { USDC_ISSUER } from "./config.ts";
import { listOffers, readClient } from "./ramp.ts";

export const USDC_ASSET = `stellar:USDC:${USDC_ISSUER}`;
export const fiatAsset = (c: string) => `iso4217:${c}`;
export const fiatOf = (asset: string | null) => asset?.match(/^iso4217:([A-Z]{3})$/)?.[1] ?? null;

export async function feeBps(): Promise<number> {
  return Number((await (await readClient()).config()).result.fee_bps);
}

type Fit = { currency: string; available: bigint; min_order: bigint; max_order: bigint };
/** An offer that can take an order of `usdc` (0: any size it allows): enough left, inside its min/max. */
export function fits(o: Fit, currency: string, usdc: number) {
  const want = BigInt(Math.round(usdc * 1e7));
  return o.currency === currency && o.available >= want && (usdc === 0 ? o.min_order <= o.available : want >= o.min_order) && (o.max_order === 0n || want <= o.max_order);
}

type Listed = Fit & { id: number; seller: string; provider: string; gate?: string | null; premium_bps?: number | null; price_e7: bigint };
/** Two buyers can pick the same offer at once. The one who comes second gets the same seller's next offer on the same terms, or none. */
export function sameTerms<O extends Listed>(offers: O[], o: Omit<Listed, "id">, id: number, amount: bigint) {
  const price = (x: Omit<Listed, "id">) => (x.premium_bps == null ? `fixed ${x.price_e7}` : `floating ${x.premium_bps}`);
  return offers.filter((x) => x.id !== id && x.seller === o.seller && x.provider === o.provider && x.gate === o.gate && price(x) === price(o) && fits(x, o.currency, Number(amount) / 1e7));
}

export async function bestOffer(currency: string, usdc = 0) {
  const offers = (await listOffers()).filter((o) => fits(o, currency, usdc));
  offers.sort((a, b) => Number(a.price_e7 - b.price_e7));
  return offers[0] ?? null;
}

const r = (v: number, d: number) => (Math.floor(v * 10 ** d) / 10 ** d).toFixed(d);

/** Prices an order given either side. Amounts are decimal strings, as SEP-38 wants. */
export async function priceOrder(currency: string, sell?: number, buy?: number) {
  const bps = await feeBps();
  const k = 1 - bps / 10_000;
  // first pass at a nominal size to find a price, then re-pick for the real size
  let offer = await bestOffer(currency);
  if (!offer) return null;
  const est = sell ? sell / (Number(offer.price_e7) / 1e7) : (buy ?? 0) / k;
  offer = await bestOffer(currency, est);
  if (!offer) return null;
  const price = Number(offer.price_e7) / 1e7;
  const gross = sell ? sell / price : (buy ?? 0) / k;
  const fee = gross * (bps / 10_000);
  const net = gross - fee;
  const sellAmt = sell ?? Math.ceil(gross * price * 100) / 100;
  return {
    offerId: offer.id,
    price: r(price, 7),
    total_price: r(sellAmt / net, 7),
    sell_amount: sellAmt.toFixed(2),
    buy_amount: r(net, 7),
    fee: { total: r(fee, 7), asset: USDC_ASSET },
  };
}

/** The sell side, USDC -> fiat: a cash-out offer (SEP-24 withdraw, or a SEP-31 payout) lists at
 * the oracle rate. The buyer pays fiat for all of it; the protocol fee comes out of the sold USDC
 * on release, so total_price is the oracle rate and `price` is the rate before that fee. */
export async function priceSell(currency: string, sell?: number, buy?: number) {
  const [fairE7, bps] = await Promise.all([readClient().then((c) => c.fair_price({ currency })).then((x) => Number(x.result)), feeBps()]);
  const fair = fairE7 / 1e7;
  if (!(fair > 0)) return null;
  const buyAmt = buy ?? Math.floor((sell ?? 0) * fair * 100) / 100;
  const sellAmt = sell ?? Math.ceil(((buy ?? 0) / fair) * 1e7) / 1e7;
  const fee = (sellAmt * bps) / 10_000;
  return {
    price: r((sellAmt - fee) / buyAmt, 7),
    total_price: r(sellAmt / buyAmt, 7),
    sell_amount: sellAmt.toFixed(7),
    buy_amount: buyAmt.toFixed(2),
    fee: { total: r(fee, 7), asset: USDC_ASSET },
  };
}

/** Either direction between a fiat and USDC, from SEP-38's sell_asset / buy_asset. */
export async function pricePair(sellAsset: string | null, buyAsset: string | null, sell?: number, buy?: number) {
  const fiatIn = fiatOf(sellAsset), fiatOut = fiatOf(buyAsset);
  if (fiatIn && buyAsset === USDC_ASSET) return priceOrder(fiatIn, sell, buy);
  if (fiatOut && sellAsset === USDC_ASSET) return priceSell(fiatOut, sell, buy);
  return undefined;
}
