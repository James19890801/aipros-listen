"""A delayed managed result survives a server restart without reposting the transcript."""
from pathlib import Path
base_test=Path(__file__).with_name('test-local-meeting.py')
exec(base_test.read_text().split('with tempfile.TemporaryDirectory')[0],globals())

class Managed(http.server.BaseHTTPRequestHandler):
    sends=0
    sessions=0
    return_final=False
    def deliver(self,out):
        b=json.dumps(out).encode()
        self.send_response(200);self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path=='/sessions':
            self.__class__.sessions+=1
            return self.deliver({'id':'sesn_TEST123'})
        assert self.path=='/sessions/sesn_TEST123/events'
        assert '编号甲' in body['input'][0]['content'][0]['text']
        self.__class__.sends+=1
        return self.deliver({'data':[]})
    def do_GET(self):
        assert self.path.startswith('/sessions/sesn_TEST123/events')
        if not self.return_final:
            return self.deliver({'data':[{'type':'session_status','content':[{'data':{'session_status':'running'}}]}]})
        return self.deliver({'data':[
            {'type':'session_status','content':[{'data':{'session_status':'idle','stop_reason':{'type':'end_turn'}}}]},
            {'type':'message','role':'assistant','content':[{'type':'text','text':'已接回迟到总结'}]},
        ]})
    def log_message(self,*args):pass

remote=http.server.ThreadingHTTPServer(('127.0.0.1',0),Managed)
threading.Thread(target=remote.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='tributary-managed-recovery-') as d:
    hook=Path(d)/'hook.mjs'
    hook.write_text('''
const real=globalThis.fetch;
globalThis.fetch=(url,init)=>{
 const expected="https://fixture.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio";
 return real(typeof url==="string"&&url.startsWith(expected+"/")?
   "http://127.0.0.1:"+process.env.SUMMARY_FIXTURE_PORT+url.slice(expected.length):url,init);
};
''')
    env=dict(os.environ,PORT=str(port),TRIBUTARY_DATA_DIR=d,NODE_ENV='production',
             ICE_SERVERS='[]',LOG_LEVEL='warn',SUMMARY_FIXTURE_PORT=str(remote.server_port))
    current=os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')
    def start(build=current):
        p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),'--import',str(hook),build],cwd=ROOT,env=env)
        wait_for(lambda:req('/api/health')[0]==200,30)
        return p
    def stop(p):
        if p and p.poll() is None:p.terminate();p.wait(timeout=10)
    p=start()
    try:
        assert req('/api/auth/local','POST',{'name':'虚构测试','phone':'13800000000'})[0]==200
        assert req('/api/local/settings','POST',{'asrMode':'cloud','asrUrl':f'http://127.0.0.1:{stub.server_port}/asr','summaryKind':'bailian-managed','summaryUrl':'https://fixture.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio','summaryKey':'fake-local-test-only','summaryModel':'agent_TEST123'})[0]==200
        mid=str(uuid.uuid4());mp='/api/local/meetings/'+mid;tid=str(uuid.uuid4())
        token=req('/api/local/meetings','POST',{'id':mid,'title':'慢回复测试'})[1]['token']
        msg={'recordingId':mid,'clientTrackId':tid,'type':'pcm','startOffsetMs':0,'mimeType':'audio/pcm;rate=16000;channels=1;format=s16le'}
        assert req('/api/tracks','POST',msg,token)[0]==200
        tp='/api/tracks/'+tid
        assert req(tp+'/chunks/0','PUT',b'\x01\x10'*16000,token,True)[0]==200
        assert req(mp+'/stop','POST',{})[0]==200
        assert req(tp+'/finalize','POST',{'finalChunkCount':1},token)[0]==200
        wait_for(lambda:req(mp)[1]['summaryState']=='pending_remote',30)
        template=req(mp)[1]['template']
        assert req(mp+'/summary','POST',{'template':template})[0]==200
        assert Managed.sends==1 and Managed.sessions==1
        stop(p);p=None
        Managed.return_final=True
        p=start(os.environ.get('TRIBUTARY_TEST_RESTART_NODE',current))
        wait_for(lambda:req(mp)[1]['summaryState']=='ready',30)
        assert req(mp)[1]['summary']=='已接回迟到总结'
        assert Managed.sends==1 and Managed.sessions==1,(Managed.sends,Managed.sessions)
        print('PASS slow upstream remains generating; same-template click and server restart recover final result with exactly one submit.')
    finally:stop(p)
