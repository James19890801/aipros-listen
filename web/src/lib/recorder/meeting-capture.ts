export type MeetingCapture = {
  stream: MediaStream;
  micLabel: string;
  alive: () => boolean;
  close: () => void;
};

export async function openMeetingCapture(deviceId: string): Promise<MeetingCapture> {
  const media = navigator.mediaDevices;
  if (!media?.getUserMedia) throw new Error("浏览器无法访问麦克风。");
  let stream: MediaStream;
  try {
    stream=await media.getUserMedia({video:false,audio:{
      channelCount:{ideal:1},
      // Speaker playback is intentionally recorded acoustically by this mic.
      // Call-oriented cancellation may remove the exact playback we need.
      echoCancellation:false,noiseSuppression:false,autoGainControl:false,
      ...(deviceId?{deviceId:{exact:deviceId}}:{}),
    }});
  } catch (error) {
    if(error instanceof DOMException && error.name==="NotAllowedError")
      throw new Error("Chrome 没有麦克风权限，请允许本机录音台访问麦克风。");
    if(error instanceof DOMException && ["OverconstrainedError","NotFoundError"].includes(error.name))
      throw new Error("找不到这个麦克风，请在音频设置切回系统默认输入。");
    throw error;
  }
  const close=()=>stream.getTracks().forEach(track=>track.stop());
  const track=stream.getAudioTracks()[0];
  if(!track){close();throw new Error("没有取得麦克风音轨。");}
  return {stream,micLabel:track.label,alive:()=>track.readyState==="live",close};
}
