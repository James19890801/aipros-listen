"""Contract: live draft -> sealed source -> final text -> one summary."""
from pathlib import Path
base_test=Path(__file__).with_name('test-local-meeting.py')
exec(base_test.read_text().split('with tempfile.TemporaryDirectory')[0],globals())
from urllib.parse import urlsplit,parse_qs
class Fixture(http.server.BaseHTTPRequestHandler):
    replay=threading.Event()
    release=threading.Event()
    final_inputs=[]
    draft_inputs=[]
    summary_inputs=[]
    def do_POST(self):
        data=self.rfile.read(int(self.headers['Content-Length']))
        if self.path.startswith('/stream/'):
            fast=parse_qs(urlsplit(self.path).query).get('fast')==['1']
            if fast:
                self.draft_inputs.append(data)
                out={'text':'草稿：待确认。','final':True}
            else:
                self.final_inputs.append(data);self.replay.set();self.release.wait(8)
                out={'text':f'编号甲：最终确认第 {data[1]} 段。','final':True}
        else:
            self.summary_inputs.append(json.loads(data)['messages'][-1]['content'])
            out={'choices':[{'message':{'content':'已根据定稿生成模拟总结。'}}]}
        b=json.dumps(out,ensure_ascii=False).encode()
        self.send_response(200);self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
    def log_message(self,*args):pass
mock=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=mock.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='tributary-archive-final-pass-') as d:
    d=Path(d)
    env=dict(os.environ,PORT=str(port),TRIBUTARY_DATA_DIR=str(d),NODE_ENV='production',
             ICE_SERVERS='[]',LOG_LEVEL='warn',TRIBUTARY_LOCAL_ASR_PORT=str(mock.server_port))
    p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')],cwd=ROOT,env=env)
    try:
        wait_for(lambda:req('/api/health')[0]==200,25)
        assert req('/api/auth/local','POST',{'name':'虚构测试','phone':'13800000000'})[0]==200
        assert req('/api/local/settings','POST',{'asrMode':'local','summaryUrl':f'http://127.0.0.1:{mock.server_port}/summary','summaryModel':'仅测试'})[0]==200
        mid=str(uuid.uuid4());mp='/api/local/meetings/'+mid;tid=str(uuid.uuid4())
        token=req('/api/local/meetings','POST',{'id':mid,'title':'定稿演练'})[1]['token']
        msg={'recordingId':mid,'clientTrackId':tid,'type':'pcm','startOffsetMs':0,'mimeType':'audio/pcm;rate=16000;channels=1;format=s16le'}
        assert req('/api/tracks','POST',msg,token)[0]==200
        tp='/api/tracks/'+tid
        a=b'\x00\x11'*16000;b=b'\x00\x12'*16000
        for i,blob in enumerate((a,b)):assert req(tp+'/chunks/'+str(i),'PUT',blob,token,True)[0]==200
        wait_for(lambda:len(req(mp)[1]['lines'])==2,10)
        draft=req(mp)[1]
        assert draft['finalPass']['status']=='draft' and len(Fixture.draft_inputs)==2 and not Fixture.summary_inputs
        assert req(mp+'/stop','POST',{})[0]==200
        time.sleep(1.4)
        assert req(mp)[1]['finalPass']['status']=='waiting_archive' and not Fixture.summary_inputs
        assert req(tp+'/finalize','POST',{'finalChunkCount':2},token)[0]==200
        assert Fixture.replay.wait(12)
        running=req(mp)[1]
        assert running['archive']['status']=='ready' and running['finalPass']['status']=='running'
        assert running['lines']==draft['lines'] and not Fixture.summary_inputs
        (d/'chunks'/tid/'1.bin').write_bytes(b'\x7f'*len(b))
        Fixture.release.set()
        wait_for(lambda:req(mp)[1]['summaryState']=='ready',22)
        done=req(mp)[1]
        assert done['finalPass']['status']=='ready' and len(done['lines'])==2
        assert Fixture.final_inputs==[a,b],list(map(len,Fixture.final_inputs))
        assert len(Fixture.summary_inputs)==1 and '最终确认第 18 段' in Fixture.summary_inputs[0] and '草稿' not in Fixture.summary_inputs[0]
        assert req(mp+'/previous/'+done['previousVersion'])[1]['lines'][0]['text']=='草稿：待确认。'
        print('PASS fast live draft, no summary before archive and final pass, sealed PCM used even when a loose chunk changes, final text sent once, original draft archived.')
    finally:
        Fixture.release.set();p.terminate();p.wait(timeout=10)
