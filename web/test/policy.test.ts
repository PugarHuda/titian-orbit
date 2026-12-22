import assert from "node:assert/strict";
import test from "node:test";
import { refillState } from "../src/lib/treasury.ts";

test("a refill counts as allowed only when every live address rule names the hot account", () => {
  const rules = (allow: string, deny: string, is_enabled = true) => [
    { effect: "DENY", condition: `withdrawal.destination_address != '${deny}'`, is_enabled: true },
    { effect: "ALLOW", condition: `withdrawal.destination_address == '${allow}'`, is_enabled },
    { effect: "DENY", condition: "wallet.projected_outflow_24h > 200", is_enabled: true },
  ];
  assert.match(refillState(rules("GNEW", "GNEW"), "GNEW"), /^allowed/);
  assert.match(refillState(rules("GOLD", "GOLD"), "GNEW"), /^refused/);
  assert.match(refillState(rules("GNEW", "GOLD"), "GNEW"), /^refused/); // the DENY rule would still stop it
  assert.match(refillState(rules("GNEW", "GNEW", false), "GNEW"), /^refused/);
  assert.match(refillState(undefined, "GNEW"), /^unknown/);
});
