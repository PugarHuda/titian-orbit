import { connection } from "next/server";
import { EXPERT } from "@/lib/config";
import { NOTES, railReport } from "@/lib/rails";

export const metadata = { title: "Who you trust on each rail · Titian" };

export default async function Rails() {
  await connection();
  const rails = await railReport();
  const T = ({ children }: { children: string }) => <span suppressHydrationWarning data-i18n="">{children}</span>;
  return (
    <div className="page">
      <div className="page-head">
        <p className="kicker" suppressHydrationWarning data-i18n="">Rail report</p>
        <h1 suppressHydrationWarning data-i18n="">Who you trust on each rail</h1>
        <p className="lede" suppressHydrationWarning data-i18n="railsLede">
          A proof is only as good as whoever signs it. For each way to pay: who has to be honest, what a proof shows, what can still
          go wrong, and when one last worked. The rules and signers are read from the escrow contract when you load the page.
        </p>
      </div>
      {rails.map((r) => (
        <section key={r.name} className="panel mt">
          <h2>{r.label} <span className={r.open ? "badge" : "badge gold"} suppressHydrationWarning data-i18n="">{r.open ? "open" : "not open"}</span></h2>
          <table className="rail">
            <tbody>
              <tr><td><T>Who you trust</T></td><td><T>{NOTES[r.name].trust}</T></td></tr>
              {r.open && <>
                <tr><td><T>Who signs</T></td><td>{r.signers.map((s) => <code key={s} title={s}>{s.slice(0, 8)}…{s.slice(-4)} </code>)}<T>signatures needed:</T> {r.needed}</td></tr>
                <tr><td><T>What a proof shows</T></td><td>{r.proves.map((p, k) => <span key={p}>{k > 0 && ", "}<T>{p}</T></span>)}</td></tr>
                <tr><td><T>Last proof accepted</T></td><td>{r.last ? <a href={`${EXPERT}/tx/${r.last.tx}`} target="_blank" rel="noreferrer">{r.last.at}</a> : "–"}</td></tr>
                {r.name === "paypal" && <tr><td><T>Checked just now</T></td><td style={{ color: r.check === 13 ? "#6fcf97" : "#ff8a5c" }}>
                  <T>{r.check === 13 ? "The live contract accepts the signature and recipe of a saved real proof, and refuses to use it for a new order." : "The live contract gave no clear answer. Try again in a minute."}</T>
                </td></tr>}
                <tr><td><T>For sale</T></td><td>{r.usdc.toLocaleString("en", { maximumFractionDigits: 2 })} USDC</td></tr>
              </>}
              <tr><td><T>{r.open ? "What can go wrong" : "Why it is not open"}</T></td><td><T>{NOTES[r.name].risk}</T></td></tr>
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}

// Request-time page: live rules on every load.
export const instant = false;
