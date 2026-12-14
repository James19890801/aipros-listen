"""Replay an unfinished ASR response, a parked retry and a restart with no user action."""
from pathlib import Path
import sqlite3

base_test = Path(__file__).with_name("test-local-meeting.py")
exec(base_test.read_text().split("with tempfile.TemporaryDirectory")[0], globals())


class Offline(http.server.BaseHTTPRequestHandler):
    inputs = []

    def send_json(self, value):
        data = json.dumps(value).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        assert self.path == "/health"
        self.send_json({"ready": True, "model": "sherpa-onnx-fixture"})

    def do_POST(self):
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        Offline.inputs.append(raw[0])
        self.send_json({"final": "finish=1" in self.path, "text": "编号甲：确认发布"})

    def log_message(self, *args):
        pass


local = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Offline)
threading.Thread(target=local.serve_forever, daemon=True).start()
with tempfile.TemporaryDirectory(prefix="meeting-auto-") as d:
    hook = Path(d) / "partial.mjs"
    hook.write_text("""
globalThis.WebSocket = class extends EventTarget {
  bufferedAmount=0;
  constructor(){super();setImmediate(()=>this.dispatchEvent(new Event('open')))}
  send(value){
    if(typeof value!=='string')return;
    const {header}=JSON.parse(value);
    const emit=(event,sentence)=>this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({
      header:{task_id:header.task_id,event},payload:{output:{sentence}}
    })}));
    if(header.action==='run-task')return emit('task-started');
    emit('result-generated',{sentence_id:0,begin_time:0,text:'临时',sentence_end:false});
    emit('task-finished');
  }
  close(){}
}
""")
    env = dict(os.environ, PORT=str(port), TRIBUTARY_DATA_DIR=d, NODE_ENV="production",
               ICE_SERVERS="[]", LOG_LEVEL="warn", TRIBUTARY_LOCAL_ASR_PORT=str(local.server_port))
    for key in ("AI_AGENT_CONFIG_FILE", "LISTEN_ASSISTANT_USER_ID"):
        env.pop(key, None)

    def start():
        proc = subprocess.Popen([os.environ.get("TRIBUTARY_NODE", "node"), "--import", str(hook),
                                 os.environ.get("TRIBUTARY_TEST_NODE", "server/dist/index.js")], cwd=ROOT, env=env)
        wait_for(lambda: req("/api/health")[0] == 200, 20)
        return proc

    p = start()
    try:
        assert req("/api/auth/local", "POST", {"name": "模拟会议", "phone": "13800000000"})[0] == 200
        assert req("/api/local/settings", "POST", dict(asrMode="cloud", asrKind="bailian-stream",
                   asrUrl="https://dashscope.aliyuncs.com/api-ws/v1/inference", asrKey=str(uuid.uuid4()),
                   asrModel="qwen-audio-3.1-asr-flash-streaming", summaryModel="mock",
                   summaryUrl=f"http://127.0.0.1:{stub.server_port}/summary"))[0] == 200
        for parked in (True, False):
            mid, tid = str(uuid.uuid4()), str(uuid.uuid4())
            token = req("/api/local/meetings", "POST", {"id": mid})[1]["token"]
            mp, tp = "/api/local/meetings/" + mid, "/api/tracks/" + tid
            assert req("/api/tracks", "POST", dict(recordingId=mid, clientTrackId=tid, type="pcm",
                       startOffsetMs=0, mimeType="audio/pcm;rate=16000;channels=1;format=s16le"), token)[0] == 200
            for n in range(3):
                assert req(tp+"/chunks/"+str(n), "PUT", bytes([11+n, 22])*16000, token, True)[0] == 200
            assert req(tp+"/finalize", "POST", {"finalChunkCount": 3}, token)[0] == 200
            assert req(mp+"/stop", "POST", {})[0] == 200
            wait_for(lambda: req(mp)[1].get("autoRetry"))
            if parked:
                p.terminate()
                p.wait(timeout=8)
                with sqlite3.connect(next(Path(d).glob("*.db"))) as db:
                    db.execute("UPDATE local_meeting_retry SET tries=8,retry_at=0 WHERE track_id=?", (tid,))
                    db.execute("INSERT INTO local_meeting_segments(track_id,first,last,at,text,model) VALUES(?,0,0,0,'已确认原话','mock')", (tid,))
                p = start()
            wait_for(lambda: req(mp)[1]["summaryState"] == "ready", 40)
            result = req(mp)[1]
            assert not result.get("asrError") and not result["autoRetry"]
            assert result["tracks"][0]["finalized"] == 3
            assert [x["text"] for x in result["lines"]] == (["已确认原话"] if parked else []) + ["编号甲：确认发布"]
            assert Offline.inputs == ([12, 13] if parked else [11, 12, 13]), Offline.inputs
            Offline.inputs.clear()
        assert Model.calls == {"asr": 0, "summary": 2}, Model.calls
        print("PASS parked retry after restart, partial-only stream, missing tail only, one summary per meeting")
    finally:
        p.terminate()
        p.wait(timeout=8)
        local.shutdown()
        stub.shutdown()
