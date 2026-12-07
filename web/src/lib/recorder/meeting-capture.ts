export type AudioInput = "mic" | "tab" | "both";
export type MeetingCapture = {
  stream: MediaStream;
  watched: MediaStreamTrack[];
  alive: () => boolean;
  close: () => void;
  source: AudioInput;
  note: string;
};

export async function openMeetingCapture(input: AudioInput, deviceId: string): Promise<MeetingCapture> {
  const media = navigator.mediaDevices;
  const streams: MediaStream[] = [];
  let mixer: AudioContext | undefined;
  const close = () => {
    for (const stream of streams) for (const track of stream.getTracks()) track.stop();
    if (mixer && mixer.state !== "closed") void mixer.close().catch(() => undefined);
  };
  try {
    let tab: MediaStream | undefined;
    let mic: MediaStream | undefined;
    const warnings:string[]=[];
    if (input !== "mic") {
      try {
        if (!media?.getDisplayMedia) throw new Error("此浏览器不支持标签页音频。");
        // Open directly in the click. The video track keeps the picker grant alive; it is never recorded.
        const options = {video:{displaySurface:"browser"}, audio:true, selfBrowserSurface:"exclude", monitorTypeSurfaces:"exclude", surfaceSwitching:"exclude"};
        const picked=await media.getDisplayMedia(options);
        streams.push(picked);
        const surface = picked.getVideoTracks()[0]?.getSettings().displaySurface;
        if (surface && surface !== "browser") throw new Error("请选择「Chrome 标签页」，不要选窗口或整个屏幕。");
        if (!picked.getAudioTracks().length) throw new Error("标签页没有共享音轨，请勾选「共享标签页音频」。");
        tab=picked;
      } catch (e) {
        for (const s of streams.splice(0)) for (const t of s.getTracks()) t.stop();
        const msg=e instanceof Error && e.name==="Error"?e.message:"Chrome 未共享标签页音频。";
        if(input==="tab")throw new Error(msg);
        warnings.push(msg);
      }
    }
    if (input !== "tab") {
      try {
        if (!media?.getUserMedia) throw new Error("无法访问麦克风。");
        mic = await media.getUserMedia({video:false,audio:{channelCount:{ideal:1},...(deviceId?{deviceId:{exact:deviceId}}:{})}});
        streams.push(mic);
        if (!mic.getAudioTracks().length) {mic=undefined;throw new Error("选择的音频设备没有音轨。");}
      } catch (e) {
        if(!tab)throw e;
        warnings.push("麦克风不可用。");
      }
    }
    if(!tab&&!mic)throw new Error("没有可用的声音来源。");
    let stream: MediaStream;
    if (tab && mic) {
      mixer = new AudioContext();
      const output = mixer.createMediaStreamDestination();
      const mix = (source: MediaStream) => {
        const gain = mixer!.createGain();
        gain.gain.value = 0.5;
        mixer!.createMediaStreamSource(new MediaStream(source.getAudioTracks())).connect(gain).connect(output);
      };
      mix(tab);mix(mic);
      stream=output.stream;streams.push(stream);
      await mixer.resume();
    } else {
      stream=new MediaStream((tab ?? mic)!.getAudioTracks());
    }
    const watched = [...(tab?.getTracks() ?? []), ...(mic?.getAudioTracks() ?? [])];
    return {stream,watched,alive:() => watched.every(t=>t.readyState==="live"),close,source:tab&&mic?"both":tab?"tab":"mic",note:warnings.join(" ")};
  } catch (e) { close(); throw e; }
}

