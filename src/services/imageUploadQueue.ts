import { NativeModules, Platform } from "react-native";

// A protected photo's signed payload that couldn't reach the registry waits here.
// The native ImageUploadWorker (withThreatLensConfig.js) sends it when the phone is
// online, even with the app closed. Only one payload waits at a time.

export interface UploadResult {
  state: "uploaded" | "failed" | "stopped";
  watermarkId: string;
  // "400", "403", "409", "lost" or "stopped".
  reason: string;
  at: number;
}

export interface UploadQueueState {
  pending: { watermarkId: string } | null;
  result: UploadResult | null;
}

const EMPTY: UploadQueueState = { pending: null, result: null };

function nativeQueue() {
  return Platform.OS === "android" ? NativeModules.NotificationModule : undefined;
}

export function canQueueUploads(): boolean {
  return typeof nativeQueue()?.queueImageUpload === "function";
}

// What a store response means for the payload. null means it never reached the server.
export function uploadOutcome(status: number | null): "uploaded" | "retry" | "rejected" {
  if (status !== null && status >= 200 && status < 300) return "uploaded";
  // These won't pass by trying again: bad payload, blocked device, photo already taken.
  if (status === 400 || status === 403 || status === 409) return "rejected";
  // No internet, timeouts, server errors, rate limits, a wrong registry key.
  return "retry";
}

export function uploadFailureText(reason: string): string {
  switch (reason) {
    case "409":
      return "Another device already protected this photo.";
    case "403":
      return "This device isn't allowed to protect photos right now. It may have been blocked.";
    case "400":
      return "The server didn't accept the photo's record.";
    case "lost":
      return "Its record was lost before it could upload.";
    case "stopped":
      return "You stopped the upload.";
    default:
      return "The upload didn't go through.";
  }
}

export async function getUploadQueueState(): Promise<UploadQueueState> {
  const queue = nativeQueue();
  if (typeof queue?.getImageUploadState !== "function") return EMPTY;
  try {
    const parsed = JSON.parse(await queue.getImageUploadState()) as Partial<UploadQueueState>;
    return { pending: parsed.pending ?? null, result: parsed.result ?? null };
  } catch {
    return EMPTY;
  }
}

export async function queueUpload(url: string, authorization: string, body: string, watermarkId: string): Promise<void> {
  await nativeQueue().queueImageUpload(url, authorization, body, watermarkId);
}

// resetDelay: "Try now" starts over; on launch we only make sure the job exists.
export function retryUpload(resetDelay: boolean): void {
  nativeQueue()?.retryImageUpload?.(resetDelay);
}

// "Stop trying": drops the payload and leaves a "stopped" result for the card.
export async function stopUpload(): Promise<void> {
  await nativeQueue()?.stopImageUpload?.(true);
}

// "Clear all data": drops the payload and any result, leaving nothing behind.
export async function dropUpload(): Promise<void> {
  const queue = nativeQueue();
  await queue?.stopImageUpload?.(false);
  queue?.clearImageUploadResult?.();
}

export function clearUploadResult(): void {
  nativeQueue()?.clearImageUploadResult?.();
}
