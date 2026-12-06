jest.mock("react-native-get-random-values", () => ({}));
jest.mock("uuid", () => ({ v4: () => "id" }));
jest.mock("./secureKeyService", () => ({
  getActiveNimKey: jest.fn().mockResolvedValue({ key: "test-key", source: "yours" }),
}));
jest.mock("openai", () => {
  const create = jest.fn();
  return { __esModule: true, default: jest.fn(() => ({ chat: { completions: { create } } })), create };
});

import { classifyMessage } from "./nimService";
import scannerPrompt from "../constants/scannerPrompt";

const create = jest.requireMock("openai").create as jest.Mock;

test("the scanner sends the shared prompt and schema the killed-app worker also uses", async () => {
  create.mockResolvedValue({
    choices: [{ message: { content: JSON.stringify({ classification: "PROMO", confidence: 90, explanation: "An offer.", red_flags: [], suggested_actions: [] }) } }],
  });

  const result = await classifyMessage("Flat 60% off on sneakers this weekend only");

  const body = create.mock.calls[0][0];
  expect(body.messages[0]).toEqual({ role: "system", content: scannerPrompt.SCANNER_SYSTEM_PROMPT });
  expect(body.response_format.json_schema.schema).toEqual(scannerPrompt.SCANNER_JSON_SCHEMA);
  expect(result.classification).toBe("PROMO");
});
