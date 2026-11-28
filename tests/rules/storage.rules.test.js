/**
 * Storage security-rules tests. Emulator only (demo- project, offline):
 *
 *   npm --prefix tests/rules run test:emulator
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { getBytes, ref, uploadBytes } from "firebase/storage";

let env;
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const asImage = { contentType: "image/png" };

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-sosika-rules",
    storage: { rules: readFileSync(resolve(__dirname, "../../storage.rules"), "utf8") },
  });
});

afterAll(async () => env?.cleanup());
beforeEach(async () => env.clearStorage());

const anon = () => env.unauthenticatedContext().storage();
const user = (uid, claims = {}) => env.authenticatedContext(uid, claims).storage();

async function seed(path) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await uploadBytes(ref(ctx.storage(), path), png, asImage);
  });
}

describe("recipes/", () => {
  it("lets anyone upload a small image and read it", async () => {
    await assertSucceeds(uploadBytes(ref(anon(), "recipes/a.png"), png, asImage));
    await assertSucceeds(getBytes(ref(anon(), "recipes/a.png")));
  });

  it("rejects non-images", async () => {
    await assertFails(uploadBytes(ref(anon(), "recipes/a.txt"), png, { contentType: "text/plain" }));
  });

  it("rejects files over 5 MB", async () => {
    await assertFails(uploadBytes(ref(anon(), "recipes/big.png"), new Uint8Array(5 * 1024 * 1024 + 1), asImage));
  });

  it("does not let a non-admin overwrite an existing file", async () => {
    await seed("recipes/taken.png");
    await assertFails(uploadBytes(ref(anon(), "recipes/taken.png"), png, asImage));
    await assertSucceeds(uploadBytes(ref(user("adm", { admin: true }), "recipes/taken.png"), png, asImage));
  });
});

describe("rider_kyc/", () => {
  it("lets a rider upload and read their own documents", async () => {
    await assertSucceeds(uploadBytes(ref(user("r1"), "rider_kyc/r1/nida.png"), png, asImage));
    await assertSucceeds(getBytes(ref(user("r1"), "rider_kyc/r1/nida.png")));
  });

  it("hides documents from other riders and the public, not from admins", async () => {
    await seed("rider_kyc/r1/nida.png");
    await assertFails(getBytes(ref(user("r2"), "rider_kyc/r1/nida.png")));
    await assertFails(getBytes(ref(anon(), "rider_kyc/r1/nida.png")));
    await assertSucceeds(getBytes(ref(user("adm", { admin: true }), "rider_kyc/r1/nida.png")));
  });

  it("stops a rider writing into someone else's folder", async () => {
    await assertFails(uploadBytes(ref(user("r2"), "rider_kyc/r1/nida.png"), png, asImage));
  });
});

describe("everything else", () => {
  it("is closed", async () => {
    await assertFails(uploadBytes(ref(user("u1"), "anything/x.png"), png, asImage));
    await seed("anything/x.png");
    await assertFails(getBytes(ref(user("u1"), "anything/x.png")));
  });
});
