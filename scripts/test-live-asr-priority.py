"""A long old backlog must not starve a live turn; catch-up can bypass optional re-decoding."""
from pathlib import Path
base_test=Path(__file__).with_name('test-local-meeting.py')
exec(base_test.read_text().split('with tempfile.TemporaryDirectory')[0],globals())
from urllib.parse import urlsplit,parse_qs

class FakeLocal(http.server.BaseHTTPRequestHandler):
    calls=[]
    waiting=threading.Event()
    release=threading.Event()
    def do_POST(self):
        body=self.rfile.read(int(self.headers['Content-Length']))
        kind=body[0] if body else 0
        qs=parse_qs(urlsplit(self.path).query)
        FakeLocal.calls.append((kind,qs.get('fast')==['1']))
        if len(FakeLocal.calls)==1:
            FakeLocal.waiting.set()
            FakeLocal.release.wait(6)
        final=qs.get('finish')==['1']
        b=json.dumps({'text':'编号甲：确认发布','final':final}).encode()
        self.send_response(200)
        self.send_header('Content-Length',str(len(b)))
        self.end_headers()
        self.wfile.write(b)
    def log_message(self,*args): pass

fake=http.server.ThreadingHTTPServer(('127.0.0.1',0),FakeLocal)
threading.Thread(target=fake.serve_forever,daemon=True).start()

def make():
    m=str(uuid.uuid4()); t=str(uuid.uuid4())
    res=req('/api/local/meetings','POST',{'id':m,'title':'仅测试'})[1]
    msg={'recordingId':m,'clientTrackId':t,'type':'pcm','startOffsetMs':0,'mimeType':'audio/pcm;rate=16000;channels=1;format=s16le'}
    assert req('/api/tracks','POST',msg,res['token'])[0]==200
    return ('/api/local/meetings/'+m,'/api/tracks/'+t,res['token'])

def put(meeting,idx,c):
    _,path,tok=meeting
    assert req(path+'/chunks/'+str(idx),'PUT',bytes([c,55])*16000,tok,True)[0]==200

with tempfile.TemporaryDirectory(prefix='tributary-priority-') as d:
    env=dict(os.environ,PORT=str(port),TRIBUTARY_DATA_DIR=d,NODE_ENV='production',ICE_SERVERS='[]',LOG_LEVEL='warn',TRIBUTARY_LOCAL_ASR_PORT=str(fake.server_port))
    binary=os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')
    p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),binary],cwd=ROOT,env=env)
    try:
        wait_for(lambda:req('/api/health')[0]==200,30)
        assert req('/api/auth/local','POST',{'name':'虚构测试','phone':'13800000000'})[0]==200
        assert req('/api/local/settings','POST',{'asrMode':'local'})[0]==200
        old=make()
        put(old,0,11)
        assert FakeLocal.waiting.wait(5)
        for i in range(1,8):put(old,i,11)
        assert req(old[0]+'/stop','POST',{})[0]==200
        assert req(old[1]+'/finalize','POST',{'finalChunkCount':8},old[2])[0]==200
        live=make()
        for i in range(8):put(live,i,22)
        FakeLocal.release.set()
        wait_for(lambda:len(FakeLocal.calls)>=4,8)
        assert FakeLocal.calls[:4]==[(11,True),(22,True),(22,True),(22,True)],FakeLocal.calls[:4]
        assert req(live[0])[1]['partial']
        print('PASS latest live PCM was served before older backlog; fast draft stays enabled until archive final pass.')
    finally:
        FakeLocal.release.set();p.terminate();p.wait(timeout=10)
