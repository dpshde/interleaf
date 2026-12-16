/**
 * Zero-dependency IndexedDB durable local cache for Interleaf.
 *
 * Replaces the 5 MB / 25-commit `localStorage` ceiling so a 50-year `study.leaf`
 * (2-3 MB + full commit history) and GitHub sync metadata persist reliably offline
 * across reloads without silent quota truncation.
 */

import type { SavedCommit, SavedWorkspace } from "../storage";
import type { GitHubSyncConfig } from "./github-sync";

const DB_NAME = "interleaf-vault";
const DB_VERSION = 1;
const STORE_WORKSPACE = "workspace";
const STORE_COMMITS = "commits";
const STORE_SYNC = "sync";

export interface IdbVaultData {
  readonly workspace: SavedWorkspace | null;
  readonly commits: readonly SavedCommit[];
  readonly github: GitHubSyncConfig | null;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof globalThis.indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_WORKSPACE)) {
          db.createObjectStore(STORE_WORKSPACE, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_COMMITS)) {
          db.createObjectStore(STORE_COMMITS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_SYNC)) {
          db.createObjectStore(STORE_SYNC, { keyPath: "id" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function loadIdbVault(): Promise<IdbVaultData | null> {
  const db = await openVaultDb();
  if (!db) return null;
  try {
    const tx = db.transaction([STORE_WORKSPACE, STORE_COMMITS, STORE_SYNC], "readonly");
    const wsRecord = (await idbRequest(tx.objectStore(STORE_WORKSPACE).get("primary"))) as
      | ({ id: string } & SavedWorkspace)
      | undefined;
    const rawCommits = (await idbRequest(tx.objectStore(STORE_COMMITS).getAll())) as
      | Array<SavedCommit & { seq?: number }>
      | undefined;
    const syncRecord = (await idbRequest(tx.objectStore(STORE_SYNC).get("github"))) as
      | { id: string; config: GitHubSyncConfig }
      | undefined;

    const commits = (rawCommits ?? [])
      .sort((a, b) => (a.seq ?? a.timestampSec) - (b.seq ?? b.timestampSec))
      .map(({ id, message, timestampSec, source, layers }) => ({
        id,
        message,
        timestampSec,
        source,
        layers,
      }));

    const workspace = wsRecord
      ? {
          source: wsRecord.source,
          layers: wsRecord.layers,
          commits: commits.length > 0 ? commits : wsRecord.commits,
          currentChapter: wsRecord.currentChapter,
          translation: wsRecord.translation,
          viewV11n: wsRecord.viewV11n,
          layout: wsRecord.layout,
          theme: wsRecord.theme,
          font: wsRecord.font,
          orderMode: wsRecord.orderMode,
        }
      : null;

    return {
      workspace,
      commits,
      github: syncRecord?.config ?? null,
    };
  } catch {
    return null;
  }
}

export async function saveIdbWorkspace(payload: SavedWorkspace): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  try {
    const tx = db.transaction([STORE_WORKSPACE, STORE_COMMITS], "readwrite");
    const wsStore = tx.objectStore(STORE_WORKSPACE);
    const { commits, ...rest } = payload;
    wsStore.put({
      id: "primary",
      ...rest,
      updatedAt: Date.now(),
    });
    if (commits && commits.length > 0) {
      const commitStore = tx.objectStore(STORE_COMMITS);
      for (let i = 0; i < commits.length; i++) {
        const c = commits[i];
        commitStore.put({ ...c, seq: c.timestampSec * 1000 + i });
      }
    }
    await txDone(tx);
  } catch {
    // Gracefully ignore storage quota / private-mode IndexedDB errors
  }
}

export async function saveIdbGitHubConfig(config: GitHubSyncConfig | null): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  try {
    const tx = db.transaction([STORE_SYNC], "readwrite");
    const store = tx.objectStore(STORE_SYNC);
    if (config === null) {
      store.delete("github");
    } else {
      store.put({ id: "github", config, updatedAt: Date.now() });
    }
    await txDone(tx);
  } catch {
    // Gracefully ignore private-mode IndexedDB errors
  }
}
