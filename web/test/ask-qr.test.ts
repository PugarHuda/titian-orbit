import assert from "node:assert/strict";
import test from "node:test";
import { askLink, askOf, pixPayload, readQr } from "../src/lib/payQr.ts";

test("a pay-my-QR link carries the code intact, and a damaged or invented one is dropped", () => {
  const qr = pixPayload("maria@example.com", "25.00", "T1", "Maria & Filhos", "SAO PAULO");
  assert.deepEqual(readQr(qr), { country: "BR", name: "MARIA & FILHOS", amount: "25.00" });
  assert.equal(readQr(qr.replace("25.00", "95.00")), null); // the amount was edited: the checksum fails
  const back = (a: { country: string; qr: string; amount: string }) => askOf(new URL(askLink("https://t.example", a)).hash);
  assert.deepEqual(back({ country: "BR", qr, amount: "" }), { country: "BR", qr, amount: "" });
  assert.deepEqual(back({ country: "ID", qr: "", amount: "25000" }), { country: "ID", qr: "", amount: "25000" });
  for (const bad of [{ country: "US", qr, amount: "" }, { country: "BR", qr: "hello", amount: "" }, { country: "BR", qr, amount: "1e9" }]) assert.equal(back(bad), null);
  assert.equal(askOf(""), null);
});
