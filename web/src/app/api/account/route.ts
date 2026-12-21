// A buyer's on-chain standing: completed purchases and how much they can reserve now.
import { fail, isAccount, json } from "@/lib/http";
const isContract = (a: string) => /^C[A-Z2-7]{55}$/.test(a);
import { readClient } from "@/lib/ramp";

export async function GET(req: Request) {
  const a = new URL(req.url).searchParams.get("a") ?? "";
  if (!isAccount(a) && !isContract(a)) return fail("a must be a G… or C… account");
  const c = await readClient();
  const [limit, stats] = await Promise.all([c.buyer_limit({ recipient: a }), c.buyer_stats({ recipient: a })]);
  return json({ limit: Number(limit.result) / 1e7, fills: stats.result.fills, volume: Number(stats.result.volume) / 1e7 });
}
