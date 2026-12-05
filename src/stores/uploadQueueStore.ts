import { create } from "zustand";
import {
  clearUploadResult,
  getUploadQueueState,
  retryUpload,
  stopUpload,
  type UploadResult,
} from "../services/imageUploadQueue";
import { useDashboardStore } from "./dashboardStore";

interface UploadQueueStoreState {
  pending: { watermarkId: string } | null;
  // A failed or stopped upload, shown until the user dismisses it.
  result: UploadResult | null;
  // Bumped when an upload finishes, so Shield can say so.
  lastUploadedAt: number;
  refresh: () => Promise<void>;
  retryNow: () => void;
  stop: () => Promise<void>;
  dismiss: () => void;
}

export const useUploadQueueStore = create<UploadQueueStoreState>()((set, get) => ({
  pending: null,
  result: null,
  lastUploadedAt: 0,

  refresh: async () => {
    const { pending, result } = await getUploadQueueState();
    if (result?.state === "uploaded") {
      // Count it once, then forget it; nothing to show beyond a toast.
      await useDashboardStore.getState().recordProtectedImage(result.watermarkId);
      clearUploadResult();
      set({ pending, result: null, lastUploadedAt: Date.now() });
      return;
    }
    set({ pending, result });
  },

  retryNow: () => retryUpload(true),

  stop: async () => {
    await stopUpload();
    await get().refresh();
  },

  dismiss: () => {
    clearUploadResult();
    set({ result: null });
  },
}));
