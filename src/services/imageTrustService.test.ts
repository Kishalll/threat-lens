import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";

jest.mock("react-native-get-random-values", () => ({}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));
jest.mock("expo-file-system/legacy", () => ({
  readAsStringAsync: jest.fn().mockResolvedValue("AAAA"),
  EncodingType: { Base64: "base64" },
}));
jest.mock("expo-image-manipulator", () => ({}));
jest.mock("expo-constants", () => ({ __esModule: true, default: { expoConfig: {} } }));
jest.mock("react-native", () => ({ Platform: { OS: "android", Version: 35, constants: {} } }));
jest.mock("uuid", () => ({ v4: () => "id" }));
// A flat grey 16x16 image: its dHash is all zeros, matching the watermark below.
jest.mock("jpeg-js", () => ({
  __esModule: true,
  default: {
    decode: () => ({ width: 16, height: 16, data: new Uint8Array(16 * 16 * 4).fill(128) }),
    encode: jest.fn(),
  },
}));
jest.mock("../utils/dctWatermark", () => ({
  extractDctWatermark: () => ({ watermarkHex: "1234567890abcdef0000000000000000", confidence: 1 }),
  embedDctWatermark: jest.fn(),
}));

import { verifySignedImage } from "./imageTrustService";
import type { SignedImagePayload } from "../types/imageTrust";

const WATERMARK = "1234567890abcdef0000000000000000";
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

function canonical(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v as object).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])
      );
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

// A payload signed the way the app signs one, with a cert from a test master key.
function makeSignedPayload(masterPriv: Uint8Array): SignedImagePayload {
  const devicePriv = p256.utils.randomSecretKey();
  const publicKey = b64(p256.getPublicKey(devicePriv, false));
  const cert = { v: 1, issuer: "ThreatLens Master CA", issuedAt: "2026-01-01T00:00:00.000Z", installID: "dev-1", publicKey };
  const certSig = p256.sign(sha256(utf8ToBytes(canonical(cert))), masterPriv, { prehash: false, format: "der" });
  const masterCert = b64(utf8ToBytes(canonical({ cert, sig: b64(certSig) })));

  const unsigned = {
    v: 1,
    installID: "dev-1",
    deviceModel: "test",
    appVersion: "1.0.0",
    appBuildNumber: 0,
    timestamp: "2026-01-01T00:00:00.000Z",
    sha256: "ab".repeat(32),
    phash: "0000000000000000",
    publicKey,
    masterCert,
    cloudVerifyURL: "https://verify.test",
    watermarkId: WATERMARK,
  };
  const signature = p256.sign(sha256(utf8ToBytes(canonical(unsigned))), devicePriv, { prehash: false });
  return { ...unsigned, signature: b64(signature) };
}

const response = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

const fetchMock = jest.fn();
let payload: SignedImagePayload;

beforeAll(() => {
  const masterPriv = p256.utils.randomSecretKey();
  process.env.EXPO_PUBLIC_MASTER_PUBLIC_KEY_PEM = b64(p256.getPublicKey(masterPriv, false));
  process.env.EXPO_PUBLIC_TRUST_REGISTRY_IMAGE_URL = "https://image.test";
  payload = makeSignedPayload(masterPriv);
  global.fetch = fetchMock as unknown as typeof fetch;
});

// Routes the two registry requests: image lookup, then the device block check.
function registry(lookup: () => Promise<Response>, deviceCheck?: () => Promise<Response>) {
  fetchMock.mockImplementation((url: string) =>
    url.startsWith("https://image.test") ? lookup() : deviceCheck!()
  );
}

test("no internet for the lookup gives OFFLINE and skips the signature checks", async () => {
  registry(() => Promise.reject(new TypeError("Network request failed")));

  const result = await verifySignedImage("file://photo.jpg");

  expect(result.status).toBe("OFFLINE");
  expect(result.summary).toContain("You're offline");
  expect(result.checks.cloudCheck).toBe("offline");
  expect(result.payload).toBeUndefined();
});

test("a server error on the lookup gives OFFLINE with the server wording", async () => {
  registry(() => Promise.resolve(response(503, {})));

  const result = await verifySignedImage("file://photo.jpg");

  expect(result.status).toBe("OFFLINE");
  expect(result.summary).toContain("couldn't reach the server");
  expect(result.details.join(" ")).toContain("HTTP 503");
});

test("a failed block check after a good record gives OFFLINE, never AUTHENTIC", async () => {
  registry(
    () => Promise.resolve(response(200, { ok: true, payload })),
    () => Promise.reject(new TypeError("Network request failed"))
  );

  const result = await verifySignedImage("file://photo.jpg");

  expect(result.status).toBe("OFFLINE");
  expect(result.summary).toContain("whether that device is blocked");
  expect(result.checks.signatureCheck).toBe(true);
  expect(result.checks.masterCertCheck).toBe(true);
});

test("a server error on the block check also gives OFFLINE", async () => {
  registry(
    () => Promise.resolve(response(200, { ok: true, payload })),
    () => Promise.resolve(response(500, {}))
  );

  const result = await verifySignedImage("file://photo.jpg");

  expect(result.status).toBe("OFFLINE");
  expect(result.summary).toContain("couldn't reach the server");
});

test("every check passing still gives AUTHENTIC", async () => {
  registry(
    () => Promise.resolve(response(200, { ok: true, payload })),
    () => Promise.resolve(response(200, { status: "ACTIVE", publicKeyMatch: true }))
  );

  const result = await verifySignedImage("file://photo.jpg");

  expect(result.status).toBe("AUTHENTIC");
  expect(result.checks.cloudCheck).toBe("passed");
});

test("online with no record stays INTEGRITY_VERIFIED", async () => {
  registry(() => Promise.resolve(response(404, {})));

  const result = await verifySignedImage("file://photo.jpg");

  expect(result.status).toBe("INTEGRITY_VERIFIED");
});
