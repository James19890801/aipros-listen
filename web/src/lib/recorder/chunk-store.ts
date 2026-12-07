/**
 * IndexedDB persistence for locally recorded chunks.
 * Invariant: a chunk is written here BEFORE it is queued for upload, and deleted
 * only after the server confirms receipt — so refreshes/crashes never lose media.
 */

export type LocalTrackMeta = {
  localId: string; // key; generated client-side before the server track exists
  serverTrackId: string | null;
  sessionId: string;
  recordingId: string;
  participantToken: string; // needed to resume upload after a refresh
  type: "camera" | "screen" | "pcm";
  mimeType: string;
  startOffsetMs: number;
  finalChunkCount: number | null; // set when the recorder stops
  finalized: boolean; // server acknowledged finalize
  durationMs: number | null;
  createdAt: number;
  solo?: boolean;
  savedChunkCount?: number;
};

const DB_NAME = "tributary-recorder";
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("tracks")) {
        db.createObjectStore("tracks", { keyPath: "localId" });
      }
      if (!db.objectStoreNames.contains("chunks")) {
        const store = db.createObjectStore("chunks", { keyPath: ["trackLocalId", "idx"] });
        store.createIndex("byTrack", "trackLocalId");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        let t: IDBTransaction;
        try {t=db.transaction(storeName,mode,mode==="readwrite"?{durability:"strict"}:undefined);}
        catch {t=db.transaction(storeName,mode);}
        const req=fn(t.objectStore(storeName));
        t.oncomplete=()=>resolve(req.result);
        t.onabort=()=>reject(t.error||new Error("本地存储事务中止"));
        t.onerror=()=>reject(t.error||req.error);
      })
  );
}

export const chunkStore = {
  async putTrack(meta: LocalTrackMeta): Promise<void> {
    await tx("tracks", "readwrite", (s) => s.put(meta));
  },

  async updateTrack(localId: string, patch: Partial<LocalTrackMeta>): Promise<LocalTrackMeta | null> {
    const db=await openDb();
    return new Promise((resolve,reject)=>{
      const t=db.transaction("tracks","readwrite");const store=t.objectStore("tracks");const q=store.get(localId);
      let updated:LocalTrackMeta|null=null;
      q.onsuccess=()=>{if(q.result){updated={...q.result,...patch};store.put(updated);}};
      t.oncomplete=()=>resolve(updated);t.onabort=()=>reject(t.error);t.onerror=()=>reject(t.error);
    });
  },

  async putPcmWithProgress(meta: LocalTrackMeta, idx:number, blob:Blob):Promise<void>{
    const db=await openDb();
    return new Promise((resolve,reject)=>{
      let t:IDBTransaction;
      try { t=db.transaction(["tracks","chunks"],"readwrite",{durability:"strict"}); } catch {t=db.transaction(["tracks","chunks"],"readwrite");}
      const tracks=t.objectStore("tracks"), req=tracks.get(meta.localId);
      req.onsuccess=()=>{
        if(!req.result){t.abort();return;}
        tracks.put({...req.result,savedChunkCount:idx+1});
        t.objectStore("chunks").put({trackLocalId:meta.localId,idx,blob,size:blob.size});
      };
      t.oncomplete=()=>resolve();t.onabort=()=>reject(t.error||new Error("录音未存入本地"));t.onerror=()=>reject(t.error);
    });
  },

  async getTrack(localId: string): Promise<LocalTrackMeta | null> {
    const row = (await tx("tracks", "readonly", (s) => s.get(localId))) as
      | LocalTrackMeta
      | undefined;
    return row ?? null;
  },

  async listTracks(): Promise<LocalTrackMeta[]> {
    return (await tx("tracks", "readonly", (s) => s.getAll())) as LocalTrackMeta[];
  },

  async deleteTrack(localId: string): Promise<void> {
    const db=await openDb();
    await new Promise<void>((resolve,reject)=>{
      let t:IDBTransaction;
      try{t=db.transaction(["tracks","chunks"],"readwrite",{durability:"strict"});}
      catch{t=db.transaction(["tracks","chunks"],"readwrite");}
      t.objectStore("tracks").delete(localId);
      const store=t.objectStore("chunks");
      const q=store.index("byTrack").getAllKeys(localId);
      q.onsuccess=()=>{for(const key of q.result)store.delete(key);};
      t.oncomplete=()=>resolve();
      t.onabort=()=>reject(t.error||new Error("未能清理已确认的本地分片"));
    });
  },

  async putChunk(trackLocalId: string, idx: number, blob: Blob): Promise<void> {
    await tx("chunks", "readwrite", (s) => s.put({ trackLocalId, idx, blob, size: blob.size }));
  },

  async getChunk(trackLocalId: string, idx: number): Promise<Blob | null> {
    const row = (await tx("chunks", "readonly", (s) => s.get([trackLocalId, idx]))) as
      | { blob: Blob }
      | undefined;
    return row?.blob ?? null;
  },

  async deleteChunk(trackLocalId: string, idx: number): Promise<void> {
    await tx("chunks", "readwrite", (s) => s.delete([trackLocalId, idx]));
  },

  async listChunkIndices(trackLocalId: string): Promise<number[]> {
    const keys = (await tx("chunks", "readonly", (s) =>
      s.index("byTrack").getAllKeys(trackLocalId)
    )) as [string, number][];
    return keys.map((k) => k[1]).sort((a, b) => a - b);
  },

  async pendingBytes(trackLocalId: string): Promise<number> {
    const rows = (await tx("chunks", "readonly", (s) =>
      s.index("byTrack").getAll(trackLocalId)
    )) as { size: number }[];
    return rows.reduce((sum, r) => sum + r.size, 0);
  },
};
