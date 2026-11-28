import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { parseAllowedOrigins, isOriginAllowed, corsFromEnv } from "../src/lib/cors";
import { rateLimit, type RateLimitBinding } from "../src/lib/rateLimit";
import type { Env, Variables } from "../src/lib/env";

describe("CORS allowlist", () => {
  it("parses a comma list and strips trailing slashes", () => {
    expect(parseAllowedOrigins(" https://sosika.app/ , https://app.sosika.co.tz,,")).toEqual([
      "https://sosika.app",
      "https://app.sosika.co.tz",
    ]);
  });

  it("allows any origin when the list is empty", () => {
    expect(isOriginAllowed("https://evil.example", [])).toBe(true);
  });

  it("allows only listed origins otherwise", () => {
    const list = ["https://sosika.app"];
    expect(isOriginAllowed("https://sosika.app", list)).toBe(true);
    expect(isOriginAllowed("https://evil.example", list)).toBe(false);
  });

  it("echoes an allowed origin and omits the header for others", async () => {
    const app = new Hono<{ Bindings: Env; Variables: Variables }>();
    app.use("*", corsFromEnv());
    app.get("/x", (c) => c.text("ok"));
    const env = { ALLOWED_ORIGINS: "https://sosika.app" } as Env;

    const ok = await app.request("/x", { headers: { Origin: "https://sosika.app" } }, env);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://sosika.app");

    const bad = await app.request("/x", { headers: { Origin: "https://evil.example" } }, env);
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("rateLimit middleware", () => {
  function appWith(limiter?: RateLimitBinding) {
    const app = new Hono<{ Bindings: Env; Variables: Variables }>();
    app.use("/x", rateLimit("RL_NOTIFY", "t"));
    app.post("/x", (c) => c.json({ ok: true }));
    return { app, env: { RL_NOTIFY: limiter } as Env };
  }

  it("passes through when no binding is configured", async () => {
    const { app, env } = appWith(undefined);
    expect((await app.request("/x", { method: "POST" }, env)).status).toBe(200);
  });

  it("returns 429 when the limiter refuses, keyed by bucket and IP", async () => {
    const keys: string[] = [];
    const { app, env } = appWith({
      limit: async ({ key }) => {
        keys.push(key);
        return { success: false };
      },
    });
    const res = await app.request("/x", { method: "POST", headers: { "cf-connecting-ip": "1.2.3.4" } }, env);
    expect(res.status).toBe(429);
    expect(keys).toEqual(["t:1.2.3.4"]);
  });
});
