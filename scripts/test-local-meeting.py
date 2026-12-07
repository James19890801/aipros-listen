import hashlib, http.cookiejar, http.server, json, os, pathlib, socket, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request, uuid, wave, io
ROOT=pathlib.Path(__file__).resolve().parents[1]
class Model(http.server.BaseHTTPRequestHandler):
 calls={'asr':0,'summary':0}
 def do_POST(self):
    b=self.rfile.read(int(self.headers['Content-Length']))
    if self.path=='/asr':
      assert b'RIFF' in b and b'WAVE' in b
      Model.calls['asr']+=1
      val={'text':'编号甲：确认发布；小林跟进。'}
    else:
      Model.calls['summary']+=1
      msg=json.loads(b)['messages']
      assert '编号甲' in msg[-1]['content']
      val={'choices':[{'message':{'content':'模板更改通过' if '只写决定' in msg[0]['content'] else '首次总结通过'}}]}
    out=json.dumps(val).encode()
    self.send_response(200);self.send_header('Content-Length',str(len(out)));self.end_headers();self.wfile.write(out)
 def log_message(self,*a): pass

def wait_for(f, timeout=20):
 deadline=time.monotonic()+timeout
 while time.monotonic()<deadline:
  try:
   val=f()
   if val:return val
  except urllib.error.URLError:pass
  time.sleep(.1)
 raise RuntimeError('timed out')

stub=http.server.ThreadingHTTPServer(('127.0.0.1',0),Model)
threading.Thread(target=stub.serve_forever,daemon=True).start()
with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
base=f'http://127.0.0.1:{port}'
cookies=http.cookiejar.CookieJar()
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPCookieProcessor(cookies))
def req(path,method='GET',data=None,token=None,raw=False):
 h={}
 if token:h['Authorization']='Bearer '+token
 if data is not None:h['Content-Type']='application/octet-stream' if raw else 'application/json'
 if data is not None and not raw:data=json.dumps(data).encode()
 q=urllib.request.Request(base+path,data=data,headers=h,method=method)
 try:
  with opener.open(q,timeout=30 if path.endswith('/wav') else 8) as r:
   b=r.read()
   return r.status,(b if raw else json.loads(b))
 except urllib.error.HTTPError as e:return e.code,e.read()

