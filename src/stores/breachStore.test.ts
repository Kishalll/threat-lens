import type { BreachApiItem } from "../services/breachApiService";

jest.mock("react-native-get-random-values", () => ({}));
jest.mock("uuid", () => ({ v4: () => "test-id" }));
jest.mock("../services/breachDomainService", () => ({ executeBreachScan: jest.fn() }));
jest.mock("../services/notificationService", () => ({ sendLocalNotification: jest.fn() }));
jest.mock("../services/nimService", () => ({ generateBreachGuidance: jest.fn() }));
jest.mock("../services/storageService", () => ({
  replaceCachedBreaches: jest.fn().mockResolvedValue(undefined),
  replaceCredentials: jest.fn().mockResolvedValue(undefined),
  getActedSuggestionIds: jest.fn().mockResolvedValue(new Set<string>()),
  insertActedSuggestion: jest.fn().mockResolvedValue(undefined),
}));

import { executeBreachScan } from "../services/breachDomainService";
import { replaceCachedBreaches } from "../services/storageService";
import { useBreachStore } from "./breachStore";
import { useDashboardStore } from "./dashboardStore";

const mockExecuteBreachScan = executeBreachScan as jest.MockedFunction<typeof executeBreachScan>;

const savedBreach: BreachApiItem = {
  id: "Canva::a@b.com",
  name: "Canva",
  domain: "canva.com",
  date: "2019-05-01T00:00:00.000Z",
  description: "Leaked",
  dataClasses: ["Email"],
  matchedCredential: "a@b.com",
  source: "XposedOrNot",
  resolved: true,
  aiGuidance: '{"summary":"s","actionItems":["a"],"isFallback":false}',
};

test("a failed scan keeps the saved breaches and shows the error", async () => {
  useBreachStore.setState({
    credentials: [{ id: "c1", value: "a@b.com", type: "email" }],
    breaches: [savedBreach],
    isScanning: false,
    scanError: null,
  });
  useDashboardStore.getState().updateDashboardData({ activeBreachesCount: 1 });
  mockExecuteBreachScan.mockRejectedValue(new Error("Couldn't reach XposedOrNot."));

  await useBreachStore.getState().runScan();

  const state = useBreachStore.getState();
  expect(state.breaches).toEqual([savedBreach]);
  expect(state.isScanning).toBe(false);
  expect(state.scanError).toBe("Couldn't check for breaches. Check your internet and try again.");
  expect(replaceCachedBreaches).not.toHaveBeenCalled();
  expect(useDashboardStore.getState().activeBreachesCount).toBe(1);
});
