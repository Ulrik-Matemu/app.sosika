import { afterEach, describe, expect, it, vi } from "vitest";
import { authErrorCode, createUser, manageableUser, updateUser } from "../src/lib/authAdmin";
import { currentValues, parseAccountUpdate, parseCreateAccount, riderEmailFor, tzPhone } from "../src/routes/adminAccounts";
import type { Env } from "../src/lib/env";

const env = { FIREBASE_PROJECT_ID: "demo", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" } as unknown as Env;

afterEach(() => vi.unstubAllGlobals());

describe("parseCreateAccount", () => {
  it("normalises a customer's phone and trims their name", () => {
    expect(parseCreateAccount({ type: "customer", displayName: "  Asha   Juma ", phone: "0712 345 678" })).toEqual({ type: "customer", displayName: "Asha Juma", phone: "255712345678" });
    expect(parseCreateAccount({ type: "customer", displayName: "Asha", phone: "+255712345678", email: " Asha@Example.com " })).toMatchObject({ email: "asha@example.com" });
  });

  it("needs an existing vendor id, a real email and a strong-enough password", () => {
    expect(parseCreateAccount({ type: "vendor", vendorId: "v1", email: "v@x.co", password: "longenough1", phone: "0754000111" })).toEqual({
      type: "vendor",
      vendorId: "v1",
      email: "v@x.co",
      password: "longenough1",
      phone: "255754000111",
    });
    expect(() => parseCreateAccount({ type: "vendor", email: "v@x.co", password: "longenough1" })).toThrow(/uid/);
    expect(() => parseCreateAccount({ type: "vendor", vendorId: "v1", email: "nope", password: "longenough1" })).toThrow(/email/);
    expect(() => parseCreateAccount({ type: "vendor", vendorId: "v1", email: "v@x.co", password: "short" })).toThrow(/8 to 64/);
  });

  it("riders need a 6-digit PIN and a phone", () => {
    expect(parseCreateAccount({ type: "rider", fullName: "Juma Ali", phone: "0787654321", pin: "123456" })).toEqual({ type: "rider", fullName: "Juma Ali", phone: "255787654321", pin: "123456" });
    expect(() => parseCreateAccount({ type: "rider", fullName: "Juma Ali", phone: "0787654321", pin: "12345" })).toThrow(/6 digits/);
    expect(() => parseCreateAccount({ type: "rider", fullName: "Juma Ali", phone: "12", pin: "123456" })).toThrow(/Tanzanian/);
    expect(() => parseCreateAccount({ type: "rider", fullName: "Ju", phone: "0787654321", pin: "123456" })).toThrow(/Full name/);
  });

  it("can never create an admin or an unknown type", () => {
    expect(() => parseCreateAccount({ type: "admin", displayName: "x", phone: "0712345678" })).toThrow(/customer, vendor or rider/);
    expect(() => parseCreateAccount({ type: "customer", displayName: "x y", phone: "0712345678", admin: true } as never)).not.toThrow(); // extra keys are ignored, never copied
    expect(parseCreateAccount({ type: "customer", displayName: "Xy", phone: "0712345678", admin: true } as never)).not.toHaveProperty("admin");
  });

  it("rejects phones that aren't Tanzanian mobiles", () => {
    expect(tzPhone("0712345678")).toBe("255712345678");
    expect(() => tzPhone("0712")).toThrow();
    expect(() => tzPhone("+254712345678")).toThrow();
  });
});

describe("parseAccountUpdate", () => {
  it("customers: name, email and phone, kept in step across Auth and the doc", () => {
    const u = parseAccountUpdate("customer", { displayName: "Asha J", phone: "0712345678" });
    expect(u.auth).toEqual({ displayName: "Asha J", phoneNumber: "+255712345678" });
    expect(u.doc).toEqual({ displayName: "Asha J", phone: "+255712345678" });
  });

  it("vendors: contact details go in auth_info, the login email follows", () => {
    const u = parseAccountUpdate("vendor", { ownerName: "Mama Pilau", email: "m@x.co", phone: "0754000111" });
    expect(u.doc).toEqual({ "auth_info.owner_name": "Mama Pilau", "auth_info.email": "m@x.co", "auth_info.phone_number": "255754000111" });
    expect(u.auth).toEqual({ displayName: "Mama Pilau", email: "m@x.co" });
  });

  it("riders: a new phone moves the sign-in email too", () => {
    const u = parseAccountUpdate("rider", { phone: "0787654321" });
    expect(u.auth).toEqual({ email: "r255787654321@riders.sosika.app" });
    expect(u.doc).toEqual({ phoneNumber: "+255787654321", pinEmail: "r255787654321@riders.sosika.app" });
    expect(riderEmailFor("255787654321")).toBe("r255787654321@riders.sosika.app");
  });

  it("only touches whitelisted fields", () => {
    expect(() => parseAccountUpdate("customer", { admin: true })).toThrow(/can't be changed/);
    expect(() => parseAccountUpdate("rider", { verificationStatus: "approved" })).toThrow(/can't be changed/);
    expect(() => parseAccountUpdate("vendor", { "subscription.tier": "premium" })).toThrow(/can't be changed/);
    expect(() => parseAccountUpdate("vendor", {})).toThrow(/Nothing/);
  });

  it("reads the current values for the audit before/after", () => {
    expect(currentValues("customer", { displayName: "A", email: "a@b.co", phone: "+255712345678" })).toEqual({ displayName: "A", email: "a@b.co", phone: "+255712345678" });
    expect(currentValues("vendor", { owner_name: "O", auth_info: { email: "v@x.co", phone_number: "255754000111" } })).toEqual({ ownerName: "O", email: "v@x.co", phone: "255754000111" });
    expect(currentValues("rider", { fullName: "J", phoneNumber: "+255787654321" })).toEqual({ fullName: "J", phone: "+255787654321" });
  });
});

describe("Auth admin helpers", () => {
  it("createUser pins the uid and never sets claims", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ localId: "vendorDoc1" }));
    });
    const uid = await createUser(env, { uid: "vendorDoc1", email: "v@x.co", password: "longenough1", emailVerified: true, displayName: "Mama" });
    expect(uid).toBe("vendorDoc1");
    expect(calls[0].url).toBe("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/demo/accounts");
    expect(calls[0].body).toEqual({ localId: "vendorDoc1", email: "v@x.co", password: "longenough1", emailVerified: true, displayName: "Mama" });
    expect(JSON.stringify(calls[0].body)).not.toMatch(/customAttributes|admin/);
  });

  it("updateUser sends only the fields it's given", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response("{}");
    });
    await updateUser(env, "u1", { email: "n@x.co" });
    expect(bodies[0]).toEqual({ localId: "u1", email: "n@x.co" });
  });

  it("turns known Identity Toolkit errors into plain words", async () => {
    expect(authErrorCode('{"error":{"message":"EMAIL_EXISTS"}}')).toBe("EMAIL_EXISTS");
    expect(authErrorCode('{"error":{"message":"WEAK_PASSWORD : Password should be at least 6 characters"}}')).toBe("WEAK_PASSWORD");
    expect(authErrorCode("not json")).toBe("");
    vi.stubGlobal("fetch", async () => new Response('{"error":{"message":"EMAIL_EXISTS"}}', { status: 400 }));
    await expect(createUser(env, { email: "a@b.co", password: "xxxxxxxx" })).rejects.toMatchObject({ status: 409, message: "Another account already uses that email." });
    vi.stubGlobal("fetch", async () => new Response("boom", { status: 500 }));
    await expect(updateUser(env, "u1", { email: "a@b.co" })).rejects.toThrow(/Identity Toolkit update failed/);
  });

  it("manageableUser refuses yourself, admins and missing accounts", async () => {
    const stub = (users: Record<string, unknown>[]) => vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ users })));
    await expect(manageableUser(env, "me", "me")).rejects.toMatchObject({ status: 403 });
    stub([{ localId: "boss", customAttributes: '{"admin":true}' }]);
    await expect(manageableUser(env, "me", "boss")).rejects.toMatchObject({ status: 403 });
    stub([]);
    await expect(manageableUser(env, "me", "ghost")).rejects.toMatchObject({ status: 404 });
    stub([{ localId: "u1" }]);
    expect((await manageableUser(env, "me", "u1")).uid).toBe("u1");
  });
});
