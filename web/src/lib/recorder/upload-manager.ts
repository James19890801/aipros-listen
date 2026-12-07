import { api, ApiError } from "../api";
import { chunkStore, type LocalTrackMeta } from "./chunk-store";

export type UploadHealth = {
  state: "recording" | "uploading" | "caught_up" | "delayed" | "paused" | "complete" | "failed";
  queuedChunks: number;
  uploadedBytes: number;
  totalBytes: number;
  percent: number;
};

export type TrackUploaderEvents = {
  onHealth?: (health: UploadHealth) => void;
  onComplete?: (localId: string) => void;
};

const MAX_BACKOFF_MS = 30_000;

/**
 * Uploads one local track's chunks to the server, in order, with retry/backoff
 * and resume-after-refresh semantics. Chunks are deleted from IndexedDB only
 * after a confirmed 2xx.
 */
export class TrackUploader {
  private meta: LocalTrackMeta;
  private events: TrackUploaderEvents;
  private queue: number[] = [];
  private uploading = false;
  private stopped = false;
  private paused = false;
  private backoffMs = 1000;
  private failures = 0;
  private uploadedBytes = 0;
  private totalBytes = 0;
  private recorderDone = false;

  constructor(meta: LocalTrackMeta, events: TrackUploaderEvents = {}) {
    this.meta = meta;
    this.events = events;
  }

  get localId(): string {
    return this.meta.localId;
  }

  setServerTrackId(id: string): void {
    this.meta.serverTrackId = id;
    void this.pump();
  }

  /** Called by the recorder for each fresh chunk (already persisted to IndexedDB). */
  enqueue(idx: number, size: number): void {
    this.queue.push(idx);
    this.totalBytes += size;
    this.reportHealth();
    void this.pump();
  }

  /** Recorder stopped; totals are known. */
  markRecorderDone(finalChunkCount: number, durationMs: number | null): void {
    // Finalize only after the stop marker is durable.
    this.meta.finalChunkCount = finalChunkCount;
    this.meta.durationMs = durationMs;
    void chunkStore.updateTrack(this.meta.localId, { finalChunkCount, durationMs }).then((meta) => {
      if(!meta) throw new Error("local track missing");
      this.recorderDone = true;
      if(!this.uploading) void this.pump();
    }).catch(()=>{
      this.failures++;
      this.stopped=true;
      this.reportHealth();
    });
  }

  /**
   * Resume mode: load pending chunk indices from IndexedDB (after refresh),
   * dedupe against what the server already has, then upload the rest.
   */
  async resume(): Promise<void> {
    if(this.stopped)return;
    this.recorderDone = true;
    if(!this.meta.serverTrackId){
      const r=await api<{track:{id:string}}>("/api/tracks",{token:this.meta.participantToken,
        body:{recordingId:this.meta.recordingId,type:this.meta.type,mimeType:this.meta.mimeType,startOffsetMs:this.meta.startOffsetMs,clientTrackId:this.meta.localId}});
      this.meta.serverTrackId=r.track.id;
      await chunkStore.updateTrack(this.meta.localId,{serverTrackId:r.track.id});
    }
    const pending = await chunkStore.listChunkIndices(this.meta.localId);
    let received = new Set<number>();
    if (this.meta.serverTrackId) {
      try {
        const status = await api<{ receivedChunks: number[] }>(
          `/api/tracks/${this.meta.serverTrackId}/status`,
          { token: this.meta.participantToken }
        );
        received = new Set(status.receivedChunks);
      } catch (e) {
        if(this.meta.finalChunkCount===null&&this.meta.savedChunkCount===undefined)throw e;
      }
    }
    if (this.meta.finalChunkCount === null) {
      // The recording tab died before finalize. Everything captured is what we
      // have: locally persisted chunks plus whatever already reached the server.
      const maxIdx = Math.max((this.meta.savedChunkCount??0)-1, ...pending, ...received);
      this.meta.finalChunkCount = maxIdx + 1;
      await chunkStore.updateTrack(this.meta.localId, { finalChunkCount: this.meta.finalChunkCount });
    }
    // Index agreement does not prove byte agreement. Replay local blobs through
    // the server's idempotent PUT, which compares actual content before 2xx.
    // Build the queue before assigning: a failed local read must not enqueue
    // duplicate entries on the next recovery attempt.
    let bytes=0;
    for (const idx of pending) {
      const blob = await chunkStore.getChunk(this.meta.localId, idx);
      if(!blob){this.failures++;this.stopped=true;this.reportHealth();return;}
      bytes+=blob.size;
    }
    this.queue=pending.slice().sort((a,b)=>a-b);
    this.totalBytes=bytes;
    this.reportHealth();
    void this.pump();
  }

