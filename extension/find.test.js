import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { findPayment } from "./find.js";

const order = { fiatDue: "10.00", currency: "USD", created: Date.parse("2026-12-22T10:00:00Z") / 1000 };
const pay = (id, x = {}) => ({ transactionId: id, status: "COMPLETED", moneyFlowDirection: "DEBIT", timeCreatedInISO: "2026-12-22T10:05:00Z", p2pRedirect: { repeatTxn: { email: "seller@example.com" } }, amount: { rawAmounts: { gross: { value: "10.00", currencyCode: "USD", ...x.gross } } }, ...x });
const paypal = (list, url = "https://www.sandbox.paypal.com/myaccount/activities/") => async (path) => {
  const id = path.split("/inline/")[1];
  return id ? { json: async () => ({ data: list.find((p) => p.transactionId === id) }) } : { ok: true, url, text: async () => `<a data-id="${list.map((p) => p.transactionId).join('"></a><a data-id="')}"> ABCDEFGHIJKLMNOPQ 12345678901234567` };
};
const GOOD = "1AB23456CD789012E";

test("finds the one payment the contract would accept", async () => {
  const bad = [
    pay("2AB23456CD789012E", { status: "PENDING" }), pay("3AB23456CD789012E", { moneyFlowDirection: "CREDIT" }), pay("4AB23456CD789012E", { gross: { value: "9.99" } }),
    pay("5AB23456CD789012E", { gross: { currencyCode: "EUR" } }), pay("6AB23456CD789012E", { timeCreatedInISO: "2026-12-22T09:59:00Z" }),
  ];
  assert.deepEqual(await findPayment(paypal([...bad, pay(GOOD)]), order), { paymentId: GOOD, payee: "seller@example.com", amount: "10.00", currency: "USD", paidAt: "2026-12-22T10:05:00Z" });
  await assert.rejects(findPayment(paypal(bad), order), /No completed PayPal payment/);
});
test("does not guess between two, and says when PayPal is logged out", async () => {
  const two = paypal([pay(GOOD), pay("7AB23456CD789012E")]);
  await assert.rejects(findPayment(two, order), /More than one/);
  assert.equal((await findPayment(two, order, GOOD)).paymentId, GOOD);
  await assert.rejects(findPayment(paypal([], "https://www.sandbox.paypal.com/signin?x"), order), /Log in/);
});

test("the manifest reaches the parent domains PayPal keeps its login cookies on", () => {
  const { host_permissions } = JSON.parse(fs.readFileSync(new URL("manifest.json", import.meta.url), "utf8"));
  for (const host of ["www.sandbox.paypal.com", "sandbox.paypal.com", "paypal.com"]) assert.ok(host_permissions.includes(`https://${host}/*`), host);
});
