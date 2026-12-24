/**
 * Zero-dependency content-addressed IndexedDB vault for Interleaf (`interleaf-vault` v2).
 *
 * - Stores `.leaf` texts deduplicated by SHA-1 hash in `blobs` so repeated snapshots
 *   and unchanged layers never duplicate multi-megabyte strings.
 * - Replaces the active commit index on save and prunes unreferenced blobs so 50 years
 *   of study stays compact instead of growing unboundedly.
 * - Caches immutable remote GitHub commit snapshots (`remote_snapshots`) for instant
 *   offline inline `.leaf` diffs and 1-click restores.
 * - Backwards-compatible with v1 records storing inline `source`.
 */

import type { SavedCommit, SavedOverlayLayer, SavedWorkspace } from "../storage";
import type { ObsidianFolderConfig, ObsidianFolderHandleLike } from "./obsidian-sync";

const DB_NAME = "interleaf-vault";
const DB_VERSION = 2;
const STORE_WORKSPACE = "workspace";
const STORE_COMMITS = "commits";
const STORE_SYNC = "sync";
const STORE_BLOBS = "blobs";
const STORE_REMOTE_SNAPSHOTS = "remote_snapshots";
const MAX_REMOTE_SNAPSHOT_CACHE = 200;

export interface IdbObsidianFolderRecord {
  readonly handle: ObsidianFolderHandleLike;
  readonly config: ObsidianFolderConfig;
}

export interface IdbVaultData {
  readonly workspace: SavedWorkspace | null;
  readonly commits: readonly SavedCommit[];
  readonly hasLegacyGithub: boolean;
  readonly obsidianFolder: IdbObsidianFolderRecord | null;
}

interface StoredLayerRef {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly editable?: boolean;
  readonly feedUrl?: string;
  readonly feedEtag?: string;
  readonly feedSyncedAt?: number;
  readonly sourceHash?: string;
  readonly source?: string;
}

interface StoredCommitRecord {
  readonly id: string;
  readonly message: string;
  readonly timestampSec: number;
  readonly seq?: number;
  readonly sourceHash?: string;
  readonly source?: string;
  readonly layers?: readonly StoredLayerRef[];
}

interface StoredWorkspaceRecord {
  readonly id: string;
  readonly sourceHash?: string;
  readonly source?: string;
  readonly primaryEnabled?: boolean;
  readonly layers?: readonly StoredLayerRef[];
  readonly commits?: readonly SavedCommit[];
  readonly currentChapter: string;
  readonly translation: "BSB" | "KJV";
  readonly viewV11n: "eng" | "org";
  readonly layout: "paragraph" | "vbv";
  readonly marginNotes?: SavedWorkspace["marginNotes"];
  readonly theme: "paper" | "ink";
  readonly font?: SavedWorkspace["font"];
  readonly orderMode?: SavedWorkspace["orderMode"];
  readonly rawCanonicalCursor?: number;
  readonly updatedAt?: number;
}

interface BlobRecord {
  readonly hash: string;
  readonly text: string;
}

interface RemoteSnapshotRecord {
  readonly key: string;
  readonly text: string;
  readonly fetchedAt: number;
}

const enc = new TextEncoder();
const hashCacheByText = new Map<string, string>();
const knownPersistedBlobHashes = new Set<string>();

/**
 * Computes a deterministic content hash (SHA-1 hex via Web Crypto when available,
 * falling back to 64-bit FNV-1a + length for non-secure local contexts).
 * Memoized by string identity so unchanged multi-megabyte commentary `.leaf` layers
 * never re-encode or re-hash on chapter scrolls or personal note edits.
 */
