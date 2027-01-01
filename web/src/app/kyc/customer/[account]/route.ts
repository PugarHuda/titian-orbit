// SEP-12 spells deletion as DELETE /customer/{account}: the same as DELETE /customer, for the caller's own account only
import { verifySession } from "@/lib/anchor";
import { fail } from "@/lib/http";
import { DELETE as deleteOwn } from "../route";

export async function DELETE(req: Request, { params }: { params: Promise<{ account: string }> }) {
  const t = verifySession(req);
  if (t && (await params).account !== t.sub) return fail("that is another account's record", 403);
  return deleteOwn(req);
}
