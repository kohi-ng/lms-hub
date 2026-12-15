import { api } from '../api.js';
import { cloneJson, countDocItems, normalizeDoc, resolveDraftConflict, serializeDoc } from './model.js';

const DB_NAME = 'lms_wb';
const DB_VERSION = 1;
const STORE_DRAFTS = 'drafts';
const STORE_BACKUPS = 'backups';
const MAX_BACKUPS_PER_KEY = 3;
const LOCAL_DEBOUNCE_MS = 600;
const SERVER_IDLE_MS = 2500;
const SERVER_MAX_WAIT_MS = 15000;
const KEEPALIVE_MAX_BYTES = 58 * 1024;

const memoryDrafts = new Map();
const memoryBackups = new Map();
let dbPromise = null;
let idbBlocked = false;

function openDb() {
  if (idbBlocked || typeof indexedDB === 'undefined') {
    idbBlocked = true;
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
          db.createObjectStore(STORE_DRAFTS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_BACKUPS)) {
          const bStore = db.createObjectStore(STORE_BACKUPS, { keyPath: 'id' });
          bStore.createIndex('by_key', 'key', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        idbBlocked = true;
        resolve(null);
      };
      req.onblocked = () => {
        idbBlocked = true;
        resolve(null);
      };
    } catch (_err) {
      idbBlocked = true;
      resolve(null);
    }
  });
  return dbPromise;
}

export function isIndexedDbAvailable() {
  return !idbBlocked && typeof indexedDB !== 'undefined';
}

export function makeDraftKey(attemptId, qid) {
  return `${attemptId}:${qid}`;
}

export async function readLocalDraft(key) {
  const db = await openDb();
  if (!db) return memoryDrafts.get(key) || null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_DRAFTS, 'readonly');
      const req = tx.objectStore(STORE_DRAFTS).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(memoryDrafts.get(key) || null);
    } catch (_err) {
      resolve(memoryDrafts.get(key) || null);
    }
  });
}

export async function writeLocalDraft(record) {
  const clean = cloneJson(record);
  memoryDrafts.set(clean.key, clean);
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_DRAFTS, 'readwrite');
      tx.objectStore(STORE_DRAFTS).put(clean);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch (_err) {
      resolve(false);
    }
  });
}

export async function listBackups(key) {
  const db = await openDb();
  if (!db) return cloneJson(memoryBackups.get(key) || []);
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_BACKUPS, 'readonly');
      const idx = tx.objectStore(STORE_BACKUPS).index('by_key');
      const req = idx.getAll(key);
      req.onsuccess = () => {
        const list = (req.result || []).sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
        resolve(list);
      };
      req.onerror = () => resolve(cloneJson(memoryBackups.get(key) || []));
    } catch (_err) {
      resolve(cloneJson(memoryBackups.get(key) || []));
    }
  });
}