  stop(): void {
    this.stopped = true;
  }

  /** Pause/resume uploads (recording keeps writing chunks locally while paused). */
  setPaused(paused: boolean): void {
    this.paused = paused;
    this.reportHealth();
    if (!paused) void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.uploading || this.stopped || this.paused) return;
    this.uploading = true;
    try {
      while (!this.stopped && !this.paused) {
        if (!this.meta.serverTrackId) return; // wait for track registration
        const idx = this.queue[0];
        if (idx === undefined) {
          if (this.recorderDone && this.meta.finalChunkCount !== null) {
            await this.finalize();
          }
          return;
        }
        try {
          const blob = await chunkStore.getChunk(this.meta.localId, idx);
          if(!blob){this.failures++;this.stopped=true;this.reportHealth();return;}
          const res = await fetch(`/api/tracks/${this.meta.serverTrackId}/chunks/${idx}`, {
            method: "PUT",
            signal: AbortSignal.timeout(20000),
            headers: {
              "Content-Type": "application/octet-stream",
              Authorization: `Bearer ${this.meta.participantToken}`,
            },
            body: blob,
          });
          if(res.status>=400&&res.status<500&&res.status!==408&&res.status!==429){
            this.failures++;this.stopped=true;this.reportHealth();return;
          }
          if (!res.ok) throw new Error(`chunk upload ${res.status}`);
          await chunkStore.deleteChunk(this.meta.localId, idx);
          this.queue.shift();
          this.uploadedBytes += blob.size;
          this.backoffMs = 1000;
          this.failures = 0;
          this.reportHealth();
        } catch {
          this.failures++;
          this.reportHealth();
          await sleep(this.backoffMs);
          this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
        }
      }
    } finally {
      this.uploading = false;
    }
  }

  private async finalize(): Promise<void> {
    if (this.meta.finalized || !this.meta.serverTrackId || this.meta.finalChunkCount === null) return;
    try {
      await api(`/api/tracks/${this.meta.serverTrackId}/finalize`, {
        token: this.meta.participantToken,
        body: {
          finalChunkCount: this.meta.finalChunkCount,
          durationMs: this.meta.durationMs ?? undefined,
        },
      });
      await chunkStore.deleteTrack(this.meta.localId);
      this.meta.finalized = true;
      this.reportHealth();
      this.events.onComplete?.(this.meta.localId);
    } catch (error) {
      this.failures++;
      if(error instanceof ApiError && [400,401,403,404,409,422].includes(error.status)){
        // A definitive conflict is not a network failure: retain local state.
        this.stopped=true;
        this.reportHealth();
        return;
      }
      this.reportHealth();
      const delay=this.backoffMs;
      this.backoffMs=Math.min(this.backoffMs*2,MAX_BACKOFF_MS);
      setTimeout(()=>{void this.pump();},delay);
    }
  }

  getHealth(): UploadHealth {
    const done = this.meta.finalized;
    const state: UploadHealth["state"] = done
      ? "complete"
      : this.stopped && this.failures > 0
        ? "failed"
      : this.paused
        ? "paused"
        : this.failures >= 3
        ? "delayed"
        : this.queue.length === 0
          ? this.recorderDone
            ? "uploading" // finalizing
            : "caught_up"
          : this.recorderDone
            ? "uploading"
            : "recording";
    const percent =
      this.totalBytes === 0
        ? done
          ? 100
          : 0
        : Math.min(100, Math.round((this.uploadedBytes / this.totalBytes) * 100));
    return {
      state,
      queuedChunks: this.queue.length,
      uploadedBytes: this.uploadedBytes,
      totalBytes: this.totalBytes,
      percent: done ? 100 : percent,
    };
  }

  private reportHealth(): void {
    this.events.onHealth?.(this.getHealth());
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
