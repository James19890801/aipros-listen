"""Original PCM must survive app exit, interrupted archive publish and DB acknowledgement loss."""
from pathlib import Path
base_test=Path(__file__).with_name('test-local-meeting.py')
exec(base_test.read_text().split('with tempfile.TemporaryDirectory')[0],globals())
import sqlite3,signal
class LocalReplay(http.server.BaseHTTPRequestHandler):
    decoded=[]
    def do_POST(self):
        pcm=self.rfile.read(int(self.headers['Content-Length']))
        self.decoded.append(pcm)
        b=json.dumps({'text':'编号甲：由存档录音恢复。','final':True}).encode()
        self.send_response(200);self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
    def log_message(self,*args):pass
fixture=http.server.ThreadingHTTPServer(('127.0.0.1',0),LocalReplay)
threading.Thread(target=fixture.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='tributary-sealing-') as d:
    d=Path(d)
    env=dict(os.environ,PORT=str(port),TRIBUTARY_DATA_DIR=str(d),NODE_ENV='production',ICE_SERVERS='[]',LOG_LEVEL='warn',TRIBUTARY_LOCAL_ASR_PORT=str(fixture.server_port))
    def start():
        p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')],cwd=ROOT,env=env)
        wait_for(lambda:req('/api/health')[0]==200,30)
        return p
    def stop(p,kill=False):
        if p and p.poll() is None:
            p.send_signal(signal.SIGKILL if kill else signal.SIGTERM);p.wait(timeout=10)
    p=start()
    try:
        assert req('/api/auth/local','POST',{'name':'虚构测试','phone':'13800000000'})[0]==200
        assert req('/api/local/settings','POST',{'asrMode':'cloud','asrUrl':''})[0]==200
        mid=str(uuid.uuid4());mp='/api/local/meetings/'+mid
        token=req('/api/local/meetings','POST',{'id':mid,'title':'封存故障测试'})[1]['token']
        captures=[]
        for i,offset in enumerate((0,3500)):
            tid=str(uuid.uuid4()); blob=bytes([i+1,i+20])*16000
            msg={'recordingId':mid,'clientTrackId':tid,'type':'pcm','startOffsetMs':offset,'mimeType':'audio/pcm;rate=16000;channels=1;format=s16le'}
            assert req('/api/tracks','POST',msg,token)[0]==200
            tp='/api/tracks/'+tid
            assert req(tp+'/chunks/0','PUT',blob,token,True)[0]==200
            assert req(tp+'/finalize','POST',{'finalChunkCount':1},token)[0]==200
            captures.append((tid,tp,blob))
        assert req(mp+'/archive/manifest.json')[0]==409
        stop(p,kill=True);p=None
        # A crash before stop must leave both chunks in place. Inject an abandoned
        # staging directory as if a previous attempt crashed before commit.
        root=d/'recording-archives';tmp=root/(mid+'.staging');tmp.mkdir(parents=True)
        (tmp/'recording.wav').write_bytes(b'partial')
        p=start()
        assert req(mp)[1]['stopped'] is None
        assert req(mp+'/stop','POST',{'interrupted':True})[0]==200
        wait_for(lambda:req(mp)[1].get('archive',{}).get('status')=='ready',25)
        manifest=req(mp+'/archive/manifest.json')[1]
        wav=req(mp+'/archive/recording.wav',raw=True)[1]
        assert manifest['timeline']=='concatenated-captured-audio-no-inserted-silence'
        assert manifest['interrupted'] is True
        assert {'fromMs':1000,'toMs':3500} in manifest['gaps']
        assert hashlib.sha256(wav).hexdigest()==manifest['wavSha256']
        assert not tmp.exists()
        for t,_,blob in captures:assert (d/'chunks'/t/'0.bin').read_bytes()==blob
        with wave.open(io.BytesIO(wav),'rb') as f:
            assert (f.getframerate(),f.getnchannels(),f.getsampwidth())==(16000,1,2)
            assert f.readframes(64000)==b''.join(x[2] for x in captures)
        rq=urllib.request.Request(base+mp+'/archive/recording.wav',headers={'Range':'bytes=44-47'})
        with opener.open(rq,timeout=5) as f:
            assert f.status==206 and f.read()==wav[44:48]
        print('PASS unplanned process kill before stop, interrupted staging, gap manifest, WAV hash, unmodified chunks and range download.',flush=True)
        stop(p);p=None
        with sqlite3.connect(d/'tributary.db') as con:
            con.execute("UPDATE local_audio_archives SET status='sealing' WHERE meeting_id=?",(mid,))
        t,_,blob=captures[0]
        (d/'chunks'/t/'0.bin').unlink() # Test the sealed fallback only on isolated fixture.
        p=start()
        wait_for(lambda:req(mp)[1].get('archive',{}).get('status')=='ready',25)
        assert req(mp+'/archive/manifest.json')[1]['sealedAt']==manifest['sealedAt']
        assert req(mp+'/archive/recording.wav',raw=True)[1]==wav
        assert req(mp+'/rebuild','POST',{})[0]==200
        wait_for(lambda:req(mp)[1].get('rebuild',{}).get('status')=='ready',25)
        assert LocalReplay.decoded==[x[2] for x in captures]
        print('PASS a committed archive is re-verified after lost DB acknowledgement, and deleted loose audio is recovered from the archive for ASR.',flush=True)
        mid2=str(uuid.uuid4());mp2='/api/local/meetings/'+mid2
        token2=req('/api/local/meetings','POST',{'id':mid2,'title':'损坏封存测试'})[1]['token']
        tid2=str(uuid.uuid4());tp2='/api/tracks/'+tid2
        sample=b'\x16\x22'*16000
        assert req('/api/tracks','POST',{'recordingId':mid2,'clientTrackId':tid2,'type':'pcm','startOffsetMs':0,'mimeType':'audio/pcm;rate=16000;channels=1;format=s16le'},token2)[0]==200
        assert req(tp2+'/chunks/0','PUT',sample,token2,True)[0]==200
        assert req(tp2+'/finalize','POST',{'finalChunkCount':1},token2)[0]==200
        damaged=b'\x00'+sample[1:]
        source=d/'chunks'/tid2/'0.bin';source.write_bytes(damaged)
        assert req(mp2+'/stop','POST',{})[0]==200
        wait_for(lambda:req(mp2)[1].get('archive',{}).get('status')=='failed',25)
        assert source.read_bytes()==damaged and req(mp2+'/archive/recording.wav')[0]==409
        print('PASS damaged source has no published archive; original files remain untouched.',flush=True)
    finally:stop(p)
