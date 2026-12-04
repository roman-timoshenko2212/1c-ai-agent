import assert from "node:assert/strict";
import test from "node:test";
import { createReader } from "../../src/onec/reader.ts";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} to run the production read check`);
  return value;
}

test("the production publication exposes a known order only to its authorized reader", async () => {
  const reader = createReader(required("ONEC_PUBLICATION"), undefined, fetch, process.env.ONEC_TRUSTED_HTTP_ORIGIN);
  const owner = { username: required("ONEC_USER_A"), password: required("ONEC_PASSWORD_A") };
  const peer = { username: required("ONEC_USER_B"), password: required("ONEC_PASSWORD_B") };
  assert.ok(owner.username !== peer.username, "Use two different accounts");
  const ref = required("ONEC_ORDER_REF");
  assert.match(ref, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
  const entity = "Document_ЗаказПокупателя";
  const query = { $select: "Ref_Key", $filter: `Ref_Key eq guid'${ref}'`, $top: "1" };
  for (const person of [owner, peer]) {
    const schema = await reader.metadata(person, AbortSignal.timeout(30000));
    assert.ok(schema.includes("edmx:Edmx"), "Expected OData metadata under authenticated access");
    if (person === owner) assert.ok(schema.includes(entity), "Order entity should be published for account A");
  }
  const found = await reader.collection(entity, query, owner, AbortSignal.timeout(30000));
  assert.ok(found.value.length === 1 && String(found.value[0]?.Ref_Key).toLowerCase() === ref.toLowerCase(),
    "Account A should see the selected order");
  try {
    const hidden = await reader.collection(entity, query, peer, AbortSignal.timeout(30000));
    assert.ok(hidden.value.length === 0, "Account B should not see the selected order");
  } catch (error) {
    if (!(error instanceof Error && error.message === "1C HTTP 403")) throw error;
  }
});