export async function pushBackup(key, backup) {
  if (!backup || !backup.doc) return null;
  const entry = {
    id: `${key}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
    key,
    created_at: Date.now(),
    source: backup.source || 'local',
    rev: Number(backup.rev || 0),
    saved_at: backup.saved_at || new Date().toISOString(),
    doc: cloneJson(backup.doc),
  };

  const mem = [entry, ...(memoryBackups.get(key) || [])].slice(0, MAX_BACKUPS_PER_KEY);
  memoryBackups.set(key, mem);

  const db = await openDb();
  if (!db) return entry;

  const existing = await listBackups(key);
  const toDelete = existing.slice(MAX_BACKUPS_PER_KEY - 1);
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_BACKUPS, 'readwrite');
      const store = tx.objectStore(STORE_BACKUPS);
      store.put(entry);
      for (const old of toDelete) {
        store.delete(old.id);
      }
      tx.oncomplete = () => resolve(entry);
      tx.onerror = () => resolve(entry);
    } catch (_err) {
      resolve(entry);
    }
  });
}

export class BoardSyncManager {
  constructor({ attemptId, qid, fallbackMeta = {}, onStatus, onConflict, onRemoteDoc }) {
    this.attemptId = attemptId;
    this.qid = qid;
    this.key = makeDraftKey(attemptId, qid);
    this.fallbackMeta = fallbackMeta;
    this.onStatus = onStatus || (() => {});
    this.onConflict = onConflict || (() => {});
    this.onRemoteDoc = onRemoteDoc || (() => {});

    this.doc = null;
    this.view = null;
    this.baseRev = 0;
    this.imagesRev = 0;
    this.dirty = false;
    this.localPending = false;
    this.status = 'synced'; // synced | syncing | local | offline | conflict
    this.lastConflict = null;
    this.destroyed = false;

    this._localTimer = null;
    this._serverIdleTimer = null;
    this._serverMaxTimer = null;
    this._retryTimer = null;
    this._retryAttempt = 0;
    this._syncInFlight = null;

    this._onOnline = () => {
      if (this.destroyed) return;
      this._retryAttempt = 0;
      if (this.dirty) this.syncNow();
    };
    this._onOffline = () => {
      if (this.destroyed) return;
      this._setStatus('offline');
    };
    this._onVisibility = () => {
      if (this.destroyed) return;
      if (document.visibilityState === 'hidden') {
        this._flushAll({ keepalive: true });
      }
    };
    this._onPageHide = () => {
      if (this.destroyed) return;
      this._flushAll({ keepalive: true });
    };
    this._onBeforeUnload = (e) => {
      // Only warn when unsaved in BOTH local and server
      if (this.localPending && this.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
  }

  attachWindowListeners() {
    window.addEventListener('online', this._onOnline);
    window.addEventListener('offline', this._onOffline);
    document.addEventListener('visibilitychange', this._onVisibility);
    window.addEventListener('pagehide', this._onPageHide);
    window.addEventListener('beforeunload', this._onBeforeUnload);
  }

  detachWindowListeners() {
    window.removeEventListener('online', this._onOnline);
    window.removeEventListener('offline', this._onOffline);
    document.removeEventListener('visibilitychange', this._onVisibility);
    window.removeEventListener('pagehide', this._onPageHide);
    window.removeEventListener('beforeunload', this._onBeforeUnload);
  }

  _setStatus(next) {
    this.status = next;
    this.onStatus(next, {
      baseRev: this.baseRev,
      imagesRev: this.imagesRev,
      dirty: this.dirty,
      idbAvailable: isIndexedDbAvailable(),
    });
  }

  async load() {
    const local = await readLocalDraft(this.key);
    let server = null;
    let offlineErr = false;
    try {
      server = await api.getBoard(this.attemptId, this.qid);
    } catch (_err) {
      offlineErr = true;
      server = null;
    }

    if (server) {
      this.imagesRev = Number(server.images_rev || 0);
    }

    const merged = resolveDraftConflict({ local, server });
    if (merged.backup) {
      await pushBackup(this.key, merged.backup);
    }

    const doc = normalizeDoc(merged.doc, this.fallbackMeta);
    this.doc = doc;
    this.baseRev = merged.baseRev;
    this.dirty = merged.dirty;
    this.view = local?.view ? { ...local.view } : null;
    this.lastConflict = merged.conflict || null;

    if (merged.winner === 'server') {
      // Persist synced server snapshot locally so reload/offline works immediately
      await writeLocalDraft({
        key: this.key,
        doc: serializeDoc(this.doc),
        base_rev: this.baseRev,
        dirty: false,
        saved_at: server?.updated_at || new Date().toISOString(),
        view: this.view,
      });
    }

    if (merged.conflict) {
      this._setStatus('conflict');
      this.onConflict(merged.conflict);
    } else if (offlineErr) {
      this._setStatus('offline');
    } else if (merged.shouldPush) {
      this._setStatus('local');
      this.syncNow();
    } else {
      this._setStatus('synced');
    }

    return {
      doc: this.doc,
      view: this.view,
      baseRev: this.baseRev,
      imagesRev: this.imagesRev,
      conflict: this.lastConflict,
      idbAvailable: isIndexedDbAvailable(),
    };
  }

  markChanged(doc, view = null) {
    this.doc = doc;
    if (view) this.view = { ...view };
    this.dirty = true;
    this.localPending = true;

    if (this._localTimer) window.clearTimeout(this._localTimer);
    this._localTimer = window.setTimeout(() => {
      this._localTimer = null;
      this.flushLocal();
    }, LOCAL_DEBOUNCE_MS);

    if (this._serverIdleTimer) window.clearTimeout(this._serverIdleTimer);
    this._serverIdleTimer = window.setTimeout(() => {
      this._serverIdleTimer = null;
      this.syncNow();
    }, SERVER_IDLE_MS);

    if (!this._serverMaxTimer) {
      this._serverMaxTimer = window.setTimeout(() => {
        this._serverMaxTimer = null;
        if (this.dirty) this.syncNow();
      }, SERVER_MAX_WAIT_MS);
    }

    if (this.status !== 'conflict') {
      this._setStatus(navigator.onLine === false ? 'offline' : 'local');
    }
  }

  saveViewOnly(view) {
    this.view = { ...view };
    if (this._localTimer) return;
    this._localTimer = window.setTimeout(() => {
      this._localTimer = null;
      this.flushLocal();
    }, LOCAL_DEBOUNCE_MS);
  }

  async flushLocal() {
    if (!this.doc) return;
    const savedAt = new Date().toISOString();
    const ok = await writeLocalDraft({
      key: this.key,
      doc: serializeDoc(this.doc),
      base_rev: this.baseRev,
      dirty: this.dirty,
      saved_at: savedAt,
      view: this.view,
    });
    if (ok) {
      this.localPending = false;
    }
    return savedAt;
  }

  async syncNow({ keepalive = false } = {}) {
    if (this.destroyed || !this.doc) return { ok: false };
    if (!this.dirty && this.baseRev > 0) {
      this._setStatus('synced');
      return { ok: true, rev: this.baseRev };
    }
    if (this._syncInFlight && !keepalive) {
      return this._syncInFlight;
    }

    const payloadDoc = serializeDoc(this.doc);
    if (!this.dirty && countDocItems(payloadDoc) === 0 && this.baseRev === 0) {
      return { ok: true, rev: 0 };
    }

    const bodyObj = { base_rev: this.baseRev, doc: payloadDoc };
    if (keepalive) {
      const sizeBytes = new Blob([JSON.stringify(bodyObj)]).size;
      if (sizeBytes > KEEPALIVE_MAX_BYTES) {
        // Too large for keepalive; local IDB already holds it
        return { ok: false, skippedKeepalive: true };
      }
      try {
        api.putBoard(this.attemptId, this.qid, bodyObj, { keepalive: true }).catch(() => {});
      } catch (_err) {
        // Ignore on unload
      }
      return { ok: true, keepalive: true };
    }

    if (navigator.onLine === false) {
      this._setStatus('offline');
      return { ok: false, offline: true };
    }

    if (this._serverIdleTimer) {
      window.clearTimeout(this._serverIdleTimer);
      this._serverIdleTimer = null;
    }
    if (this._serverMaxTimer) {
      window.clearTimeout(this._serverMaxTimer);
      this._serverMaxTimer = null;
    }

    this._setStatus('syncing');
    const sentDocJson = JSON.stringify(payloadDoc);

    const run = (async () => {
      try {
        const res = await api.putBoard(this.attemptId, this.qid, bodyObj);
        this.baseRev = Number(res.rev || this.baseRev + 1);
        if (res.images_rev !== undefined) {
          this.imagesRev = Number(res.images_rev);
        }
        this._retryAttempt = 0;
        // Check if user drew more while request was in flight
        const latestJson = JSON.stringify(serializeDoc(this.doc));
        this.dirty = latestJson !== sentDocJson;
        this.lastConflict = null;

        await writeLocalDraft({
          key: this.key,
          doc: serializeDoc(this.doc),
          base_rev: this.baseRev,
          dirty: this.dirty,
          saved_at: res.updated_at || new Date().toISOString(),
          view: this.view,
        });
        this.localPending = false;

        if (this.dirty) {
          this._setStatus('local');
          window.setTimeout(() => this.syncNow(), 400);
        } else {
          this._setStatus('synced');
        }
        return { ok: true, rev: this.baseRev };
      } catch (err) {
        if (err && err.status === 409 && err.data && err.data.server) {
          const srv = err.data.server;
          const localRec = {
            doc: payloadDoc,
            base_rev: this.baseRev,
            dirty: true,
            saved_at: new Date().toISOString(),
          };
          const merged = resolveDraftConflict({
            local: localRec,
            server: { exists: true, ...srv },
          });
          if (merged.backup) {
            await pushBackup(this.key, merged.backup);
          }
          this.baseRev = Number(srv.rev || this.baseRev);
          if (srv.images_rev !== undefined) this.imagesRev = Number(srv.images_rev);

          if (merged.winner === 'server') {
            this.doc = normalizeDoc(merged.doc, this.fallbackMeta);
            this.dirty = false;
            await writeLocalDraft({
              key: this.key,
              doc: serializeDoc(this.doc),
              base_rev: this.baseRev,
              dirty: false,
              saved_at: srv.updated_at || new Date().toISOString(),
              view: this.view,
            });
            this.localPending = false;
            this.lastConflict = merged.conflict;
            this._setStatus('conflict');
            this.onRemoteDoc(this.doc);
            this.onConflict(merged.conflict);
            return { ok: false, conflict: true };
          }

          // Local timestamp newer -> keep local, re-sync with new server base_rev and notify
          this.lastConflict = merged.conflict;
          this._setStatus('conflict');
          this.onConflict(merged.conflict);
          this.dirty = true;
          await this.flushLocal();
          return { ok: false, conflict: true };
        }

        // Network / transient failure -> exponential backoff
        const offline = navigator.onLine === false || !err?.status;
        this._setStatus(offline ? 'offline' : 'local');
        this._scheduleRetry();
        return { ok: false, error: err };
      } finally {
        this._syncInFlight = null;
      }
    })();

    this._syncInFlight = run;
    return run;
  }

  _scheduleRetry() {
    if (this.destroyed || this._retryTimer) return;
    const delay = Math.min(30000, 2000 * Math.pow(2, this._retryAttempt));
    this._retryAttempt = Math.min(this._retryAttempt + 1, 5);
    this._retryTimer = window.setTimeout(() => {
      this._retryTimer = null;
      if (!this.destroyed && this.dirty && navigator.onLine !== false) {
        this.syncNow();
      }
    }, delay);
  }

  async restoreLatestBackup() {
    const backups = await listBackups(this.key);
    if (!backups.length) return null;
    const chosen = backups[0];
    // Backup current before replacing
    if (this.doc) {
      await pushBackup(this.key, {
        source: 'replaced',
        rev: this.baseRev,
        saved_at: new Date().toISOString(),
        doc: serializeDoc(this.doc),
      });
    }
    this.doc = normalizeDoc(chosen.doc, this.fallbackMeta);
    this.dirty = true;
    this.lastConflict = null;
    await this.flushLocal();
    this.onRemoteDoc(this.doc);
    await this.syncNow();
    return this.doc;
  }

  _flushAll({ keepalive = false } = {}) {
    if (this._localTimer) {
      window.clearTimeout(this._localTimer);
      this._localTimer = null;
    }
    this.flushLocal();
    if (this.dirty) {
      this.syncNow({ keepalive });
    }
  }

  async closeAndFlush() {
    if (this._localTimer) {
      window.clearTimeout(this._localTimer);
      this._localTimer = null;
    }
    if (this._serverIdleTimer) {
      window.clearTimeout(this._serverIdleTimer);
      this._serverIdleTimer = null;
    }
    if (this._serverMaxTimer) {
      window.clearTimeout(this._serverMaxTimer);
      this._serverMaxTimer = null;
    }
    if (this._retryTimer) {
      window.clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    await this.flushLocal();
    if (this.dirty && navigator.onLine !== false) {
      await this.syncNow();
    }
    this.destroyed = true;
    this.detachWindowListeners();
  }
}
