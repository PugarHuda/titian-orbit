/** The buyer's payment for `order`, found among their recent PayPal activity. `get(path)` fetches from PayPal
 *  with their session. It must be completed, sent (not received), of the order's exact currency, at least the
 *  amount due, and made after the order was opened: what the contract will check. The seller's address is
 *  not known here (the site shows it only to the buyer), so two matching payments are refused, not guessed:
 *  the buyer then names one in `only`. */
export async function findPayment(get, order, only = "") {
  const list = await get("/myaccount/activities/");
  if (!list.ok || /\/signin/.test(list.url)) throw new Error("Log in to sandbox.paypal.com in this browser first, then try again.");
  const ids = only ? [only] : [...new Set((await list.text()).match(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{17}\b/g) ?? [])].slice(0, 12);
  const found = [];
  for (const id of ids) {
    const d = await get(`/myaccount/activities/details/inline/${id}`).then((r) => r.json()).then((j) => j.data, () => null);
    const gross = d?.amount?.rawAmounts?.gross, payee = d?.p2pRedirect?.repeatTxn?.email;
    if (!gross || !payee || d.transactionId !== id || d.status !== "COMPLETED" || d.moneyFlowDirection !== "DEBIT") continue;
    if (gross.currencyCode !== order.currency || Math.round(Number(gross.value) * 100) < Math.round(Number(order.fiatDue) * 100)) continue;
    if (Date.parse(d.timeCreatedInISO) / 1000 < order.created) continue;
    found.push({ paymentId: id, payee, amount: gross.value, currency: gross.currencyCode, paidAt: d.timeCreatedInISO });
  }
  if (!found.length) throw new Error(`No completed PayPal payment of ${order.fiatDue} ${order.currency} sent since this order was opened. Pay the seller first; a new payment can take a few seconds to show.`);
  if (found.length > 1) throw new Error("More than one payment fits this order. Enter the transaction id of the right one (PayPal shows it on the payment).");
  return found[0];
}