export async function contentHash(text: string): Promise<string> {
  const cached = hashCacheByText.get(text);
  if (cached !== undefined) return cached;
  let result: string | null = null;
  if (globalThis.crypto?.subtle?.digest) {
    try {
      const bytes = enc.encode(text);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await globalThis.crypto.subtle.digest("SHA-1", copy);
      const arr = new Uint8Array(digest);
      let hex = "";
      for (let i = 0; i < arr.length; i++) {
        hex += arr[i].toString(16).padStart(2, "0");
      }
      result = hex;
    } catch {
      // Fall through to deterministic pure-JS hash below
    }
  }
  if (result === null) {
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ ((c << 7) | (i & 0xff)), 0x01000193) >>> 0;
    }
    result = `fnv-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}-${text.length}`;
  }
  if (hashCacheByText.size >= 64) {
    const oldest = hashCacheByText.keys().next().value;
    if (oldest !== undefined) hashCacheByText.delete(oldest);
  }
  hashCacheByText.set(text, result);
  return result;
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
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS, { keyPath: "hash" });
        }
        if (!db.objectStoreNames.contains(STORE_REMOTE_SNAPSHOTS)) {
          db.createObjectStore(STORE_REMOTE_SNAPSHOTS, { keyPath: "key" });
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

function resolveLayers(
  raw: readonly StoredLayerRef[] | undefined,
  blobs: ReadonlyMap<string, string>,
): SavedOverlayLayer[] {
  if (!raw || raw.length === 0) return [];
  return raw.map((l) => ({
    id: l.id,
    name: l.name,
    enabled: l.enabled,
    ...(l.editable ? { editable: true } : {}),
    ...(l.feedUrl ? { feedUrl: l.feedUrl } : {}),
    ...(l.feedEtag ? { feedEtag: l.feedEtag } : {}),
    ...(typeof l.feedSyncedAt === "number" ? { feedSyncedAt: l.feedSyncedAt } : {}),
    source: l.sourceHash ? (blobs.get(l.sourceHash) ?? l.source ?? "") : (l.source ?? ""),
  }));
}

export async function loadIdbVault(): Promise<IdbVaultData | null> {
  const db = await openVaultDb();
  if (!db) return null;
  try {
    const stores = [STORE_WORKSPACE, STORE_COMMITS, STORE_SYNC, STORE_BLOBS].filter((s) =>
      db.objectStoreNames.contains(s),
    );
    const tx = db.transaction(stores, "readonly");
    const wsRecord = (await idbRequest(tx.objectStore(STORE_WORKSPACE).get("primary"))) as
      | StoredWorkspaceRecord
      | undefined;
    const rawCommits = (await idbRequest(tx.objectStore(STORE_COMMITS).getAll())) as
      | StoredCommitRecord[]
      | undefined;
    const syncRecord = await idbRequest(tx.objectStore(STORE_SYNC).get("github"));
    const obsRecord = (await idbRequest(tx.objectStore(STORE_SYNC).get("obsidian-folder"))) as
      | { id: string; handle?: ObsidianFolderHandleLike; config?: ObsidianFolderConfig }
      | undefined;
    const rawBlobs = db.objectStoreNames.contains(STORE_BLOBS)
      ? ((await idbRequest(tx.objectStore(STORE_BLOBS).getAll())) as BlobRecord[] | undefined)
      : [];

    const blobMap = new Map<string, string>();
    for (const b of rawBlobs ?? []) {
      blobMap.set(b.hash, b.text);
    }

    const commits: SavedCommit[] = (rawCommits ?? [])
      .sort((a, b) => (a.seq ?? a.timestampSec) - (b.seq ?? b.timestampSec))
      .map((c) => ({
        id: c.id,
        message: c.message,
        timestampSec: c.timestampSec,
        source: c.sourceHash ? (blobMap.get(c.sourceHash) ?? c.source ?? "") : (c.source ?? ""),
        layers: resolveLayers(c.layers, blobMap),
      }));

    const wsSource = wsRecord
      ? wsRecord.sourceHash
        ? (blobMap.get(wsRecord.sourceHash) ?? wsRecord.source ?? "")
        : (wsRecord.source ?? "")
      : "";

    const workspace: SavedWorkspace | null = wsRecord
      ? {
          source: wsSource,
          ...(wsRecord.primaryEnabled !== undefined ? { primaryEnabled: wsRecord.primaryEnabled } : {}),
          layers: resolveLayers(wsRecord.layers, blobMap),
          commits: commits.length > 0 ? commits : wsRecord.commits,
          currentChapter: wsRecord.currentChapter,
          translation: wsRecord.translation,
          viewV11n: wsRecord.viewV11n,
          layout: wsRecord.layout,
          marginNotes: wsRecord.marginNotes,
          theme: wsRecord.theme,
          font: wsRecord.font,
          orderMode: wsRecord.orderMode,
          ...(typeof wsRecord.rawCanonicalCursor === "number"
            ? { rawCanonicalCursor: wsRecord.rawCanonicalCursor }
            : {}),
        }
      : null;

    return {
      workspace,
      commits,
      hasLegacyGithub: Boolean(syncRecord),
      obsidianFolder:
        obsRecord?.handle && obsRecord?.config
          ? { handle: obsRecord.handle, config: obsRecord.config }
          : null,
    };
  } catch {
    return null;
  }
}

export async function saveIdbWorkspace(payload: SavedWorkspace): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  try {
    // Compute content hashes BEFORE opening the IDB transaction (transactions auto-close across awaits!)
    const neededBlobs = new Map<string, string>();
    const addBlob = async (text: string): Promise<string> => {
      const h = await contentHash(text);
      if (!neededBlobs.has(h)) neededBlobs.set(h, text);
      return h;
    };

    const wsSourceHash = await addBlob(payload.source);
    const wsLayers: StoredLayerRef[] = [];
    for (const l of payload.layers ?? []) {
      wsLayers.push({
        id: l.id,
        name: l.name,
        enabled: l.enabled,
        ...(l.editable ? { editable: true } : {}),
        ...(l.feedUrl ? { feedUrl: l.feedUrl } : {}),
        ...(l.feedEtag ? { feedEtag: l.feedEtag } : {}),
        ...(typeof l.feedSyncedAt === "number" ? { feedSyncedAt: l.feedSyncedAt } : {}),
        sourceHash: await addBlob(l.source),
      });
    }

    const commitRecords: StoredCommitRecord[] = [];
    if (payload.commits && payload.commits.length > 0) {
      for (let i = 0; i < payload.commits.length; i++) {
        const c = payload.commits[i];
        const layerRefs: StoredLayerRef[] = [];
        for (const l of c.layers) {
          layerRefs.push({
            id: l.id,
            name: l.name,
            enabled: l.enabled,
            ...(l.editable ? { editable: true } : {}),
            ...(l.feedUrl ? { feedUrl: l.feedUrl } : {}),
            ...(l.feedEtag ? { feedEtag: l.feedEtag } : {}),
            ...(typeof l.feedSyncedAt === "number" ? { feedSyncedAt: l.feedSyncedAt } : {}),
            sourceHash: await addBlob(l.source),
          });
        }
        commitRecords.push({
          id: c.id,
          message: c.message,
          timestampSec: c.timestampSec,
          seq: c.timestampSec * 1000 + i,
          sourceHash: await addBlob(c.source),
          layers: layerRefs,
        });
      }
    }

    const tx = db.transaction([STORE_WORKSPACE, STORE_COMMITS, STORE_BLOBS], "readwrite");
    const wsStore = tx.objectStore(STORE_WORKSPACE);
    const commitStore = tx.objectStore(STORE_COMMITS);
    const blobStore = tx.objectStore(STORE_BLOBS);

    wsStore.put({
      id: "primary",
      sourceHash: wsSourceHash,
      ...(payload.primaryEnabled !== undefined ? { primaryEnabled: payload.primaryEnabled } : {}),
      layers: wsLayers,
      currentChapter: payload.currentChapter,
      translation: payload.translation,
      viewV11n: payload.viewV11n,
      layout: payload.layout,
      marginNotes: payload.marginNotes,
      theme: payload.theme,
      font: payload.font,
      orderMode: payload.orderMode,
      ...(typeof payload.rawCanonicalCursor === "number"
        ? { rawCanonicalCursor: payload.rawCanonicalCursor }
        : {}),
      updatedAt: Date.now(),
    } satisfies StoredWorkspaceRecord);

    if (payload.commits) {
      // Replace commit list cleanly so pruned commits do not linger forever
      commitStore.clear();
      for (const rec of commitRecords) {
        commitStore.put(rec);
      }
    }

    // Upsert only blobs not already persisted in this session, and prune unreferenced blobs
    for (const [hash, text] of neededBlobs) {
      if (!knownPersistedBlobHashes.has(hash)) {
        blobStore.put({ hash, text } satisfies BlobRecord);
        knownPersistedBlobHashes.add(hash);
      }
    }
    if (payload.commits) {
      const existingKeys = (await idbRequest(blobStore.getAllKeys())) as string[];
      for (const key of existingKeys) {
        if (!neededBlobs.has(key)) {
          blobStore.delete(key);
          knownPersistedBlobHashes.delete(key);
        }
      }
    }

    await txDone(tx);
  } catch {
    // Gracefully ignore storage quota / private-mode IndexedDB errors
  }
}

