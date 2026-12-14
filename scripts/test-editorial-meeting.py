import http.server, http.cookiejar, json, os, pathlib, random, re, sqlite3, subprocess, tempfile, threading, time, urllib.request, uuid
ROOT=pathlib.Path(__file__).resolve().parents[1]
requests=[]
class Model(http.server.BaseHTTPRequestHandler):
 def do_POST(self):
  b=self.rfile.read(int(self.headers['Content-Length']))
  if self.path=='/asr':
   val={'text':'先讨论放宽限制，周五 16:30 前验收。后来决定只做第一阶段，金额保留 1200 元。'}
  else:
   msg=json.loads(b)['messages']
   st,body=msg[0]['content'],msg[1]['content']
   requests.append((st,body))
   assert '录音时码' in st
   assert not re.search(r'^\[\d\d:\d\d:\d\d\] ',body,re.M),body[:75]
   if '这一步是做供合稿使用' in st or '合并相邻主题素材' in st:
    val={'choices':[{'message':{'content':'参与者先建议放宽限制，最后只做第一阶段；周五 16:30 前验收，金额 1200 元，另一个理由是减少误报。'}}]}
   else:
    val={'choices':[{'message':{'content':'## 概要\n\n先提放宽限制，最后只做第一阶段 [00:00:03]。\n\n## 验收\n\n周五 16:30 前验收，金额 1200 元。（录音时码：00:02:00—00:03:00）'}}]}
  raw=json.dumps(val).encode()
  self.send_response(200);self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
 def log_message(self,*a):pass
def poll(fn,timeout=20):
 t=time.monotonic()+timeout
 while time.monotonic()<t:
  try:
   x=fn()
   if x:return x
  except OSError: pass
  time.sleep(.12)
 raise RuntimeError('timed out')
model=http.server.ThreadingHTTPServer(('127.0.0.1',0),Model)
threading.Thread(target=model.serve_forever,daemon=True).start()
port=random.randrange(55000,61000)
base=f'http://127.0.0.1:{port}'
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
def req(path,data=None,token=None,method=None):
 h={}
 if token:h['Authorization']='Bearer '+token
 if isinstance(data,bytes):h['Content-Type']='application/octet-stream'
 elif data is not None:h['Content-Type']='application/json';data=json.dumps(data).encode()
 with opener.open(urllib.request.Request(base+path,data=data,headers=h,method=method),timeout=5) as r:return json.load(r)
with tempfile.TemporaryDirectory(prefix='editorial-meeting-test-') as d:
 env=dict(os.environ,PORT=str(port),TRIBUTARY_DATA_DIR=d,NODE_ENV='production',ICE_SERVERS='[]',LOG_LEVEL='error')
 p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')],cwd=ROOT,env=env)
 try:
  poll(lambda:req('/api/health').get('ok'))
  req('/api/auth/local',{'name':'合成测试','phone':'13800000000'})
  req('/api/local/settings',{'asrMode':'cloud','asrUrl':f'http://127.0.0.1:{model.server_port}/asr',
    'summaryUrl':f'http://127.0.0.1:{model.server_port}/summary','summaryModel':'fixture'})
  cfg=req('/api/local/settings')
  assert '概要' in cfg['template'] and '不写录音时码' in cfg['template']
  def meeting():
   mid=str(uuid.uuid4())
   root='/api/local/meetings'
   sid=req(root,{'id':mid,'title':'合成项目周会'})
   token=sid['token']
   t=str(uuid.uuid4())
   req('/api/tracks',{'recordingId':mid,'clientTrackId':t,'type':'pcm','mimeType':'audio/pcm;rate=16000;channels=1;format=s16le','startOffsetMs':0},token)
   return mid,token,t,root+'/'+mid
  def check(m):
   assert m['summaryStyle']=='editorial'
   assert '[00:00:03]' not in m['summary'] and '00:02:00' not in m['summary']
   assert '周五 16:30' in m['summary'] and '1200' in m['summary']
  _,token,track,mp=meeting()
  audio=b'\x00\x10'*32000
  req('/api/tracks/'+track+'/chunks/0',audio,token,'PUT')
  req('/api/tracks/'+track+'/finalize',{'finalChunkCount':1},token)
  req(mp+'/stop',{})
  check(poll(lambda:(m if (m:=req(mp))['summaryState']=='ready' else None)))
  assert len(requests)==1 and '直接使用' in requests[0][0]
  assert '周五 16:30' in requests[0][1]
  assert req(mp)['lines'][0]['at']==0
  old='先列已确认的决定，再列待办、负责人和截止时间。没有明确说到的标为「待确认」，不编造；能定位的关键结论注明原文时间。'
  req(mp+'/summary',{'template':old})
  check(poll(lambda:(m if (m:=req(mp))['summaryState']=='ready' else None)))
  assert old not in requests[-1][0] and len(requests)==2
  print('PASS short formatting, no synthetic cue times in requests, preserved real deadline and number, re-generation, saved timestamp unchanged',flush=True)

  mid,token,track,mp=meeting()
  # Seed real persisted subtitle rows with many topics without running any cloud service.
  for i in range(26):req('/api/tracks/'+track+'/chunks/'+str(i),b'\x08\x11'*1600,token,'PUT')
  with sqlite3.connect(pathlib.Path(d)/'tributary.db',timeout=4) as db:
   for i in range(26):
    db.execute("INSERT OR REPLACE INTO local_meeting_segments(track_id,first,last,at,text,model) VALUES(?,?,?,?,?,?)",
     (track,i,i,i*1000,f'话题 {i}。'+('为什么要调整？有人希望控制变更，最后保留一个反例和其他考虑。'*25),'synthetic'))
  req('/api/tracks/'+track+'/finalize',{'finalChunkCount':26},token)
  req(mp+'/stop',{'interrupted':True})
  check(poll(lambda:(m if (m:=req(mp))['summaryState']=='ready' else None)))
  assert sum('这一步是做供合稿使用' in prompt for prompt,_ in requests)>=2
  assert any('录音中断' in data for _,data in requests)
  assert '方案' in requests[-1][0]
  print('PASS long editorial extraction, preserving concrete discussion direction and no timestamp scaffold',flush=True)
 finally:
  p.terminate();p.wait(timeout=6);model.shutdown()
