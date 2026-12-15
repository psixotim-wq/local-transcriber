import { openLocalDatabase } from './storage';

/**
 * Full v2 backup, format local-transcriber-database v1: UTF-8 JSON envelope
 * {format,version,payload,sha256}. payload is a JSON string containing the two
 * stores as tagged structured values. Blob nodes contain MIME, size, base64 and
 * SHA-256; the envelope hash covers the exact UTF-8 payload including metadata.
 * Hashes detect corruption, not malicious replacement (there is no signature).
 *
 * Snapshot uses one readonly transaction; restore requires BOTH stores empty and
 * uses one readwrite transaction with add(), never clear/put. The caller supplies
 * an already-open v2 database and must coordinate other connections/writers.
 *
 * This is intentionally non-streaming: at most 12 MiB total Blob data, 24 MiB
 * JSON characters, 10,000 rows, nesting depth 32. Several copies coexist in
 * memory. Oversized/unsupported values fail rather than being silently discarded;
 * one oversized IndexedDB value may already have been materialized by the browser.
 * Supports JSON-like plain objects, arrays, finite numbers, strings, booleans,
 * null, undefined and Blob. Other structured-clone types are explicitly rejected.
 */
export const BACKUP_MAX_BLOB_BYTES = 12 * 1024 * 1024;
export const BACKUP_MAX_CHARS = 24 * 1024 * 1024;
const MAX_ROWS = 10000, MAX_DEPTH = 32;
const stores = ['recordings', 'recordingChunks'] as const;
const fail = (message: string): never => { throw new Error(`Database backup: ${message}`); };
type Node = unknown[];
type Budget = { bytes: number; nodes: number };
function limit(b: Budget, depth: number) { if (depth > MAX_DEPTH || ++b.nodes > 500000) fail('structure limit exceeded'); }
function schema(db: IDBDatabase) {
  if (db.version !== 2 || db.objectStoreNames.length !== 2 || stores.some(s => !db.objectStoreNames.contains(s))) fail('expected exact v2 schema');
  const tx = db.transaction([...stores], 'readonly');
  const a = tx.objectStore('recordings'), b = tx.objectStore('recordingChunks');
  if (a.keyPath !== 'id' || a.autoIncrement || JSON.stringify(b.keyPath) !== '["recordingId","sequence"]' || b.autoIncrement || a.indexNames.length || b.indexNames.length) fail('unexpected schema');
}
async function hash(data: BufferSource): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), x => x.toString(16).padStart(2, '0')).join('');
}
const utf8 = (s: string) => new TextEncoder().encode(s);
function base64(bytes: Uint8Array) { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); }
async function pack(v: unknown, b: Budget, depth = 0): Promise<Node> {
  limit(b, depth);
  if (v === null) return ['null'];
  if (v === undefined) return ['undefined'];
  if (typeof v === 'string' || typeof v === 'boolean') return [typeof v, v];
  if (typeof v === 'number' && Number.isFinite(v) && !Object.is(v, -0)) return ['number', v];
  if (v instanceof Blob && !(typeof File !== 'undefined' && v instanceof File)) {
    b.bytes += v.size; if (b.bytes > BACKUP_MAX_BLOB_BYTES) fail('blob limit exceeded');
    const bytes = new Uint8Array(await v.arrayBuffer());
    return ['blob', v.type, v.size, base64(bytes), await hash(bytes)];
  }
  if (Array.isArray(v)) { const a: Node[] = []; for (const x of v) a.push(await pack(x, b, depth + 1)); return ['array', a]; }
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    const entries: [string, Node][] = [];
    for (const [key, value] of Object.entries(v)) entries.push([key, await pack(value, b, depth + 1)]);
    return ['object', entries];
  }
  return fail('unsupported value');
}
async function unpack(raw: unknown, b: Budget, depth = 0): Promise<unknown> {
  limit(b, depth);
  if (!Array.isArray(raw) || typeof raw[0] !== 'string') return fail('invalid node');
  const [tag, value] = raw;
  if (tag === 'null' && raw.length === 1) return null;
  if (tag === 'undefined' && raw.length === 1) return undefined;
  if (raw.length === 2 && (tag === 'string' || tag === 'boolean') && typeof value === tag) return value;
  if (raw.length === 2 && tag === 'number' && typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) return value;
  if (tag === 'blob' && raw.length === 5) {
    const [, type, size, data, digest] = raw;
    if (typeof type !== 'string' || type.length > 255 || /[^\x20-\x7e]/.test(type) || type !== type.toLowerCase() || !Number.isSafeInteger(size) || size < 0 || typeof data !== 'string' || typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return fail('invalid blob metadata');
    b.bytes += size; if (b.bytes > BACKUP_MAX_BLOB_BYTES || data.length !== Math.ceil(size / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) return fail('invalid blob size or base64');
    let binary: string; try { binary = atob(data); } catch { return fail('invalid base64'); }
    if (binary.length !== size || btoa(binary) !== data) return fail('noncanonical base64');
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
    if (await hash(bytes) !== digest) return fail('blob hash mismatch');
    return new Blob([bytes], { type });
  }
  if (tag === 'array' && raw.length === 2 && Array.isArray(value)) { const a: unknown[] = []; for (const x of value) a.push(await unpack(x, b, depth + 1)); return a; }
  if (tag === 'object' && raw.length === 2 && Array.isArray(value)) {
    const result: Record<string, unknown> = {};
    for (const pair of value) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || Object.hasOwn(result, pair[0])) return fail('invalid object entries');
      Object.defineProperty(result, pair[0], { value: await unpack(pair[1], b, depth + 1), enumerable: true, configurable: true, writable: true });
    }
    return result;
  }
  return fail('invalid node');
}
function snapshot(db: IDBDatabase): Promise<unknown[][]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([...stores], 'readonly'), rows: unknown[][] = [[], []]; let error: Error | undefined, count = 0;
    stores.forEach((name, i) => { const req = tx.objectStore(name).openCursor(); req.onsuccess = () => { const cursor = req.result; if (!cursor) return; if (++count > MAX_ROWS) { error = new Error('Database backup: row limit exceeded'); tx.abort(); return; } rows[i].push(cursor.value); cursor.continue(); }; });
    tx.oncomplete = () => resolve(rows); tx.onabort = () => reject(error ?? tx.error ?? new Error('Snapshot aborted')); tx.onerror = () => {};
  });
}
export async function exportDatabaseBackup(db: IDBDatabase): Promise<string> {
  schema(db); const rows = await snapshot(db), budget = { bytes: 0, nodes: 0 };
  const packed: Node[][] = [[], []];
  for (let i = 0; i < 2; i++) for (const row of rows[i]) packed[i].push(await pack(row, budget));
  const payload = JSON.stringify({ recordings: packed[0], recordingChunks: packed[1] });
  if (payload.length > BACKUP_MAX_CHARS - 256) return fail('archive limit exceeded');
  const archive = JSON.stringify({ format: 'local-transcriber-database', version: 1, payload, sha256: await hash(utf8(payload)) });
  if (archive.length > BACKUP_MAX_CHARS) return fail('archive limit exceeded');
  return archive;
}
export async function createLocalDatabaseBackup(): Promise<string> {
  const db = await openLocalDatabase();
  try { return await exportDatabaseBackup(db); } finally { db.close(); }
}
export async function restoreLocalDatabaseBackupAsCopies(archive: string): Promise<{ recordings: number; chunks: number }> {
  const db = await openLocalDatabase();
  try { return await importDatabaseBackup(db, archive, 'copy'); } finally { db.close(); }
}