with tempfile.TemporaryDirectory(prefix='tributary-local-test-') as d:
 env=dict(os.environ,PORT=str(port),TRIBUTARY_DATA_DIR=d,NODE_ENV='production',ICE_SERVERS='[]',LOG_LEVEL='warn')
 def start():
  p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')],cwd=ROOT,env=env)
  try:wait_for(lambda:req('/api/health')[0]==200)
  except: p.terminate();p.wait(timeout=5);raise
  return p
 def stop(p):
  p.terminate();p.wait(timeout=5)
 p=start()
 try:
  assert req('/api/auth/local','POST',{'name':'虚构测试','phone':'13800000000'})[0]==200
  assert req('/api/local/settings')[1].get('asrUrl') is None
  assert req('/api/local/settings','POST',{'asrUrl':f'http://127.0.0.1:{stub.server_port}/asr','summaryUrl':f'http://127.0.0.1:{stub.server_port}/summary','summaryModel':'仅测试'})[0]==200
  root='/api/local/meetings'
  mid=str(uuid.uuid4()); info=req(root,'POST',{'id':mid,'title':'测试会议'})[1]
  assert info['id']==mid
  assert req(root,'POST',{'id':mid})[1]['token']==info['token']
  assert req(root,'POST',{'id':str(uuid.uuid4())})[0]==409
  token=info['token'];track=str(uuid.uuid4());fmt='audio/pcm;rate=16000;channels=1;format=s16le'
  arg={'recordingId':mid,'clientTrackId':track,'type':'pcm','mimeType':fmt,'startOffsetMs':0}
  assert req('/api/tracks','POST',arg,token)[1]['track']['id']==track
  assert req('/api/tracks','POST',arg,token)[1]['track']['id']==track
  t='/api/tracks/'+track; mp=root+'/'+mid
  a=b'\x00\x10'*16000;b=b'\x00\x11'*16000
  assert req(t+'/chunks/0','PUT',a,token,True)[0]==200
  assert req(t+'/chunks/2','PUT',a,token,True)[0]==200
  assert req(t+'/finalize','POST',{'finalChunkCount':3},token)[0]==409
  stop(p);p=start()
  assert req(t+'/chunks/0','PUT',a,token,True)[0]==200
  assert req(t+'/chunks/0','PUT',b,token,True)[0]==409
  assert req(t+'/chunks/1','PUT',b,token,True)[0]==200
  wait_for(lambda:req(mp)[1]['lines'],5)
  assert len(req(mp)[1]['lines'])==1, 'partial tail must wait for finalize'
  cursor=req(mp)[1]['lineCursor']
  unchanged=req(mp+'?after='+str(cursor))[1]
  assert unchanged['lineDelta'] and not unchanged['lines']

  assert req(mp)[1]['stopped'] is None
  assert req(mp+'/stop','POST',{'interrupted':True})[0]==200
  assert req(t+'/finalize','POST',{'finalChunkCount':3},token)[0]==200
  wait_for(lambda:req(mp)[1]['summaryState']=='ready')
  changed=req(mp+'?after='+str(cursor))[1]
  assert changed['lineDelta'] and len(changed['lines'])==1 and changed['lineCursor']>cursor

  data=req(mp+'/wav/'+track,raw=True)[1]
  with wave.open(io.BytesIO(data),'rb') as wav:
   assert (wav.getnchannels(),wav.getframerate(),wav.getsampwidth())==(1,16000,2)
   assert wav.readframes(48000)==a+b+a
  assert req(mp+'/summary','POST',{'template':'只写决定'})[0]==200
  wait_for(lambda:req(mp)[1]['summary']=='模板更改通过')
  assert Model.calls=={'asr':2,'summary':2},Model.calls
  print('PASS：原生分片上传、后端重启、同号冲突、录制中原文、WAV 字节、停录总结、换模板不重转。',flush=True)
  if '--long' in sys.argv:
   assert req('/api/local/settings','POST',{'asrUrl':'','summaryUrl':''})[0]==200
   mid=str(uuid.uuid4()); info=req(root,'POST',{'id':mid,'title':'四小时合成样本'})[1];token=info['token']
   track=str(uuid.uuid4());arg.update(recordingId=mid,clientTrackId=track)
   assert req('/api/tracks','POST',arg,token)[0]==200
   t='/api/tracks/'+track;mp=root+'/'+mid
   want=hashlib.sha256()
   with urllib.request.urlopen(base+'/api/health',timeout=5):pass
   for i in range(4800):
    data=(i.to_bytes(2,'little'))*48000
    want.update(data)
    assert req(t+'/chunks/'+str(i),'PUT',data,token,True)[0]==200,i
    if i+1 in (1200,2400,3600):print('合成分片已保存',i+1,flush=True)
   assert req(t+'/chunks/4800','PUT',a,token,True)[0]==400
   assert req(t+'/finalize','POST',{'finalChunkCount':4800},token)[0]==200
   assert req(mp+'/stop','POST',{})[0]==200
   fetch=urllib.request.Request(base+mp+'/wav/'+track)
   got=hashlib.sha256()
   with opener.open(fetch,timeout=30) as r:
    hdr=r.read(44)
    assert int.from_bytes(hdr[40:44],'little')==460800000
    for chunk in iter(lambda:r.read(1024*1024),b''):got.update(chunk)
   assert want.digest()==got.digest()
   print('PASS：4800 个 PCM 分片，四小时音频导出 460800000 字节且 SHA-256 一致；非墙钟四小时。',flush=True)
 finally:stop(p)
