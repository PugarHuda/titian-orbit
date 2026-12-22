"use client";
// "Bring USDC from Arc or Base": a seller burns USDC on an EVM chain through Circle CCTP towards
// Stellar, minting through Circle's CctpForwarder to their Stellar address. Once Iris attests it,
// Titian's anchor submits the forwarder's mint_and_forward, so the Stellar side needs no XLM.
import { useState } from "react";
import { EXPERT } from "@/lib/config";

type Src = { domain: number; name: string; chainId: number; rpc: string; usdc: string; tx: string; native: { name: string; symbol: string; decimals: number } };

async function burnFromWallet(src: Src, amount: string, recipient: string, fast: boolean): Promise<string> {
  const { BrowserProvider, Contract, parseUnits } = await import("ethers");
  const { TOKEN_MESSENGER, forwardHookData, forwarderBytes32 } = await import("@/lib/cctp");
  const eth = (window as unknown as { ethereum?: { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> } }).ethereum;
  if (!eth) throw new Error("No EVM wallet found in this browser (MetaMask or similar).");
  await eth.request({ method: "eth_requestAccounts" });
  const chainId = "0x" + src.chainId.toString(16);
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch {
    await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId, chainName: src.name, rpcUrls: [src.rpc], nativeCurrency: src.native, blockExplorerUrls: [src.tx.replace(/\/tx\/$/, "")] }] });
  }
  const signer = await new BrowserProvider(eth).getSigner();
  const units = parseUnits(amount, 6);
  await (await new Contract(src.usdc, ["function approve(address,uint256) returns (bool)"], signer).approve(TOKEN_MESSENGER, units)).wait();
  const tm = new Contract(TOKEN_MESSENGER, ["function depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)"], signer);
  // standard finality (2000) carries no CCTP fee; a fast transfer (soft finality) pays Iris's quote
  let finality = 2000, maxFee = 0n;
  if (fast) {
    const q = await (await fetch(`/api/cctp?fast=${src.domain}&amount=${units}`)).json();
    if (q.error) throw new Error(q.error);
    finality = q.finality; maxFee = BigInt(q.maxFee);
  }
  const r = await (await tm.depositForBurnWithHook(units, 27, forwarderBytes32(), src.usdc, forwarderBytes32(), maxFee, finality, forwardHookData(recipient))).wait();
  return r!.hash as string;
}

/** `pay`: burn exactly this much to exactly this address (a QR quote), then call `onDone`. */
export function CctpIn({ pay, onDone }: { pay?: { to: string; usdc: string }; onDone?: () => void } = {}) {
  const [domain, setDomain] = useState(26);
  const [amount, setAmount] = useState(pay?.usdc ?? "5");
  const [fast, setFast] = useState(false);
  const [recipient, setRecipient] = useState(pay?.to ?? "");
  const [burn, setBurn] = useState("");
  const [step, setStep] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState<{ hash: string; amount?: string } | null>(null);

  async function sources(): Promise<Src> {
    const { SOURCES } = await import("@/lib/cctp");
    const s = SOURCES[domain];
    return { domain, ...s, native: domain === 26 ? { name: "USDC", symbol: "USDC", decimals: 18 } : { name: "Ether", symbol: "ETH", decimals: 18 } };
  }

  async function finish(hash: string) {
    setStep("Circle is attesting the burn (a minute or two)…");
    for (let t = 0; t < 90; t++) {
      const s = await (await fetch(`/api/cctp?from=${domain}&burn=${hash}`)).json();
      if (s.error) throw new Error(s.error);
      if (s.attested) break;
      await new Promise((r) => setTimeout(r, 8000));
    }
    setStep("Completing it on Stellar…");
    const r = await fetch("/api/cctp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "mint", from: domain, burn: hash }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    setDone(j);
    onDone?.();
  }

  async function go(withWallet: boolean) {
    setErr(""); setDone(null);
    try {
      let hash = burn.trim();
      if (withWallet) {
        setStep("Confirm the approval and the burn in your EVM wallet…");
        hash = await burnFromWallet(await sources(), amount, recipient.trim(), fast);
        setBurn(hash);
      }
      await finish(hash);
    } catch (e) { setErr((e as Error).message); }
    setStep("");
  }

  const busy = !!step;
  const okRecipient = /^[GCM][A-Z2-7]{55}([A-Z2-7]{13})?$/.test(recipient.trim());
  return (
    <section className="panel mt" style={{ maxWidth: 640 }}>
      <h2>{pay ? `Burn ${pay.usdc} USDC on Arc or Base` : "Bring USDC from Arc or Base"}</h2>
      {pay && <p className="note">Circle CCTP mints it on Stellar to the anchor&apos;s payout account, under an id of this quote&apos;s own, and the anchor pays the QR.</p>}
      {!pay && <p className="note">
        Hold USDC on another chain? Burn it there through Circle CCTP and it is minted to your Stellar address, ready to put
        on offer. Circle&apos;s forwarder receives it on Stellar and Titian completes the transfer for you, so a wallet with
        no XLM works too; a G… account needs a USDC trustline. Testnet: Arc pays gas in USDC, Base Sepolia needs a little ETH.
      </p>}
      <div className="field">
        <label htmlFor="cin-to">{pay ? "Minted to" : "Your Stellar address"}</label>
        <input id="cin-to" placeholder="G…, C… or M…" value={recipient} onChange={(e) => setRecipient(e.target.value)} disabled={busy || !!pay} />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <div className="field">
          <label htmlFor="cin-chain">From</label>
          <select id="cin-chain" value={domain} onChange={(e) => setDomain(Number(e.target.value))} disabled={busy}>
            <option value={26}>Arc Testnet</option>
            <option value={6}>Base Sepolia</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="cin-amt">Amount of USDC</label>
          <input id="cin-amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} disabled={busy || !!pay} />
        </div>
      </div>
      {!pay && <label className="sub">
        <input type="checkbox" checked={fast} onChange={(e) => setFast(e.target.checked)} disabled={busy} /> Fast transfer: Circle attests
        at soft finality for a small fee (Iris&apos;s quote); off, it waits for hard finality and costs nothing
      </label>}
      <button type="button" className="btn light wide mt" disabled={busy || !okRecipient || !(Number(amount) > 0)} onClick={() => go(true)}>
        {step || `Burn ${amount} USDC with my EVM wallet`}
      </button>
      <div className="field">
        <label htmlFor="cin-burn">Already burned? The transaction hash</label>
        <input id="cin-burn" placeholder="0x…" value={burn} onChange={(e) => setBurn(e.target.value.trim())} disabled={busy} />
      </div>
      <button type="button" className="btn wide mt" disabled={busy || !/^0x[0-9a-fA-F]{64}$/.test(burn)} onClick={() => go(false)}>Complete it on Stellar</button>
      {done && (
        <p className="okmsg" role="status">
          {done.amount ? `${Number(done.amount) / 1e6} USDC` : "The USDC"} arrived on Stellar.{" "}
          <a href={`${EXPERT}/tx/${done.hash}`} target="_blank" rel="noreferrer">see the mint</a>
        </p>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </section>
  );
}
