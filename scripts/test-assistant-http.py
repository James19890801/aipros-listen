import http.server, http.cookiejar, json, os, pathlib, random, subprocess, tempfile, threading, time, urllib.request, urllib.error, uuid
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
   assert json.loads(b)['model']=='fixture'
   assert 'Authorization' not in self.headers
   if '按编号逐段' in st: content=[dict(n=1,text='最后只做第一阶段，周五 16:30 前验收，金额为 1200 元。',topic='验收')]
   elif '提取标题' in st: content=dict(title='第一阶段验收安排',abstract='周五前完成验收。')
   elif '划分章节' in st: content=[dict(start=1,title='验收',summary='周五前完成验收。')]
   elif '仅润色' in st:
    assert json.loads(body)[0]['target']
    content=dict(text='只做第一阶段，周五 16:30 前验收，金额 1200 元。')
   elif '回答问题' in st:
    assert '验收' in body and '1200' in body
    if json.loads(b).get("stream"):
     self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
     for word in ['金额为 ', '1200 元。']:
      frame=('data: '+json.dumps({'choices':[{'delta':{'content':word,'reasoning_content':'private'}}]},ensure_ascii=False)+'\r\n\r\n').encode()
      self.wfile.write(frame[:frame.find(word.encode())+1]);self.wfile.flush()
      self.wfile.write(frame[frame.find(word.encode())+1:]);self.wfile.flush()
      time.sleep(.18)
     if '模拟断流' not in body:self.wfile.write(b'data: [DONE]\n\n')
     return
    content='金额为 1200 元。'
   elif '归纳重点' in st or '详细纪要' in st: content='周五验收第一阶段。'
   else: raise AssertionError('unexpected task')
   val={'choices':[{'message':{'content':content if isinstance(content,str) else json.dumps(content,ensure_ascii=False)}}]}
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
with tempfile.TemporaryDirectory(prefix='assistant-test-') as d:
 env=dict({k:v for k,v in os.environ.items() if not k.startswith('LISTEN_ASSISTANT_')},PORT=str(port),TRIBUTARY_DATA_DIR=d,NODE_ENV='production',ICE_SERVERS='[]',LOG_LEVEL='error')
 p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')],cwd=ROOT,env=env)
 try:
  poll(lambda:req('/api/health').get('ok'))
  req('/api/auth/local',{'name':'合成测试','phone':'13800000000'})
  uid=req('/api/auth/me')['user']['id']
  assert req('/api/local/settings').get('summaryKind')!='assistant'
  p.terminate();p.wait(timeout=6)
  env.update(LISTEN_ASSISTANT_USER_ID=uid,LISTEN_ASSISTANT_MODEL='fixture',
             LISTEN_ASSISTANT_URL=f'http://127.0.0.1:{model.server_port}/completion')
  p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')],cwd=ROOT,env=env)
  poll(lambda:req('/api/health').get('ok'))
  req('/api/local/settings',{'asrMode':'cloud','asrUrl':f'http://127.0.0.1:{model.server_port}/asr'})
  cfg=req('/api/local/settings')
  assert cfg['summaryKind']=='assistant' and 'summaryKey' not in cfg and not cfg.get('summaryUrl')
  def meeting():
   mid=str(uuid.uuid4())
   root='/api/local/meetings'
   sid=req(root,{'id':mid,'title':'合成项目周会'})
   token=sid['token']
   t=str(uuid.uuid4())
   req('/api/tracks',{'recordingId':mid,'clientTrackId':t,'type':'pcm','mimeType':'audio/pcm;rate=16000;channels=1;format=s16le','startOffsetMs':0},token)
   return mid,token,t,root+'/'+mid
  _,token,track,mp=meeting()
  audio=b'\x00\x10'*32000
  req('/api/tracks/'+track+'/chunks/0',audio,token,'PUT')
  req('/api/tracks/'+track+'/finalize',{'finalChunkCount':1},token)
  req(mp+'/stop',{})
  m=poll(lambda:(m if (m:=req(mp))['summaryState']=='ready' else None))
  assert m['title']=='合成项目周会' and m['edition']['title']=='第一阶段验收安排'
  assert m['edition']['chapters'][0]['title']=='验收'
  assert '周五' in m['edition']['overview'] and '周五' in m['edition']['minutes']
  assert m['edition']['transcript'][0]['topic']=='验收'
  turn=req(mp+'/questions',{'question':'验收金额是多少？'})['turns'][-1]
  assert '1200' in turn['answer']
  def stream(question=None):
   payload=json.dumps({'question':question}).encode() if question else None
   return opener.open(urllib.request.Request(base+mp+'/questions',payload,{'Content-Type':'application/json','Accept':'text/event-stream'}),timeout=5)
  with stream("请核对验收金额") as first:
   assert first.headers.get_content_type()=="text/event-stream"
   assert first.readline().strip()==b'event: start'
   first.readline();first.readline()
   assert first.readline().strip()==b'event: delta'
   assert json.loads(first.readline()[6:])['text']=='金额为 '
   assert req(mp+'/questions')['pending']
   with stream() as resumed:
    assert resumed.readline().strip()==b'event: start'
    assert json.loads(resumed.readline()[6:])['text'].startswith("金额为 ")
    assert b'event: done' in resumed.read()
   tail=first.read().decode()
   assert '1200 元。' in tail and 'event: done' in tail and 'private' not in tail
  assert len(req(mp+'/questions')['turns'])==2
  with stream("模拟断流") as broken:
   events=broken.read()
   assert b'event: failed' in events and b'event: done' not in events
  assert req(mp+'/questions')['pending']==False and len(req(mp+'/questions')['turns'])==2
  print('PASS split UTF-8, incremental SSE, rejoin, no private metadata, truncated answer discarded')
  line=m['lines'][0]
  edit=req(mp+'/polish',{'key':line['key']})
  assert edit['source']==line['text'] and edit['text']!=line['text']
  assert req(mp)['lines'][0]==line
  p.terminate();p.wait(timeout=6)
  env['LISTEN_ASSISTANT_USER_ID']=str(uuid.uuid4())
  p=subprocess.Popen([os.environ.get('TRIBUTARY_NODE','node'),os.environ.get('TRIBUTARY_TEST_NODE','server/dist/index.js')],cwd=ROOT,env=env)
  poll(lambda:req('/api/health').get('ok'))
  assert req('/api/local/settings').get('summaryKind')!='assistant'
  try:req(mp+'/questions')
  except urllib.error.HTTPError as err:assert err.code==404
  else:raise AssertionError('cross-account read')
  print('PASS account isolation, assistant edition, Q&A and non-destructive polish')
 finally:
  p.terminate();p.wait(timeout=6)
  model.shutdown();model.server_close()
