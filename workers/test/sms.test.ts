import { describe, it, expect, vi, afterEach } from "vitest";
import { sendSms, smsConfigured } from "../src/lib/sms";
import type { Env } from "../src/lib/env";

const env = (extra: Partial<Env> = {}) => ({ SENDAFRICA_API_KEY: "sa_test_key", ...extra }) as Env;

function mockFetch(status: number, body: unknown) {
  const spy = vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", spy);
  return spy;
}

const callOf = (spy: ReturnType<typeof vi.fn>) => {
  const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
  return { url, init, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
};

afterEach(() => vi.unstubAllGlobals());

describe("sendSms (SendAfrica)", () => {
  it("posts to /v1/sms/ with the API key header and bare 255 digits", async () => {
    const spy = mockFetch(200, { success: true, data: { message_id: "msg_1", status: "Success", credits_used: 1 }, request_id: "r1" });
    const r = await sendSms(env(), "+255 712 345 678", "Habari");
    expect(r).toEqual({ ok: true, messageId: "msg_1", credits: 1 });
    const { url, init, headers, body } = callOf(spy);
    expect(url).toBe("https://api.sendafrica.online/v1/sms/");
    expect(init.method).toBe("POST");
    expect(headers["X-API-Key"]).toBe("sa_test_key");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(body).toEqual({ to: "255712345678", message: "Habari" });
  });

  it("sends `from` only when a sender ID is configured", async () => {
    const spy = mockFetch(200, { success: true, data: {} });
    await sendSms(env({ SMS_SENDER_ID: " SOSIKA " }), "255712345678", "x");
    expect(callOf(spy).body.from).toBe("SOSIKA");
  });

  it("caps the message length", async () => {
    const spy = mockFetch(200, { success: true, data: {} });
    await sendSms(env(), "255712345678", "a".repeat(1000));
    expect(callOf(spy).body.message).toHaveLength(640);
  });

  it("reports HTTP errors with the provider's code when it gives one", async () => {
    mockFetch(400, { success: false, error: { code: "invalid_phone", message: "bad" }, request_id: "r2" });
    expect(await sendSms(env(), "255712345678", "x")).toEqual({ ok: false, error: "http-400:invalid_phone" });
    mockFetch(401, "Unauthorized");
    expect(await sendSms(env(), "255712345678", "x")).toEqual({ ok: false, error: "http-401" });
  });

  it("treats a 2xx without success:true as a failure", async () => {
    mockFetch(200, { success: false, error: "insufficient_credits" });
    expect(await sendSms(env(), "255712345678", "x")).toEqual({ ok: false, error: "insufficient_credits" });
    mockFetch(200, "<html>oops</html>");
    expect(await sendSms(env(), "255712345678", "x")).toEqual({ ok: false, error: "unexpected-response" });
  });

  it("returns network errors instead of throwing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("network down");
    }));
    expect(await sendSms(env(), "255712345678", "x")).toEqual({ ok: false, error: "network down" });
  });

  it("does nothing without a recipient or an API key", async () => {
    const spy = mockFetch(200, { success: true });
    expect(await sendSms(env(), "", "x")).toEqual({ ok: false, error: "no-recipient" });
    expect(await sendSms(env({ SENDAFRICA_API_KEY: "" }), "255712345678", "x")).toEqual({ ok: false, error: "no-api-key" });
    expect(spy).not.toHaveBeenCalled();
    expect(smsConfigured(env({ SENDAFRICA_API_KEY: "" }))).toBe(false);
  });
});
