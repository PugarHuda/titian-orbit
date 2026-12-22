"use client";
import { useState } from "react";
import { useT } from "./Lang";

const QUESTIONS = [
  ["purpose", "In one sentence, what is Titian for?"],
  ["stuck", "Where did you stop, or guess? Which word or screen was unclear?"],
  ["trust", "Would you pay a stranger from your bank this way? What would you need to see first?"],
  ["today", "How do you buy USDC, or send money abroad, today? What does it cost you?"],
] as const;

export function Feedback() {
  const t = useT();
  const [state, setState] = useState<"" | "busy" | "done">("");
  const [err, setErr] = useState("");

  async function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const answers = Object.fromEntries(new FormData(e.currentTarget));
    setErr(""); setState("busy");
    const r = await fetch("/api/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(answers) }).then((x) => x.json()).catch(() => ({ error: "No connection: your answers are still here, try again" }));
    if (r.error) setErr(t(r.error));
    setState(r.error ? "" : "done");
  }

  if (state === "done") return <p className="okmsg" role="status">{t("Thank you. Your answers are saved.")}</p>;
  return (
    <form className="panel" onSubmit={send}>
      {QUESTIONS.map(([id, q]) => (
        <div className="field" key={id}>
          <label htmlFor={`fb-${id}`}>{t(q)}</label>
          <textarea id={`fb-${id}`} name={id} rows={3} maxLength={1000} />
        </div>
      ))}
      <p className="note">{t("Answer only what you like. Please leave out your name, bank details and keys.")}</p>
      <button className="btn light wide" disabled={state === "busy"}>{t(state === "busy" ? "Sending…" : "Send")}</button>
      {err && <p className="err" role="alert">{err}</p>}
    </form>
  );
}
