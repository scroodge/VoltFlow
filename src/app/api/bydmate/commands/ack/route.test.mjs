import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

// Next resolves @/ paths at build time; Node's isolated test runner does not.
// Register only the application alias in this test file, before loading route.ts.
const source = new URL("../../../../../", import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`${specifier.slice(2)}.ts`, source).href, context);
    }
    return nextResolve(specifier, context);
  },
});
test("ACK endpoint updates commands concurrently and scopes every write", async (t) => {
  t.after(() => hooks.deregister());
  let inFlight = 0;
  let maxInFlight = 0;
  const mockSupabase = {
    from: (table) => {
      assert.equal(table, "vehicle_commands");
      return {
        update: (updatePayload) => {
          assert.ok(["done", "failed"].includes(updatePayload.status));
          assert.ok(Number.isFinite(Date.parse(updatePayload.executed_at)));
          assert.match(updatePayload.result.detail, /^res-/);
          return {
            eq: (field1, val1) => {
              assert.equal(field1, "id");
              assert.match(val1, /^cmd-/);
              return { eq: (field2, val2) => {
                assert.equal(field2, "user_id");
                assert.equal(val2, "user-123");
                return { eq: (field3, val3) => {
                  assert.equal(field3, "vehicle_id");
                  assert.equal(val3, "vehicle-456");
                  return { in: (field4, val4) => {
                    assert.equal(field4, "status");
                    assert.deepEqual(val4, ["pending", "sent"]);
                    inFlight++;
                    maxInFlight = Math.max(maxInFlight, inFlight);
                    return new Promise((resolve) => {
                      setImmediate(() => {
                        inFlight--;
                        resolve({ error: null });
                      });
                    });
                  } };
                } };
              } };
            },
          };
        },
      };
    },
  };

  t.mock.module(new URL("lib/supabase/service.ts", source).href, {
    namedExports: { createServiceClient: () => mockSupabase },
  });
  t.mock.module(new URL("lib/voltflowmate/api-auth.ts", source).href, {
    namedExports: { resolveVoltflowMateApiKeyProfile: async () => ({ id: "user-123" }) },
  });
  t.mock.module(new URL("lib/voltflowmate/vehicle-identity.ts", source).href, {
    namedExports: { resolveVehicleKey: async () => "vehicle-456" },
  });
  const { POST } = await import("./route.ts");

  const body = {
    acks: Array.from({ length: 10 }, (_, i) => ({
      id: `cmd-${i}`,
      status: i % 2 === 0 ? "done" : "failed",
      result: { detail: `res-${i}` },
    })),
  };

  const req = new Request("http://localhost/api/bydmate/commands/ack", {
    method: "POST",
    headers: {
      "x-api-key": "test-key",
      "x-vehicle-id": "vehicle-456",
      "content-length": JSON.stringify(body).length.toString(),
    },
    body: JSON.stringify(body),
  });

  const res = await POST(req);

  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.updated, 10);

  // Check concurrency itself instead of relying on the machine's wall clock.
  assert.equal(maxInFlight, 10);
});
