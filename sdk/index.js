// A small client for Titian's public HTTP API, for a wallet or an app that wants its users to buy USDC by bank
// transfer. No dependencies; the caller signs. The escrow, not this client or the anchor, decides every release.

/** @typedef {{ id: number, seller: string, currency: string, price: number, provider: string, available: number, min: number, max: number, paused: boolean, depositBps: number }} Offer */
/** @typedef {{ intentId: number, fiatDue: string, currency: string, payee: string, provider: string, amount: string, fee: string, expires: number, hash?: string }} Order */

export class Titian {
  /** @param {string} [base] the anchor's site */
  constructor(base = "https://titian-orbit.vercel.app") { this.base = base.replace(/\/$/, ""); this.token = ""; }

  /** @returns {Promise<any>} */
  async call(path, body) {
    const r = await fetch(this.base + path, body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok || j.error) throw new Error(j.error ?? `HTTP ${r.status}`);
    return j;
  }

  /** SEP-10: `sign` takes the challenge transaction (XDR) and returns it signed.
   *  @param {string} account @param {(xdr: string) => string | Promise<string>} sign */
  async signIn(account, sign) {
    const auth = (await (await fetch(`${this.base}/.well-known/stellar.toml`)).text()).match(/WEB_AUTH_ENDPOINT\s*=\s*"([^"]+)"/)?.[1];
    if (!auth?.startsWith(this.base)) throw new Error("the anchor's stellar.toml names no web auth endpoint of its own");
    const path = auth.slice(this.base.length);
    const { transaction } = await this.call(`${path}?account=${encodeURIComponent(account)}`);
    this.token = (await this.call(path, { transaction: await sign(transaction) })).token;
  }

  /** Open offers that can fill `usdc` in `currency`, cheapest first.
   *  @param {{ usdc: number, currency?: string }} want @returns {Promise<Offer[]>} */
  async offers({ usdc, currency }) {
    const { offers } = await this.call("/api/offers");
    return offers
      .filter((o) => !o.paused && !o.depositBps && o.available >= usdc && usdc >= o.min && (!o.max || usdc <= o.max) && (!currency || o.currency === currency))
      .sort((a, b) => a.price - b.price);
  }

  /** Reserves USDC in the escrow for the signed-in account. The order says whom to pay, and exactly how much.
   *  @param {number} offerId @param {number | string} usdc @returns {Promise<Order>} */
  reserve(offerId, usdc) { return this.call("/api/reserve", { token: this.token, offerId, amount: String(usdc) }); }

  /** Demo rail only: plays the bank transfer and its proof. On a real rail the buyer proves their own. */
  proveDemo(intentId) { return this.call("/api/prove-demo", { intentId }); }

  /** Resolves once the order has left the escrow (settled, or cancelled).
   *  @param {number} intentId @param {{ timeoutMs?: number, everyMs?: number }} [o] */
  async settled(intentId, { timeoutMs = 3_600_000, everyMs = 4000 } = {}) {
    for (const end = Date.now() + timeoutMs; Date.now() < end; await new Promise((r) => setTimeout(r, everyMs))) {
      if ((await this.call(`/api/intent?id=${intentId}`)).settled) return true;
    }
    return false;
  }
}
