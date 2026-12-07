/**
 * Uncompressed PCM audio capture via AudioWorklet.
 *
 * MediaRecorder can only produce lossy Opus/AAC. For post-production-grade
 * audio we tap the mic with an AudioWorklet, accumulate raw Float32 frames,
 * and emit ~3s chunks of interleaved 16-bit PCM. The server concatenates the
 * chunks and wraps them into a WAV container — a true 48kHz uncompressed
 * recording with no codec round-trip.
 */

const CHUNK_SECONDS = 3;

// Runs on the audio rendering thread; forwards every 128-frame block to us.
const WORKLET_SOURCE = `
class PcmTap extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0) {
      // Copy — the engine reuses these buffers between calls.
      const meters=inputs.slice(1).map(channels=>{
        const samples=channels[0];
        let power=0,peak=0;
        if(samples)for(let i=0;i<samples.length;i++){const a=samples[i];power+=a*a;peak=Math.max(peak,Math.abs(a));}
        return {power,peak,n:samples?.length??0};
      });
      this.port.postMessage({audio:input.map((ch) => ch.slice(0)),meters});
    }
    return true;
  }
}
registerProcessor("pcm-tap", PcmTap);
`;

export type PcmChunk = { data: Blob; durationMs: number };

export class PcmRecorder {
  readonly sampleRate: number;
  readonly channels: number;
  onchunk: ((chunk: PcmChunk) => void) | null = null;
  onstop: (() => void) | null = null;
  onstart: (() => void) | null = null;
  onlevel: ((rms:number,peak:number) => void) | null = null;
  oninputlevel: ((levels:{rms:number;peak:number}[])=>void)|null=null;

  private ctx: AudioContext;
  private readonly chunkSeconds: number;
  private streams: MediaStream[];
  private node: AudioWorkletNode | null = null;
  private sources: MediaStreamAudioSourceNode[]=[];
  private gains: GainNode[]=[];
  private inputGains:number[];
  private meters:{power:number;peak:number;n:number}[]=[];
  private sink: GainNode | null=null;
  private remaining = 0;
  private accumulator = 0;
  private readonly sampleRatio:number;
  private buffers: Float32Array[][] = [];
  private bufferedFrames = 0;
  private stopped = false;
  private started = false;

  constructor(stream: MediaStream | MediaStream[], mono = false, inputGains:number[] = []) {
    this.streams=Array.isArray(stream)?stream:[stream];this.inputGains=inputGains;
    this.chunkSeconds=mono?1:CHUNK_SECONDS;
    this.channels=mono?1:2;
    // Use the hardware clock for mixed browser input. Resample the captured
    // waveform to 16 kHz in software instead of using a second AudioContext.
    this.ctx=mono?new AudioContext():new AudioContext({sampleRate:48000});
    this.sampleRate=mono?16000:this.ctx.sampleRate;
    this.sampleRatio=this.ctx.sampleRate/this.sampleRate;
    this.remaining=this.sampleRatio;
  }

  get state(): "recording" | "inactive" {
    return this.started && !this.stopped ? "recording" : "inactive";
  }

  async start(): Promise<void> {
    const workletUrl = URL.createObjectURL(
      new Blob([WORKLET_SOURCE], { type: "application/javascript" })
    );
    try {
      await this.ctx.audioWorklet.addModule(workletUrl);
    } finally {
      URL.revokeObjectURL(workletUrl);
    }
    if (this.stopped) return;

    this.node = new AudioWorkletNode(this.ctx, "pcm-tap", {
      numberOfInputs: 1+(this.oninputlevel?this.streams.length:0),
      numberOfOutputs: 1,
      outputChannelCount:[this.channels],
      channelCount:this.channels,channelCountMode:"explicit",channelInterpretation:"speakers",
    });
    this.node.port.onmessage = (event: MessageEvent<{audio:Float32Array[][][number];meters:{power:number;peak:number;n:number}[]}>) => {
      if (this.stopped) return;
      this.buffers.push(event.data.audio);
      this.bufferedFrames += event.data.audio[0]?.length ?? 0;
      event.data.meters.forEach((m,i)=>{
        const total=this.meters[i]??(this.meters[i]={power:0,peak:0,n:0});
        total.power+=m.power;total.n+=m.n;total.peak=Math.max(total.peak,m.peak);
      });
      if (this.bufferedFrames >= this.ctx.sampleRate * this.chunkSeconds) this.flush();
    };
    for(const [i,stream] of this.streams.entries()){
      const source=this.ctx.createMediaStreamSource(stream);
      const gain=this.ctx.createGain();
      gain.gain.value=this.inputGains[i]??(this.streams.length>1?0.5:1);
      source.connect(gain).connect(this.node);
      if(this.oninputlevel)source.connect(this.node,0,i+1);
      this.sources.push(source);this.gains.push(gain);
    }
    // Keep the recording graph scheduled without monitoring back to the speakers.
    this.sink=this.ctx.createGain();this.sink.gain.value=0;
    this.node.connect(this.sink).connect(this.ctx.destination);
    if (this.ctx.state === "suspended") await this.ctx.resume();
    this.started = true;
    this.onstart?.();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.flush();
    this.sources.forEach(n=>n.disconnect());this.gains.forEach(n=>n.disconnect());
    this.node?.disconnect();this.sink?.disconnect();
    this.node?.port.close();
    void this.ctx.close();
    this.onstop?.();
  }

  /** Convert buffered Float32 blocks to one interleaved s16le chunk. */
  private flush(): void {
    if (this.bufferedFrames === 0) return;
    const frames = this.bufferedFrames;
    const blocks = this.buffers;
    this.buffers = [];
    this.bufferedFrames = 0;

    const out=new Int16Array((Math.ceil(frames/this.sampleRatio)+2)*this.channels);
    let offset=0,sumSquares=0,peak=0;
    const emit=(value:number)=>{
      out[offset++]=floatToS16(value);
      sumSquares+=value*value;peak=Math.max(peak,Math.abs(value));
    };
    for(const block of blocks){
      const left=block[0]??new Float32Array(0), right=block[1]??left;
      for(let i=0;i<left.length;i++){
        if(this.channels===2){emit(left[i]);emit(right[i]??left[i]);continue;}
        let available=1;
        while(available>1e-9){
          const used=Math.min(available,this.remaining);
          this.accumulator+=left[i]*used;
          this.remaining-=used;available-=used;
          if(this.remaining<=1e-9){
            emit(this.accumulator/this.sampleRatio);
            this.accumulator=0;this.remaining=this.sampleRatio;
          }
        }
      }
    }
    if(!offset)return;
    this.onlevel?.(Math.sqrt(sumSquares/offset),peak);
    const meters=this.meters;this.meters=[];
    this.oninputlevel?.(this.streams.map((_,i)=>({rms:Math.sqrt((meters[i]?.power??0)/Math.max(1,meters[i]?.n??0)),peak:meters[i]?.peak??0})));
    this.onchunk?.({data:new Blob([out.buffer.slice(0,offset*2)],{type:"application/octet-stream"}),
      durationMs:Math.round(offset/this.channels/this.sampleRate*1000)});

  }
}

function floatToS16(v: number): number {
  const clamped = Math.max(-1, Math.min(1, v));
  return Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff);
}
