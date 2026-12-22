// Bundled by build.mjs into prover.js, and run in a sandboxed frame with no access to the extension or any site.
import { createClaimOnAttestor } from "@reclaimprotocol/attestor-core/browser";
import { Wallet } from "ethers";
import * as s2circuits from "s2circuits";

const hex = (b) => "0x" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
addEventListener("message", async (e) => {
  if (e.source !== parent) return;
  const { params, secretParams, contextMessage, wasm } = e.data;
  try {
    // the client expects the prover here, and fetches one file, its WASM: this frame may reach nothing but the
    // attestor, so the page passes the file in
    window.s2circuits = s2circuits;
    window.fetch = async () => new Response(wasm);
    const res = await createClaimOnAttestor({
      name: "http", params, secretParams,
      context: { contextAddress: "0x0", contextMessage },
      ownerPrivateKey: Wallet.createRandom().privateKey, // a throwaway: the contract does not look at it
      client: { url: "wss://attestor.reclaimprotocol.org:444/ws" },
      zkEngine: "stwo",
      onStep: (s) => parent.postMessage({ step: String(s.name ?? "").replaceAll("-", " ") }, "*"),
    });
    if (res.error) throw new Error(`The attestor refused it: ${res.error.message ?? JSON.stringify(res.error)}`);
    parent.postMessage({ claim: { claimData: res.claim, signatures: [hex(res.signatures.claimSignature)] } }, "*");
  } catch (err) {
    parent.postMessage({ error: String(err?.message ?? err) }, "*");
  }
});
parent.postMessage({ ready: true }, "*");
