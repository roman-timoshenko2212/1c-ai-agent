import assert from "node:assert/strict";
import test from "node:test";
import { passthrough, type LoadPolicy, type ReadOperation } from "../src/load/policy.ts";
import { createReader } from "../src/onec/reader.ts";

const publication = "https://example.invalid/ka/odata/standard.odata";
const first = { username: "Тест А", password: "учебный-1" };
const second = { username: "Тест Б", password: "учебный-2" };

test("pass-through starts concurrent operations immediately and preserves results", async () => {
  const gates = Array.from({ length: 10 }, () => Promise.withResolvers<object>());
  const started: number[] = [];
  const pending = gates.map((gate, index) => passthrough.execute("collection", () => {
    started.push(index);
    return gate.promise;
  }));
  assert.equal(started.length, gates.length);
  const results = gates.map(() => ({}));
  gates.forEach((gate, index) => gate.resolve(results[index]));
  (await Promise.all(pending)).forEach((value, index) => assert.equal(value, results[index]));
});

test("every metadata and collection read crosses the replaceable policy exactly once", async () => {
  const events: string[] = [];
  const policy: LoadPolicy = {
    async execute(operation, read) {
      events.push(operation);
      const value = await read();
      events.push("finished");
      return value;
    },
  };
  const transport: typeof fetch = async (target, options) => {
    const url = new URL(String(target));
    const metadata = url.pathname.endsWith("/$metadata");
    const expected = metadata ? first : second;
    assert.equal(options?.method, "GET");
    assert.equal(options?.redirect, "error");
    const header = new Headers(options?.headers).get("authorization");
    assert.equal(header, "Basic " + Buffer.from(expected.username + ":" + expected.password).toString("base64"));
    assert.equal(url.origin, new URL(publication).origin);
    assert.equal(url.pathname, new URL(publication).pathname + (metadata ? "/$metadata" : "/Catalog_Test"));
    if (!metadata) {
      assert.equal(url.searchParams.get("$filter"), "Code eq 'A+B'");
      assert.ok(url.search.includes("%20") && !url.search.includes("+"));
      assert.equal(url.searchParams.get("$format"), "json");
    }
    events.push("GET");
    return metadata ? new Response("<edmx/>") : Response.json({ value: [], "odata.count": "0" });
  };
  const reader = createReader(publication, policy, transport);
  assert.equal(await reader.metadata(first), "<edmx/>");
  assert.deepEqual(await reader.collection("Catalog_Test", { $filter: "Code eq 'A+B'" }, second),
    { value: [], "odata.count": "0" });
  assert.deepEqual(events, ["metadata", "GET", "finished", "collection", "GET", "finished"]);
});

test("the policy owns dispatch; two operations cannot bypass a substitute", async () => {
  const seen: ReadOperation[] = [];
  const stop = new Error("test policy");
  const policy: LoadPolicy = { async execute(operation) { seen.push(operation); throw stop; } };
  const reader = createReader(publication, policy, async () => assert.fail("unexpected network call"));
  await assert.rejects(reader.metadata(first), err => err === stop);
  await assert.rejects(reader.collection("Test", {}, first), err => err === stop);
  assert.deepEqual(seen, ["metadata", "collection"]);
});

test("transport errors propagate once; caller cancellation reaches the transport", async () => {
  const signal = AbortSignal.abort();
  let attempts = 0;
  const reader = createReader(publication, passthrough, async (_target, options) => {
    attempts++;
    assert.equal(options?.signal, signal);
    signal.throwIfAborted();
    assert.fail();
  });
  await assert.rejects(reader.metadata(first, signal), err => err === signal.reason);
  assert.equal(attempts, 1);
});

test("malformed OData pages and access errors are distinct from an empty collection", async () => {
  const read = (response: Response) => createReader(publication, passthrough, async () => response)
    .collection("Catalog_Test", {}, first);
  await assert.rejects(read(Response.json({})), /value array/);
  await assert.rejects(read(Response.json({ value: {} })), /value array/);
  await assert.rejects(read(Response.json({ value: [null] })), /value array/);
  await assert.rejects(read(new Response("internal body", { status: 403 })),
    { message: "1C HTTP 403" });
});

test("overlapping reads on a shared transport keep each employee's credentials on their own request", async () => {
  const gate = Promise.withResolvers<void>();
  const reader = createReader(publication, passthrough, async (_target, options) => {
    await gate.promise;
    const header = new Headers(options?.headers).get("authorization")!;
    const login = Buffer.from(header.slice(6), "base64").toString("utf8").split(":")[0];
    return Response.json({ value: [{ login }] });
  });
  const a = reader.collection("Test", {}, first);
  const b = reader.collection("Test", {}, second);
  gate.resolve();
  assert.deepEqual((await a).value, [{ login: first.username }]);
  assert.deepEqual((await b).value, [{ login: second.username }]);
});

test("the caller can only select entity sets in the configured HTTPS publication", async () => {
  assert.throws(() => createReader("http://example.invalid/odata"));
  const reader = createReader(publication, passthrough, async () => assert.fail("unexpected network call"));
  for (const entity of ["", "../other", "https://example.invalid", "$batch"]) {
    await assert.rejects(reader.collection(entity, {}, first), /entity set/);
  }
});
