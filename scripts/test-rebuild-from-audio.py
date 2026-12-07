"""Stored PCM is authoritative; rebuild stages output, survives restart and preserves prior versions."""
from pathlib import Path
base_test=Path(__file__).with_name('test-local-meeting.py')
exec(base_test.read_text().split('with tempfile.TemporaryDirectory')[0],globals())
import sqlite3
class LocalRebuild(http.server.BaseHTTPRequestHandler):
    calls=[]
    gate=threading.Event()
    def do_POST(self):
        pcm=self.rfile.read(int(self.headers['Content-Length']))
        self.calls.append(pcm[1] if pcm else 0)
        if len(self.calls)>1:self.gate.wait(8)
        msg={'text':f'编号甲：重转识别第 {pcm[1] if pcm else 0} 段。','final':True}
        b=json.dumps(msg).encode()
        try:
            self.send_response(200);self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
        except (BrokenPipeError,ConnectionResetError):pass
    def log_message(self,*args):pass
fixture=http.server.ThreadingHTTPServer(('127.0.0.1',0),LocalRebuild)
threading.Thread(target=fixture.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='tributary-rebuild-') as d:
    env=dict(os.environ,PORT=str(port),TRIBUTARY_DATA_DIR=d,NODE_ENV='production',
             ICE_SERVERS='[]',LOG_LEVEL='warn',TRIBUTARY_LOCAL_ASR_PORT=str(fixture.server_port))
    def start():
        p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')],cwd=ROOT,env=env)
        wait_for(lambda:req('/api/health')[0]==200,30)
        return p
    def stop(p):
        if p and p.poll() is None:p.terminate();p.wait(timeout=10)
    p=start()
    try:
        assert req('/api/auth/local','POST',{'name':'虚构测试','phone':'13800000000'})[0]==200
        assert req('/api/local/settings','POST',{'asrMode':'cloud','asrUrl':f'http://127.0.0.1:{stub.server_port}/asr','summaryUrl':f'http://127.0.0.1:{stub.server_port}/summary','summaryModel':'仅测试'})[0]==200
        mid=str(uuid.uuid4());mp='/api/local/meetings/'+mid;tid=str(uuid.uuid4())
        token=req('/api/local/meetings','POST',{'id':mid,'title':'从录音恢复测试'})[1]['token']
        assert req('/api/tracks','POST',{'recordingId':mid,'clientTrackId':tid,'type':'pcm','startOffsetMs':0,'mimeType':'audio/pcm;rate=16000;channels=1;format=s16le'},token)[0]==200
        tp='/api/tracks/'+tid
        samples=[bytes([1,x])*16000 for x in (16,17,18)]
        assert req(mp+'/rebuild','POST',{})[0]==409
        for i,a in enumerate(samples):assert req(tp+'/chunks/'+str(i),'PUT',a,token,True)[0]==200
        assert req(mp+'/stop','POST',{})[0]==200
        assert req(tp+'/finalize','POST',{'finalChunkCount':3},token)[0]==200
        wait_for(lambda:req(mp)[1]['summaryState']=='ready',20)
        initial=req(mp)[1]; cloud_calls=Model.calls['asr']
        assert req(mp+'/rebuild','POST',{})[0]==200
        assert req(mp+'/rebuild','POST',{})[0]==200
        def first_ready():
            row=req(mp)[1]
            return row if row.get('rebuild',{}).get('processed')==1 else None
        during=wait_for(first_ready,15)
        assert during['lines']==initial['lines'] and during['summary']==initial['summary']
        stop(p);p=None;LocalRebuild.gate.set();p=start()
        def success():
            row=req(mp)[1]
            return row if row.get('rebuild',{}).get('status')=='ready' and row['summaryState']=='ready' else None
        done=wait_for(success,25)
        assert Model.calls['asr']==cloud_calls
        assert all('重转识别' in l['text'] for l in done['lines']) and len(done['lines'])==3
        assert req(mp+'?after='+str(initial['lineCursor'])+'&rev=')[1]['lineDelta'] is False
        stored=req(mp+'/previous/'+done['previousVersion'])[1]
        assert [x['text'] for x in stored['lines']]==[x['text'] for x in initial['lines']]
        assert stored['summary']==initial['summary']
        with sqlite3.connect(Path(d)/'tributary.db') as db:
            assert db.execute('select count(*) from local_asr_rebuilds').fetchone()==(1,)
            assert db.execute('select count(*) from chunks where sha256 is not null').fetchone()==(3,)
        assert req(mp+'/wav/'+tid,raw=True)[1][44:]==b''.join(samples)
        print('PASS immutable PCM, no cloud ASR call, restart mid-rebuild, old data archived, new transcript and new summary.')
        filepath=Path(d)/'chunks'/tid/'1.bin'
        filepath.write_bytes(b'\x00'+samples[1][1:])
        # Disable the sealed fallback for this negative fixture. A valid
        # archive deliberately heals corruption of the loose copy.
        with sqlite3.connect(Path(d)/'tributary.db') as check:
            check.execute("UPDATE local_audio_archives SET status='failed' WHERE meeting_id=?",(mid,))
        assert req(mp+'/rebuild','POST',{})[0]==200
        wait_for(lambda:req(mp)[1].get('rebuild',{}).get('status')=='failed',15)
        failed=req(mp)[1]
        assert '校验' in failed['rebuild']['error'] and failed['lines']==done['lines'] and failed['summary']==done['summary']
        print('PASS a same-size corrupted PCM chunk aborts rebuild without replacing prior content.')
        filepath.write_bytes(samples[1])
        assert req('/api/local/settings','POST',{'asrMode':'cloud','asrUrl':''})[0]==200
        with sqlite3.connect(Path(d)/'tributary.db') as db:db.execute('delete from local_meeting_segments where track_id=?',(tid,))
        assert req(mp)[1]['lines']==[]
        assert req(mp+'/rebuild','POST',{})[0]==200
        assert len(wait_for(success,20)['lines'])==3
        print('PASS erased transcript rebuilt directly from the original on-disk PCM.')
    finally:LocalRebuild.gate.set();stop(p)
