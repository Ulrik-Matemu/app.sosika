/**
 * Checks the request bodies FirestoreClient sends. Firestore wants document
 * *resource names* (projects/<p>/databases/(default)/documents/<path>) inside
 * batchGet `documents` and write `name`, not https URLs. Sending URLs fails in
 * production with 400 "Document name ... lacks "projects" at index 0", which
 * silently broke every batchGet and transaction from the Worker migration
 * until this fix.
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import { FirestoreClient } from "../src/lib/firestoreRest";

const PROJECT = "demo-project";
const NAME = (p: string) => `projects/${PROJECT}/databases/(default)/documents/${p}`;

interface Call {
  url: string;
  body: Record<string, unknown>;
}

function client(): FirestoreClient {
  const c = new FirestoreClient(PROJECT, { client_email: "x@y", private_key: "unused" } as never);
  // Skip the OAuth JWT exchange; these tests only look at request bodies.
  (c as unknown as { token: () => Promise<string> }).token = async () => "test-token";
  return c;
}

function mockFetch(respond: (call: Call) => unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = { url: String(url), body: init?.body ? JSON.parse(String(init.body)) : {} };
    calls.push(call);
    return new Response(JSON.stringify(respond(call)), { status: 200 });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("FirestoreClient request bodies", () => {
  it("batchGet sends resource names and maps results back by name", async () => {
    const calls = mockFetch(() => [
      { found: { name: NAME("vendors/v1"), fields: { name: { stringValue: "Sosika Eat" } } } },
      { missing: NAME("menuItems/m9") },
    ]);

    const [vendor, item] = await client().batchGet(["vendors/v1", "menuItems/m9"]);

    expect(calls[0].body.documents).toEqual([NAME("vendors/v1"), NAME("menuItems/m9")]);
    expect(vendor).toEqual({ name: "Sosika Eat" });
    expect(item).toBeNull();
  });

  it("runTransaction uses resource names for tx.get and for writes", async () => {
    const calls = mockFetch((call) => {
      if (call.url.endsWith(":beginTransaction")) return { transaction: "tx1" };
      if (call.url.endsWith(":batchGet")) return [{ missing: NAME("order_notifications/o1") }];
      return {}; // commit
    });

    const got = await client().runTransaction(async (tx) => {
      const marker = await tx.get("order_notifications/o1");
      tx.set("order_notifications/o1", { orderId: "o1" });
      return marker;
    });

    expect(got).toBeNull();
    const get = calls.find((c) => c.url.endsWith(":batchGet"))!;
    expect(get.body).toEqual({ documents: [NAME("order_notifications/o1")], transaction: "tx1" });
    const commit = calls.find((c) => c.url.endsWith(":commit"))!;
    const writes = commit.body.writes as { update: { name: string } }[];
    expect(writes[0].update.name).toBe(NAME("order_notifications/o1"));
    expect(commit.body.transaction).toBe("tx1");
  });

  it("rolls the transaction back when the function throws, releasing its locks", async () => {
    const calls = mockFetch((call) => (call.url.endsWith(":beginTransaction") ? { transaction: "tx9" } : []));
    await expect(
      client().runTransaction(async (tx) => {
        await tx.get("orders/o1");
        throw new Error("refused");
      })
    ).rejects.toThrow("refused");
    const rollback = calls.find((c) => c.url.endsWith(":rollback"));
    expect(rollback?.body).toEqual({ transaction: "tx9" });
    expect(calls.some((c) => c.url.endsWith(":commit"))).toBe(false);
  });

  it("retries when Firestore aborts the commit for contention", async () => {
    let commits = 0;
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(String(url));
      if (String(url).endsWith(":beginTransaction")) return new Response(JSON.stringify({ transaction: "t" }), { status: 200 });
      if (String(url).endsWith(":commit")) {
        commits++;
        return commits === 1
          ? new Response(JSON.stringify({ error: { code: 409, status: "ABORTED" } }), { status: 409 })
          : new Response("{}", { status: 200 });
      }
      return new Response("[]", { status: 200 });
    });
    let runs = 0;
    const out = await client().runTransaction(async (tx) => {
      runs++;
      tx.set("x/1", { a: 1 });
      return "done";
    });
    expect(out).toBe("done");
    expect(runs).toBe(2);
    expect(commits).toBe(2);
  });
});
