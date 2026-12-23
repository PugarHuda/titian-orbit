# titian-sdk

Let your users buy USDC on Stellar with a bank transfer. Testnet only, no dependencies: `npm install titian-sdk`, or in a
browser import it from `https://cdn.jsdelivr.net/npm/titian-sdk@0.1.0/index.js`.
For a button with the whole flow behind it, use [`embed.js`](https://github.com/PugarHuda/titian-orbit/blob/main/web/public/embed.js) instead.

A whole working page: [`shop.html`](https://titian-orbit.vercel.app/shop.html) ([source](https://github.com/PugarHuda/titian-orbit/blob/main/web/public/shop.html)).

```js
import { Titian } from "titian-sdk";

const titian = new Titian();
await titian.signIn(account, (xdr) => wallet.sign(xdr));       // SEP-10
const [best] = await titian.offers({ usdc: 5, currency: "EUR" });
const order = await titian.reserve(best.id, 5);                // locked in the escrow for an hour
show(`Pay ${order.fiatDue} ${order.currency} to ${order.payee}`);
await titian.proveDemo(order.intentId);                        // demo bank only
await titian.settled(order.intentId);                          // the USDC is in their wallet
```
