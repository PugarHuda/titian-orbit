import { findPayment } from "./find.js";
const SITE = "https://titian-orbit.vercel.app", PAYPAL = "https://www.sandbox.paypal.com";
const $ = (id) => document.getElementById(id);
const log = (t, bad) => { $("log").textContent = t; $("log").className = bad ? "err" : ""; };
const wanted = new URLSearchParams(location.search).get("order");
if (/^\d+$/.test(wanted ?? "")) $("order").value = wanted;

/** Runs the proof in the sandboxed frame: the attestor client compiles code, which this page may not. */
const prover = $("prover");
const ready = new Promise((ok) => addEventListener("message", (e) => { if (e.source === prover.contentWindow && e.data?.ready) ok(); }));
prover.src = "prover.html"; // only now: it says it is ready once
export async function prove(job) {
  await ready;
  const wasm = await (await fetch("s2circuits_bg.wasm")).arrayBuffer();
  return new Promise((ok, no) => {
    addEventListener("message", function got(e) {
      if (e.source !== prover.contentWindow || e.data?.ready) return;
      if (e.data.step) return log(`Proving: ${e.data.step}…`);
      removeEventListener("message", got);
      if (e.data.error) no(new Error(e.data.error)); else ok(e.data.claim);
    });
    prover.contentWindow.postMessage({ ...job, wasm }, "*", [wasm]); // "*": a sandboxed frame has no origin to name
  });
}

async function run() {
  const order = Number($("order").value);
  if (!/^\d+$/.test($("order").value)) throw new Error("Enter the order number.");
  log("Reading the order from Titian…");
  const i = await (await fetch(`${SITE}/api/intent?id=${order}`)).json();
  if (i.error || i.settled) throw new Error(i.error ?? `Order #${order} is already settled or cancelled.`);
  if (i.provider !== "paypal") throw new Error(`Order #${order} is not paid with PayPal.`);
  if (!/^([A-Z0-9]{17})?$/i.test($("tx").value.trim())) throw new Error("A PayPal transaction id has 17 letters and digits.");
  log("Looking for your payment in PayPal…");
  const recipe = await (await fetch("paypal-recipe.json")).json();
  const get = (path) => fetch(PAYPAL + path, { credentials: "include", headers: { accept: "application/json, text/html" } });
  const paramValues = await findPayment(get, i, $("tx").value.trim().toUpperCase());
  log(`Found ${paramValues.amount} ${paramValues.currency} (${paramValues.paymentId}). Proving it: this takes about a minute…`);
  const url = recipe.url.replace("{{paymentId}}", paramValues.paymentId);
  const cookie = (await chrome.cookies.getAll({ url })).map((c) => `${c.name}=${c.value}`).join("; ");
  const claim = await prove({ params: { ...recipe, paramValues }, secretParams: { headers: { cookie } }, contextMessage: String(order) });
  log("Proved. The contract is checking it…");
  const r = await fetch(`${SITE}/api/reclaim/callback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(claim) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  log(`Done: order #${order} is settled on Stellar, transaction ${j.settled[0]}. You can close this tab.`);
}
$("go").onclick = async () => {
  $("go").disabled = true;
  try { await run(); } catch (e) { log(e.message, true); }
  $("go").disabled = false;
};
