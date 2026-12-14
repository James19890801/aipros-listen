"""Verify long-transcript packing, source references and custom template propagation (mock provider)."""
from pathlib import Path
base_test=Path(__file__).with_name('test-local-meeting.py')
exec(base_test.read_text().split('with tempfile.TemporaryDirectory')[0],globals())
import re, sqlite3
class Fixture(http.server.BaseHTTPRequestHandler):
    summaries=[]
    asr=0
    def do_POST(self):
        raw=self.rfile.read(int(self.headers['Content-Length']))
        if self.path.startswith('/stream/'):
            k=raw[1];self.__class__.asr+=1  # Stable input marker across live and final ASR.
            out={'text':f'条目{k:02d}开始，负责人待确认，'+'会议资料待核对。'*105+f'条目{k:02d}结束','final':True}
        else:
            msg=json.loads(raw)['messages']
            self.summaries.append((msg[0]['content'],msg[-1]['content']))
            out={'choices':[{'message':{'content':'## 风险与待办\n- 负责人待确认 [00:00:01]；误引 [09:59:59]'}}]}
        b=json.dumps(out).encode()
        self.send_response(200);self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
    def log_message(self,*args):pass
mock=http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=mock.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='tributary-long-summary-') as d:
    env=dict(os.environ,PORT=str(port),TRIBUTARY_DATA_DIR=d,NODE_ENV='production',ICE_SERVERS='[]',LOG_LEVEL='warn',TRIBUTARY_LOCAL_ASR_PORT=str(mock.server_port))
    p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')],cwd=ROOT,env=env)
    try:
        wait_for(lambda:req('/api/health')[0]==200,30)
        assert req('/api/auth/local','POST',{'name':'虚构测试','phone':'13800000000'})[0]==200
        assert req('/api/local/settings','POST',{'asrMode':'local','summaryUrl':f'http://127.0.0.1:{mock.server_port}/summary','summaryModel':'仅测试','template':'只写风险与待办'} )[0]==200
        m=str(uuid.uuid4());t=str(uuid.uuid4()); mp='/api/local/meetings/'+m
        token=req('/api/local/meetings','POST',{'id':m,'title':'长会测试'})[1]['token']
        # Timestamp validation belongs to the original, still-supported legacy format.
        # Newly created meetings use editorial mode (covered by test-editorial-meeting).
        with sqlite3.connect(Path(d)/'tributary.db') as db:
            assert db.execute("UPDATE local_meetings SET summary_style='legacy' WHERE id=?",(m,)).rowcount==1
        assert req('/api/tracks','POST',{'recordingId':m,'clientTrackId':t,'type':'pcm','startOffsetMs':0,'mimeType':'audio/pcm;rate=16000;channels=1;format=s16le'},token)[0]==200
        tp='/api/tracks/'+t
        for i in range(21):assert req(tp+'/chunks/'+str(i),'PUT',bytes([16,i])*16000,token,True)[0]==200
        assert req(mp+'/stop','POST',{'interrupted':True})[0]==200
        assert req(tp+'/finalize','POST',{'finalChunkCount':21},token)[0]==200
        wait_for(lambda:req(mp)[1]['summaryState']=='ready',40)
        summary=req(mp)[1]['summary']
        assert '[00:00:01]' in summary and '[09:59:59]' not in summary and '时间位置待确认' in summary,summary
        assert len(Fixture.summaries)>=3, len(Fixture.summaries)
        assert all('只写风险与待办' in system for system,_ in Fixture.summaries)
        decisions=[]
        for _,body in Fixture.summaries[:-1]:
            for line in body.splitlines():
                if '录音中断' in line:continue
                match=re.fullmatch(r'\[\d\d:\d\d:\d\d\] 条目(\d\d)开始.*条目\1结束',line)
                assert match,line[:100]
                decisions.append(match[1])
        assert decisions==[f'{x:02d}' for x in range(21)],decisions
        print('PASS 21 original transcript rows kept intact with source time; custom template carried through every pass; summary automatic.')
    finally:
        p.terminate();p.wait(timeout=10)
