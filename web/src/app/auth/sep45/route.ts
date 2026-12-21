// SEP-45 web authentication, for contract accounts (passkey smart wallets). Same JWT as SEP-10.
import { anchorKeypair, signJwt } from "@/lib/anchor";
import { body, fail, hostOf, ipOf, json, limited, originOf } from "@/lib/http";
import { challenge, verify } from "@/lib/sep45";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const account = q.get("account") ?? "";
  if (!/^C[A-Z2-7]{55}$/.test(account)) return fail("account must be a C... contract address");
  if (q.get("home_domain") && q.get("home_domain") !== hostOf(req)) return fail("home_domain must be this anchor's domain");
  if (q.get("client_domain")) return fail("client_domain is not supported");
  if (await limited(`sep45:${ipOf(req)}`, 30, 600)) return fail("too many sign-in attempts: wait a few minutes", 429);
  try {
    return json(await challenge(anchorKeypair(), account, hostOf(req)));
  } catch (e) {
    return fail((e as Error).message);
  }
}

export async function POST(req: Request) {
  try {
    const { authorization_entries } = await body(req);
    const account = await verify(anchorKeypair(), String(authorization_entries ?? ""), hostOf(req));
    return json({ token: signJwt({ sub: account }, 3600, `${originOf(req)}/auth/sep45`) });
  } catch (e) {
    return fail(`invalid challenge: ${(e as Error).message}`);
  }
}

export const OPTIONS = () => new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST" } });
