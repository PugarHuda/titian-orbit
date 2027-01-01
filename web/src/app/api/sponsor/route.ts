// Returns a transaction, already signed by the anchor, that opens a USDC trustline for
// `account` (and creates the account if needed) with the anchor paying every reserve and fee.
// The buyer adds their own signature and submits it.
import { bodyOf, fail, ipOf, isAccount, json, limited } from "@/lib/http";
import { sponsorTrustline } from "@/lib/sponsor";

export async function POST(req: Request) {
  const { account } = await bodyOf(req);
  if (!isAccount(account)) return fail("account must be a G… address");
  if (await limited(`sponsor:${ipOf(req)}`, 20, 3600)) return fail("too many sponsored accounts from here: try again in an hour", 429);
  try {
    return json({ xdr: await sponsorTrustline(account) });
  } catch (e) {
    return fail(String((e as Error).message));
  }
}