export async function clearLegacyIdbGitHubConfig(): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  try {
    const tx = db.transaction([STORE_SYNC], "readwrite");
    tx.objectStore(STORE_SYNC).delete("github");
    await txDone(tx);
  } catch {
    // Gracefully ignore private-mode IndexedDB errors
  }
}

export async function saveIdbObsidianFolder(record: IdbObsidianFolderRecord | null): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  try {
    const tx = db.transaction([STORE_SYNC], "readwrite");
    const store = tx.objectStore(STORE_SYNC);
    if (record === null) {
      store.delete("obsidian-folder");
    } else {
      store.put({
        id: "obsidian-folder",
        handle: record.handle,
        config: record.config,
        updatedAt: Date.now(),
      });
    }
    await txDone(tx);
  } catch {
    // Gracefully ignore private-mode IndexedDB errors
  }
}

const memRemoteSnapshotCache = new Map<string, string>();

export async function loadCachedRemoteSnapshot(key: string): Promise<string | null> {
  const mem = memRemoteSnapshotCache.get(key);
  if (mem !== undefined) return mem;
  const db = await openVaultDb();
  if (!db || !db.objectStoreNames.contains(STORE_REMOTE_SNAPSHOTS)) return null;
  try {
    const tx = db.transaction([STORE_REMOTE_SNAPSHOTS], "readonly");
    const rec = (await idbRequest(tx.objectStore(STORE_REMOTE_SNAPSHOTS).get(key))) as
      | RemoteSnapshotRecord
      | undefined;
    if (rec) {
      memRemoteSnapshotCache.set(key, rec.text);
      return rec.text;
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveCachedRemoteSnapshot(key: string, text: string): Promise<void> {
  memRemoteSnapshotCache.set(key, text);
  const db = await openVaultDb();
  if (!db || !db.objectStoreNames.contains(STORE_REMOTE_SNAPSHOTS)) return;
  try {
    const tx = db.transaction([STORE_REMOTE_SNAPSHOTS], "readwrite");
    const store = tx.objectStore(STORE_REMOTE_SNAPSHOTS);
    store.put({ key, text, fetchedAt: Date.now() } satisfies RemoteSnapshotRecord);
    const all = (await idbRequest(store.getAll())) as RemoteSnapshotRecord[];
    if (all.length > MAX_REMOTE_SNAPSHOT_CACHE) {
      all.sort((a, b) => a.fetchedAt - b.fetchedAt);
      for (const old of all.slice(0, all.length - MAX_REMOTE_SNAPSHOT_CACHE)) {
        store.delete(old.key);
      }
    }
    await txDone(tx);
  } catch {
    // Ignore cache write errors
  }
}
