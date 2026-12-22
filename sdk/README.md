# titian-sdk

Let your users buy USDC on Stellar with a bank transfer. Testnet. No dependencies, and not on npm yet: copy
`index.js`, or in a browser import it from `https://cdn.jsdelivr.net/gh/PugarHuda/titian-orbit@main/sdk/index.js`.
For a button with the whole flow behind it, use [`embed.js`](../web/public/embed.js) instead.

```js
import { Titian } from "./index.js";

const titian = new Titian();
await titian.signIn(account, (xdr) => wallet.sign(xdr));       // SEP-10
const [best] = await titian.offers({ usdc: 5, currency: "EUR" });
const order = await titian.reserve(best.id, 5);                // locked in the escrow for an hour
show(`Pay ${order.fiatDue} ${order.currency} to ${order.payee}`);
await titian.proveDemo(order.intentId);                        // demo bank only
await titian.settled(order.intentId);                          // the USDC is in their wallet
```
