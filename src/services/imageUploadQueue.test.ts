jest.mock("react-native", () => ({
  Platform: { OS: "android" },
  NativeModules: { NotificationModule: { getImageUploadState: jest.fn() } },
}));

import { NativeModules } from "react-native";
import { getUploadQueueState, uploadFailureText, uploadOutcome } from "./imageUploadQueue";

const native = NativeModules.NotificationModule as { getImageUploadState: jest.Mock };

test("only a 2xx counts as uploaded", () => {
  expect(uploadOutcome(200)).toBe("uploaded");
  expect(uploadOutcome(204)).toBe("uploaded");
});

test("400, 403 and 409 can't pass by retrying", () => {
  for (const status of [400, 403, 409]) expect(uploadOutcome(status)).toBe("rejected");
});

test("no internet, server errors, rate limits and a wrong key keep retrying", () => {
  for (const status of [null, 401, 429, 500, 502, 503]) expect(uploadOutcome(status)).toBe("retry");
});

test("reads the native queue state", async () => {
  native.getImageUploadState.mockResolvedValue(
    JSON.stringify({ pending: { watermarkId: "w1" }, result: { state: "failed", watermarkId: "w0", reason: "409", at: 5 } })
  );
  expect(await getUploadQueueState()).toEqual({
    pending: { watermarkId: "w1" },
    result: { state: "failed", watermarkId: "w0", reason: "409", at: 5 },
  });
});

test("an unreadable queue state counts as empty", async () => {
  native.getImageUploadState.mockResolvedValue("not json");
  expect(await getUploadQueueState()).toEqual({ pending: null, result: null });
});

test("failure reasons read as plain sentences", () => {
  expect(uploadFailureText("409")).toBe("Another device already protected this photo.");
  expect(uploadFailureText("lost")).toBe("Its record was lost before it could upload.");
  expect(uploadFailureText("weird")).toBe("The upload didn't go through.");
});
