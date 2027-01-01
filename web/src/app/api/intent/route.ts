import { after } from "next/server";
import { fail, json } from "@/lib/http";
import { readClient } from "@/lib/ramp";
import { intentView, publicIntent } from "@/lib/relay";
import { settleOrderQr, treasuryReady } from "@/lib/treasury";

export const maxDuration = 120;


/** Open intent details, or `settled: true` once the contract removed it (fulfilled or cancelled). */
export async function GET(req: Request) {
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isSafeInteger(id) || id < 0) return fail("bad id");
  try {
    return json(publicIntent(await intentView(id)));
  } catch (e) {
    if (/Contract, #1\)/.test(String((e as Error).message))) {
      // removed by the contract once fulfilled or cancelled; an id it never issued is not "settled"
      const orders = Number((await (await readClient()).totals()).result.orders);
      // an order that pays a QR is paid out here too, so a buyer's closed tab does not strand it
      if (id < orders && treasuryReady()) after(() => settleOrderQr(id).catch((e) => console.error("qr order", id, e)));
      return id < orders ? json({ settled: true }) : fail("no such order", 404);
    }
    return fail(String((e as Error).message).slice(0, 200), 500);
  }
}
