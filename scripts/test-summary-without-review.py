"""Integration regression: model disagreement never requires a human to generate a summary."""
from pathlib import Path
base_test = Path(__file__).with_name('test-local-meeting.py')
exec(base_test.read_text().split('with tempfile.TemporaryDirectory')[0], globals())

class Disagree(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length', '0')))
        finish = self.path.endswith('finish=1')
        raw = json.dumps({
            'text': '编号甲：确认发布；小林跟进。', 'final': finish,
            'draft': '编号乙：确认发布；小林跟进。',
            'review': '候选结果与第一遍不同', 'alternative': '编号乙',
        }).encode()
        self.send_response(200)
        self.send_header('Content-Length',str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
    def log_message(self,*args): pass

fake_asr=http.server.ThreadingHTTPServer(('127.0.0.1',0),Disagree)
threading.Thread(target=fake_asr.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='tributary-no-user-review-') as d:
    env=dict(os.environ, PORT=str(port), TRIBUTARY_DATA_DIR=d, NODE_ENV='production',
             ICE_SERVERS='[]', LOG_LEVEL='warn', TRIBUTARY_LOCAL_ASR_PORT=str(fake_asr.server_port))
    p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')],cwd=ROOT,env=env)
    try:
        wait_for(lambda: req('/api/health')[0]==200,30)
        assert req('/api/auth/local','POST',{'name':'虚构测试','phone':'13800000000'})[0]==200
        assert req('/api/local/settings','POST',{'asrMode':'local','summaryUrl':f'http://127.0.0.1:{stub.server_port}/summary','summaryModel':'仅测试'})[0]==200
        mid=str(uuid.uuid4()); mp='/api/local/meetings/'+mid
        status,result=req('/api/local/meetings','POST',{'id':mid,'title':'无人工确认回归'})
        assert status==200
        token=result['token']; tid=str(uuid.uuid4())
        msg={'recordingId':mid,'clientTrackId':tid,'type':'pcm','startOffsetMs':0,'mimeType':'audio/pcm;rate=16000;channels=1;format=s16le'}
        assert req('/api/tracks','POST',msg,token)[0]==200
        tp='/api/tracks/'+tid
        assert req(tp+'/chunks/0','PUT',b'\x01\x10'*16000,token,True)[0]==200
        assert req(mp+'/stop','POST',{})[0]==200
        assert req(tp+'/finalize','POST',{'finalChunkCount':1},token)[0]==200
        def ready():
            row=req(mp)[1]
            return row if row['summaryState']=='ready' else None
        row=wait_for(ready,30)
        assert row['lines'][0]['text'].startswith('编号甲') and row['lines'][0]['review']
        assert row['summary']=='首次总结通过' and Model.calls['summary']==1
        print('PASS disagreement was stored for diagnostics; stop alone produced the final transcript and summary without human review.')
    finally:
        p.terminate()
        p.wait(timeout=10)
