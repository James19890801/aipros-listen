"""Mac integration test: synthetic speech, live partials, local ASR process restart, reversible switch."""
import io, urllib.parse
test_file=__file__
__file__=str(__import__('pathlib').Path(__file__).with_name('test-local-meeting.py'))
exec(__import__('pathlib').Path(__file__).read_text().split('with tempfile.TemporaryDirectory')[0],globals())
TEST_PORT=os.environ.get('TRIBUTARY_LOCAL_ASR_PORT','4199')
ASR=ROOT/'data/asr-local'
MODEL=ASR/'sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30'
assert (MODEL/'encoder.int8.onnx').is_file()
def stop(p):
    if p and p.poll() is None:
        p.terminate()
        p.wait(timeout=8)
def worker():
    p=subprocess.Popen([str(ASR/'venv/bin/python'),str(ROOT/'scripts/local-sherpa-asr.py'),'--model-dir',str(MODEL),'--port',TEST_PORT])
    try:
        wait_for(lambda: urllib.request.urlopen(f'http://127.0.0.1:{TEST_PORT}/health',timeout=1).status==200,20)
        return p
    except: stop(p);raise
def synth(d,text):
    a=str(pathlib.Path(d)/'sample.aiff'); w=str(pathlib.Path(d)/'sample.wav')
    subprocess.run(['/usr/bin/say','-v','Tingting','-r','160','-o',a,text],check=True)
    subprocess.run(['/usr/bin/afconvert',a,w,'-f','WAVE','-d','LEI16@16000','-c','1'],check=True)
    with wave.open(w,'rb') as f:return f.readframes(f.getnframes())
def begin():
    mid=str(uuid.uuid4());mp='/api/local/meetings/'+mid
    info=req('/api/local/meetings','POST',{'id':mid,'title':'虚构测试'})[1]
    tid=str(uuid.uuid4()); token=info['token']
    args={'recordingId':mid,'clientTrackId':tid,'type':'pcm','mimeType':'audio/pcm;rate=16000;channels=1;format=s16le','startOffsetMs':0}
    assert req('/api/tracks','POST',args,token)[0]==200
    return mp,'/api/tracks/'+tid,token
def put(t,token,i,x):assert req(t+'/chunks/'+str(i),'PUT',x,token,True)[0]==200
def finish(mp,t,token,n):
    assert req(mp+'/stop','POST',{})[0]==200
    assert req(t+'/finalize','POST',{'finalChunkCount':n},token)[0]==200
try: urllib.request.urlopen(f'http://127.0.0.1:{TEST_PORT}/health',timeout=1)
except urllib.error.URLError: pass
else: raise RuntimeError("test needs unused loopback bridge port; will not stop a running service")
with tempfile.TemporaryDirectory(prefix='tributary-sherpa-e2e-') as d:
    raw=synth(d,'今天开会讨论蓝色封面现在开始核对项目进度然后安排周五提交会议纪要。')
    parts=[raw[i:i+32000] for i in range(0,len(raw),32000)]
    assert len(parts)>4
    w=worker()
    env=dict(os.environ,PORT=str(port),TRIBUTARY_DATA_DIR=d,TRIBUTARY_LOCAL_ASR_PORT=TEST_PORT,NODE_ENV='production',ICE_SERVERS='[]',LOG_LEVEL='warn')
    p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),'server/dist/index.js'],cwd=ROOT,env=env)
    try:
        wait_for(lambda:req('/api/health')[0]==200)
        assert req('/api/auth/local','POST',{'name':'虚构测试','phone':'13800000000'})[0]==200
        config={'asrMode':'local','asrUrl':f'http://127.0.0.1:{stub.server_port}/asr','summaryModel':'仅测试'}
        assert req('/api/local/settings','POST',config)[0]==200
        mp,t,token=begin()
        start=time.monotonic()
        for i in range(3):
            time.sleep(max(0,start+i+1-time.monotonic()))
            put(t,token,i,parts[i])
            if req(mp)[1].get('partial'): break
        partial=wait_for(lambda:req(mp)[1].get('partial'),12)
        assert partial[0]['text'] and req(mp)[1]['stopped'] is None
        assert not req(mp)[1]['lines'], 'need an uncommitted phrase before restart'
        print(f"PASS local partial before stop (observed by test): {time.monotonic()-start:.2f}s",flush=True)
        stop(w);w=None
        for j in range(i+1,len(parts)):put(t,token,j,parts[j])
        wait_for(lambda:req(mp)[1].get('asrError'),10)
        w=worker()
        finish(mp,t,token,len(parts))
        def final_text():
            s=req(mp)[1];txt=''.join(v['text'] for v in s['lines'])
            return txt if '周五' in txt and not s.get('partial') and not s.get('asrError') else ''
        saved=wait_for(final_text,30)
        assert '封面' in saved and Model.calls['asr']==0,saved
        with __import__('sqlite3').connect(pathlib.Path(d)/'tributary.db') as database:
            assert database.execute("select count(*) from local_meeting_segments where first_text is not null and length(first_text)>0").fetchone()[0]>0
        assert json.load(urllib.request.urlopen(f'http://127.0.0.1:{TEST_PORT}/health'))['secondPass']
        print('PASS second pass enabled and original first pass stored.',flush=True)
        print("PASS local process restart replayed durable PCM, including the tail, without calling cloud ASR.",flush=True)
        assert req('/api/local/settings','POST',{'asrMode':'cloud'})[0]==200
        prefs=req('/api/local/settings')[1]
        assert prefs['asrMode']=='cloud' and prefs['summaryModel']==config['summaryModel']
        assert ''.join(v['text'] for v in req(mp)[1]['lines'])==saved
        mp2,t2,token2=begin()
        for j in range(2):put(t2,token2,j,parts[j])
        wait_for(lambda:req(mp2)[1]['lines'],10)
        finish(mp2,t2,token2,2)
        assert Model.calls['asr']==1
        assert req('/api/local/settings','POST',{'asrMode':'local'})[0]==200
        print("PASS switch back and forth, cloud settings retained, no transcript rewrite and no summary setting change.",flush=True)
    finally:stop(p);stop(w)
