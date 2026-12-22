// A buyer's on-chain standing: completed purchases and how much they can reserve now, per rail (contract v1.6).
import { fail, isAccount, json } from "@/lib/http";
const isContract = (a: string) => /^C[A-Z2-7]{55}$/.test(a);
import { RAILS } from "@/lib/config";
import { readClient } from "@/lib/ramp";

export async function GET(req: Request) {
  const a = new URL(req.url).searchParams.get("a") ?? "";
  if (!isAccount(a) && !isContract(a)) return fail("a must be a G… or C… account");
  const c = await readClient();
  const rails = Object.keys(RAILS);
  const [stats, ...limits] = await Promise.all([c.buyer_stats({ recipient: a }), ...rails.map((provider) => c.rail_limit({ recipient: a, provider }))]);
  return json({ limits: Object.fromEntries(rails.map((r, k) => [r, Number(limits[k].result) / 1e7])), blocked: stats.result.lost > 0, fills: stats.result.fills, volume: Number(stats.result.volume) / 1e7 });
}
