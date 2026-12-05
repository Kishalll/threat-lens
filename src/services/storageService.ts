import * as SQLite from "expo-sqlite";
import type { BreachApiItem } from "./breachApiService";
import type { ScanResult } from "../types";

const DATABASE_NAME = "threatlens_secure.db";

const DATABASE_SCHEMA_SQL = `
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS credentials (
    id TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    type TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS seen_breach_ids (
    id TEXT PRIMARY KEY,
    timestamp INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS watermark_log (
    uuid TEXT PRIMARY KEY,
    timestamp INTEGER NOT NULL,
    original_filename TEXT
  );

  CREATE TABLE IF NOT EXISTS scan_results (
    id TEXT PRIMARY KEY,
    classification TEXT,
    confidence INTEGER,
    messagePreview TEXT,
    timestamp INTEGER NOT NULL,
    redFlags TEXT NOT NULL DEFAULT '[]',
    suggestedActions TEXT NOT NULL DEFAULT '[]',
    explanation TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS acted_suggestions (
    suggestion_id TEXT PRIMARY KEY,
    acted_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS breach_cache (
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

const SETTINGS_ROW_KEY = "settings";

let db: SQLite.SQLiteDatabase | null = null;
let dbInitPromise: Promise<SQLite.SQLiteDatabase> | null = null;
let credentialsWriteQueue: Promise<void> = Promise.resolve();
let breachCacheWriteQueue: Promise<void> = Promise.resolve();

function isInvalidDatabaseHandleError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes("nativedatabase.prepareasync") ||
    message.includes("nullpointerexception")
  );
}

async function openAndInitializeDatabase(): Promise<SQLite.SQLiteDatabase> {
  const openedDb = await SQLite.openDatabaseAsync(DATABASE_NAME);
  await openedDb.execAsync(DATABASE_SCHEMA_SQL);
  await openedDb.execAsync(`
    ALTER TABLE scan_results ADD COLUMN redFlags TEXT NOT NULL DEFAULT '[]';
  `).catch(() => {
    // Column already exists on upgraded installs.
  });
  await openedDb.execAsync(`
    ALTER TABLE scan_results ADD COLUMN suggestedActions TEXT NOT NULL DEFAULT '[]';
  `).catch(() => {
    // Column already exists on upgraded installs.
  });
  await openedDb.execAsync(`
    ALTER TABLE scan_results ADD COLUMN explanation TEXT NOT NULL DEFAULT '';
  `).catch(() => {
    // Column already exists on upgraded installs.
  });
  // SPAM was dropped as a category; clear old results that used it.
  await openedDb.execAsync(`DELETE FROM scan_results WHERE classification = 'SPAM';`);
  return openedDb;
}

async function ensureDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (db) {
    return db;
  }

  if (!dbInitPromise) {
    dbInitPromise = openAndInitializeDatabase()
      .then((openedDb) => {
        db = openedDb;
        console.log("Database initialized successfully.");
        return openedDb;
      })
      .catch((error) => {
        db = null;
        console.error("Database initialization failed", error);
        throw error;
      })
      .finally(() => {
        dbInitPromise = null;
      });
  }

  return dbInitPromise;
}

async function withDatabase<T>(
  task: (database: SQLite.SQLiteDatabase) => Promise<T>
): Promise<T> {
  const firstDb = await ensureDatabase();

  try {
    return await task(firstDb);
  } catch (error) {
    if (!isInvalidDatabaseHandleError(error)) {
      throw error;
    }

    // Re-open once when native DB handle becomes invalid after app/runtime transitions.
    db = null;
    const recoveredDb = await ensureDatabase();
    return task(recoveredDb);
  }
}

function enqueueCredentialsWrite(task: () => Promise<void>): Promise<void> {
  credentialsWriteQueue = credentialsWriteQueue
    .catch(() => {
      // Swallow previous write failures so future writes can proceed.
    })
    .then(task);

  return credentialsWriteQueue;
}

function enqueueBreachCacheWrite(task: () => Promise<void>): Promise<void> {
  breachCacheWriteQueue = breachCacheWriteQueue
    .catch(() => {
      // Swallow previous write failures so future writes can proceed.
    })
    .then(task);

  return breachCacheWriteQueue;
}

export type StoredCredential = {
  id: string;
  value: string;
  type: "email" | "username";
};

export async function initDatabase() {
  await ensureDatabase();
}

export async function insertCredential(id: string, value: string, type: string) {
  await enqueueCredentialsWrite(async () => {
    await withDatabase(async (database) => {
      await database.runAsync(
        "INSERT OR REPLACE INTO credentials (id, value, type) VALUES (?, ?, ?)",
        [id, value, type]
      );
    });
  });
}

export async function getCredentials(): Promise<StoredCredential[]> {
  const allRows = await withDatabase((database) =>
    database.getAllAsync("SELECT * FROM credentials")
  );
  return allRows
    .map((row) => {
      const typed = row as { id?: unknown; value?: unknown; type?: unknown };
      if (
        typeof typed.id !== "string" ||
        typeof typed.value !== "string" ||
        (typed.type !== "email" && typed.type !== "username")
      ) {
        return null;
      }

      return {
        id: typed.id,
        value: typed.value,
        type: typed.type,
      };
    })
    .filter((row): row is StoredCredential => row !== null);
}

export async function replaceCredentials(credentials: StoredCredential[]): Promise<void> {
  await enqueueCredentialsWrite(async () => {
    await withDatabase(async (database) => {
      await database.runAsync("DELETE FROM credentials");
      for (const credential of credentials) {
        await database.runAsync(
          "INSERT OR REPLACE INTO credentials (id, value, type) VALUES (?, ?, ?)",
          [credential.id, credential.value, credential.type]
        );
      }
    });
  });
}

export async function getCachedBreaches(): Promise<BreachApiItem[]> {
  const rows = await withDatabase((database) =>
    database.getAllAsync("SELECT payload FROM breach_cache")
  );
  return rows
    .map((row) => {
      const typed = row as { payload?: unknown };
      if (typeof typed.payload !== "string") {
        return null;
      }

      try {
        return JSON.parse(typed.payload) as BreachApiItem;
      } catch {
        return null;
      }
    })
    .filter((item): item is BreachApiItem => item !== null);
}

export async function replaceCachedBreaches(breaches: BreachApiItem[]): Promise<void> {
  await enqueueBreachCacheWrite(async () => {
    const now = Date.now();
    await withDatabase(async (database) => {
      await database.runAsync("DELETE FROM breach_cache");
      for (const breach of breaches) {
        await database.runAsync(
          "INSERT INTO breach_cache (id, payload, updated_at) VALUES (?, ?, ?)",
          [breach.id, JSON.stringify(breach), now]
        );
      }
    });
  });
}

export async function insertScanResult(result: ScanResult): Promise<void> {
  await withDatabase(async (database) => {
    await database.runAsync(
      "INSERT OR REPLACE INTO scan_results (id, classification, confidence, messagePreview, timestamp, redFlags, suggestedActions, explanation) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [
        result.id,
        result.classification,
        result.confidence,
        result.messagePreview,
        result.timestamp,
        JSON.stringify(result.redFlags),
        JSON.stringify(result.suggestedActions),
        result.explanation,
      ]
    );
  });
}

function toScanResult(row: Record<string, unknown>): ScanResult {
  return {
    id: row.id as string,
    classification: row.classification as ScanResult["classification"],
    confidence: row.confidence as number,
    messagePreview: row.messagePreview as string,
    timestamp: row.timestamp as number,
    redFlags: JSON.parse(row.redFlags as string),
    suggestedActions: JSON.parse(row.suggestedActions as string),
    explanation: row.explanation as string,
  };
}

export async function getAllScanResults(): Promise<ScanResult[]> {
  const rows = await withDatabase((database) =>
    database.getAllAsync("SELECT * FROM scan_results ORDER BY timestamp DESC")
  );

  return rows.map((row) => toScanResult(row as Record<string, unknown>));
}

export async function getScanResult(id: string): Promise<ScanResult | null> {
  const row = await withDatabase((database) =>
    database.getFirstAsync("SELECT * FROM scan_results WHERE id = ?", [id])
  );
  if (!row) return null;
  return toScanResult(row as Record<string, unknown>);
}

// Everything the app has saved in its database, for "Clear all data".
export async function clearAllTables(): Promise<void> {
  await withDatabase((database) =>
    database.execAsync(`
      DELETE FROM scan_results;
      DELETE FROM credentials;
      DELETE FROM seen_breach_ids;
      DELETE FROM watermark_log;
      DELETE FROM acted_suggestions;
      DELETE FROM breach_cache;
      DELETE FROM app_settings;
    `)
  );
}

export async function deleteAllScanResults(): Promise<void> {
  await withDatabase((database) => database.runAsync("DELETE FROM scan_results"));
}

export async function deleteScanResultsBefore(timestamp: number): Promise<void> {
  await withDatabase((database) => database.runAsync("DELETE FROM scan_results WHERE timestamp < ?", [timestamp]));
}

export async function getSettingsJson(): Promise<string | null> {
  const row = await withDatabase((database) =>
    database.getFirstAsync("SELECT value FROM app_settings WHERE key = ?", [SETTINGS_ROW_KEY])
  );
  const value = (row as { value?: unknown } | null)?.value;
  return typeof value === "string" ? value : null;
}

export async function saveSettingsJson(json: string): Promise<void> {
  await withDatabase((database) =>
    database.runAsync("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)", [SETTINGS_ROW_KEY, json])
  );
}

export async function insertActedSuggestion(suggestionId: string): Promise<void> {
  await withDatabase(async (database) => {
    await database.runAsync(
      "INSERT OR REPLACE INTO acted_suggestions (suggestion_id, acted_at) VALUES (?, ?)",
      [suggestionId, Date.now()]
    );
  });
}

export async function getActedSuggestionIds(): Promise<Set<string>> {
  const rows = await withDatabase((database) =>
    database.getAllAsync("SELECT suggestion_id FROM acted_suggestions")
  );
  const actedIds = new Set<string>();
  for (const row of rows) {
    const suggestionId = (row as { suggestion_id?: unknown }).suggestion_id;
    if (typeof suggestionId === "string") {
      actedIds.add(suggestionId);
    }
  }
  return actedIds;
}

// One row per protected photo whose record reached the registry. Keyed by watermark ID,
// so the same photo is never counted twice.
export async function insertProtectedImage(watermarkId: string): Promise<void> {
  await withDatabase((database) =>
    database.runAsync("INSERT OR IGNORE INTO watermark_log (uuid, timestamp) VALUES (?, ?)", [watermarkId, Date.now()])
  );
}

export async function countProtectedImages(): Promise<number> {
  const row = await withDatabase((database) =>
    database.getFirstAsync("SELECT COUNT(*) AS count FROM watermark_log")
  );
  const count = Number((row as { count?: unknown } | null)?.count);
  return Number.isFinite(count) ? count : 0;
}
