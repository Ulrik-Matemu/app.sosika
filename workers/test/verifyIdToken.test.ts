import { describe, expect, it } from "vitest";
import { SignJWT } from "jose";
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

  it("are refused when no emulator is configured, or the host isn't loopback", async () => {
    const t = unsigned(claims());
    await expect(verifyFirebaseIdToken(t, "demo")).rejects.toThrow();
    await expect(verifyFirebaseIdToken(t, "demo", "evil.example.com:9099")).rejects.toThrow();
    await expect(verifyFirebaseIdToken(t, "demo", "10.0.0.5:9099")).rejects.toThrow();
    expect(emulatorPayload(t, "demo", "127.0.0.1.evil.com")).toBeNull();
    expect(emulatorPayload(t, "demo", undefined)).toBeNull();
  });

  it("must still match the project and not be expired", async () => {
    await expect(verifyFirebaseIdToken(unsigned(claims({ aud: "other" })), "demo", "127.0.0.1:9099")).rejects.toThrow(/another project/);
    await expect(verifyFirebaseIdToken(unsigned(claims({ iss: "https://securetoken.google.com/other" })), "demo", "127.0.0.1:9099")).rejects.toThrow(/another project/);
    await expect(verifyFirebaseIdToken(unsigned(claims({ exp: 1 })), "demo", "127.0.0.1:9099")).rejects.toThrow(/expired/);
  });

  it("a validly formed but self-signed token still fails the real check", async () => {
    const key = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign"])) as CryptoKeyPair;
    const forged = await new SignJWT({ admin: true }).setProtectedHeader({ alg: "RS256", kid: "x" }).setIssuer("https://securetoken.google.com/demo").setAudience("demo").setSubject("u1").setExpirationTime("10m").sign(key.privateKey);
    await expect(verifyFirebaseIdToken(forged, "demo")).rejects.toThrow();
  });
});