export async function importDatabaseBackup(db: IDBDatabase, archive: string, mode: 'empty' | 'copy' = 'empty'): Promise<{ recordings: number; chunks: number }> {
  if (typeof archive !== 'string' || archive.length > BACKUP_MAX_CHARS) return fail('archive limit exceeded');
  let root: any, payload: any;
  try { root = JSON.parse(archive); } catch { return fail('invalid JSON'); }
  if (!root || typeof root !== 'object' || Array.isArray(root) || Object.keys(root).sort().join(',') !== 'format,payload,sha256,version' || root.format !== 'local-transcriber-database' || root.version !== 1 || typeof root.payload !== 'string' || typeof root.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(root.sha256)) return fail('invalid envelope');
  if (await hash(utf8(root.payload)) !== root.sha256) return fail('payload hash mismatch');
  try { payload = JSON.parse(root.payload); } catch { return fail('invalid payload'); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).sort().join(',') !== 'recordingChunks,recordings' || !Array.isArray(payload.recordings) || !Array.isArray(payload.recordingChunks) || payload.recordings.length + payload.recordingChunks.length > MAX_ROWS) return fail('invalid stores');
  const rows: unknown[][] = [[], []], budget = { bytes: 0, nodes: 0 };
  for (let i = 0; i < 2; i++) for (const node of payload[stores[i]]) rows[i].push(await unpack(node, budget));
  if (mode === 'copy') {
    const idMap = new Map<string, string>();
    rows[0] = rows[0].map(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value) || typeof (value as Record<string, unknown>).id !== 'string') return fail('invalid recording row');
      const id = (value as Record<string, unknown>).id as string;
      if (idMap.has(id)) return fail('duplicate recording id');
      const replacement = crypto.randomUUID(); idMap.set(id, replacement);
      return { ...(value as Record<string, unknown>), id: replacement };
    });
    rows[1] = rows[1].map(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('invalid chunk row');
      const row = value as Record<string, unknown>;
      if (typeof row.recordingId !== 'string' || !Number.isSafeInteger(row.sequence) || (row.sequence as number) < 0 || !(row.blob instanceof Blob)) return fail('invalid chunk row');
      if (!idMap.has(row.recordingId)) idMap.set(row.recordingId, crypto.randomUUID());
      return { ...row, recordingId: idMap.get(row.recordingId)! };
    });
  }
  schema(db);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([...stores], 'readwrite'); let reason: Error | undefined, pending = 2;
    const insert = () => {
      try { for (let i = 0; i < 2; i++) for (const row of rows[i]) tx.objectStore(stores[i]).add(row); }
      catch (e) { reason = e instanceof Error ? e : new Error(String(e)); tx.abort(); }
    };
    if (mode === 'copy') insert();
    else for (const name of stores) {
      const request = tx.objectStore(name).count();
      request.onsuccess = () => {
        if (request.result !== 0) { reason = new Error('Database backup: target stores must be empty'); tx.abort(); return; }
        if (--pending === 0) insert();
      };
    }
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(reason ?? tx.error ?? new Error('Restore aborted')); tx.onerror = () => {};
  });
  return { recordings: rows[0].length, chunks: rows[1].length };
}
