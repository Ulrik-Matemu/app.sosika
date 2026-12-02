import { describe, expect, it } from "vitest";
import { emulatorPayload, verifyFirebaseIdToken } from "../src/lib/verifyIdToken";

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
/** What the Auth emulator issues: alg "none", no signature. */
const unsigned = (claims: Record<string, unknown>) => `${b64({ alg: "none", typ: "JWT" })}.${b64(claims)}.`;
const claims = (over: Record<string, unknown> = {}) => ({ iss: "https://securetoken.google.com/demo", aud: "demo", sub: "u1", admin: true, exp: Math.floor(Date.now() / 1000) + 600, ...over });

describe("emulator tokens (local development only)", () => {
  it("are read without a signature, but only for a loopback emulator host", async () => {
    const t = unsigned(claims());
    expect((await verifyFirebaseIdToken(t, "demo", "127.0.0.1:9099")).admin).toBe(true);
    expect((await verifyFirebaseIdToken(t, "demo", "localhost:9099")).uid).toBe("u1");
  });

  it("are not read unsigned when no emulator is configured or the host isn't loopback", () => {
    const t = unsigned(claims());
    // null = "not the emulator", so verifyFirebaseIdToken falls through to the real signed check
    for (const host of [undefined, "", "evil.example.com:9099", "10.0.0.5:9099", "127.0.0.1.evil.com", "127.0.0.1:9099/x", "http://127.0.0.1:9099"]) {
      expect(emulatorPayload(t, "demo", host), String(host)).toBeNull();
    }
    expect(emulatorPayload(t, "demo", "[::1]:9099")).not.toBeNull();
  });

  it("must still match the project and not be expired", async () => {
    await expect(verifyFirebaseIdToken(unsigned(claims({ aud: "other" })), "demo", "127.0.0.1:9099")).rejects.toThrow(/another project/);
    await expect(verifyFirebaseIdToken(unsigned(claims({ iss: "https://securetoken.google.com/other" })), "demo", "127.0.0.1:9099")).rejects.toThrow(/another project/);
    await expect(verifyFirebaseIdToken(unsigned(claims({ exp: 1 })), "demo", "127.0.0.1:9099")).rejects.toThrow(/expired/);
  });
});
