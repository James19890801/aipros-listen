"""Loopback-only, stateful Sherpa-ONNX stream bridge for local recording."""
import argparse
import os
import select
import struct
import subprocess
import http.server
import json
import re
import time
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
import numpy as np
import sherpa_onnx

# Hand off critical differences rather than silently changing amounts, dates or negation.
CRITICAL = re.compile(r"不通过|不同意|不能|不得|不予|未经|禁止|未通过|没通过|不再|没有|未|不|无|没|(?:周|星期)[一二三四五六日天]|[〇零一二两三四五六七八九十百千万亿0-9]+(?:点[〇零一二两三四五六七八九0-9]+|[.,][0-9]+)?(?:年|月|日|号|元|块|天|周|小时|分钟|点|分|%|％|人|次|笔|件|单|期)?")
def normalize(text):
    return "".join(c for c in unicodedata.normalize("NFKC",text)
                   if not (c.isspace() or (unicodedata.category(c).startswith("P") and c not in "%.,") ))
def choose_final(draft, candidate, failed=False):
    d,p=draft.strip(),candidate.strip()
    if not d and not p: return "",None,None
    if failed or not p: return d,None,("复听未得到结果，已保留第一遍原文" if d else None)
    if not d: return p,None,"第二遍恢复了文字，建议核对"
    if normalize(d)==normalize(p): return p,None,None
    if CRITICAL.findall(normalize(d))!=CRITICAL.findall(normalize(p)):
        return d,p,"两遍对数字、日期或否定词有分歧，已保留第一遍"
    # A large disagreement frequently indicates a bad boundary or background voice.
    nd,np_=normalize(d),normalize(p)
    if not np_ or abs(len(nd)-len(np_))>max(3,len(nd)*0.3):
        return d,p,"两遍文字长度差异较大，已保留第一遍"
    return p,None,None


import difflib
# Focus review on quantities, explicit date/time and full negation phrases, not
# single Chinese characters inside ordinary words (不同、无论、第一, etc).
FACTS=re.compile(r'(?<![A-Za-z])(?:\d{1,4}(?:[.,:/-]\d+)*(?:[%％]|年|月|日|点|元|万|亿|小时|分钟|天|个)?)|(?:周|星期)[一二三四五六日天]|(?:[零〇一二两三四五六七八九十百千万亿]+(?:点[零〇一二两三四五六七八九]+)?)(?:百分点|个点|年|月|日|天|点|元|块|小时|分钟|周|笔|万元|亿元)|(?:百分之|万分之)[零〇一二两三四五六七八九十百千万亿]+')
NEG=re.compile(r'不(?:通过|同意|能|得|是|要|建议|再|予|接受|支持|参与|包含|应该|批准|允许)|没有|没(?:通过|同意|发|做|给|到)|未(?:通过|同意|提交)|禁止|从未|除外|\b(?:not|no|never|without)\b',re.I)
def normalize_fact(s):
 return re.sub(r'\s+','',unicodedata.normalize('NFKC',s.lower()))
def choose_mlx(draft, candidate):
    d,p=draft.strip(),candidate.strip()
    dn,pn=normalize_fact(d),normalize_fact(p)
    da,pa=FACTS.findall(dn),FACTS.findall(pn)
    if d and ((da and pa and da!=pa) or NEG.findall(d)!=NEG.findall(p)):
        return p,d,"两遍对数字、日期或否定词有分歧，请核对"
    if d and p and len(dn)>=9 and len(pn)>=9 and difflib.SequenceMatcher(None,dn,pn,autojunk=False).ratio()<.27:
        return p,d,"两遍内容差异较大，请核对"
    return p,None,None


class MlxRefiner:
    # The CPU streaming recognizer never loads the MLX runtime. If the helper is
    # unavailable, late, or exits, this process keeps the existing second pass.
    def __init__(self, command, timeout):
        self.command, self.timeout = command, timeout
        self.proc = None
        self.ready = False
        self.next_start = 0.
        self.started = 0.
        self.buffer = bytearray()
        self.start()

    def start(self):
        if self.proc is not None or time.monotonic() < self.next_start:
            return
        self.next_start = time.monotonic() + 30
        try:
            self.proc = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            os.set_blocking(self.proc.stdin.fileno(), False)
            os.set_blocking(self.proc.stdout.fileno(), False)
            self.started = time.monotonic()
        except OSError:
            self.reset()

    def reset(self):
        if self.proc is not None:
            try:
                if self.proc.poll() is None:
                    self.proc.kill()
                self.proc.wait(timeout=.2)
            except (TimeoutError, OSError, subprocess.TimeoutExpired):
                pass
            self.proc.stdin.close()
            self.proc.stdout.close()
        self.proc, self.ready = None, False
        self.buffer.clear()

    def read(self, deadline):
        fd = self.proc.stdout.fileno()
        while b"\n" not in self.buffer:
            if not select.select([fd], [], [], max(0., deadline-time.monotonic()))[0]:
                raise TimeoutError()
            block = os.read(fd, 8192)
            if not block: raise BrokenPipeError()
            self.buffer.extend(block)
            if len(self.buffer)>32768: raise ValueError("invalid MLX response")
        line, _, tail = self.buffer.partition(b"\n")
        self.buffer = bytearray(tail)
        return json.loads(line)

    def available(self):
        if self.proc is not None and self.proc.poll() is not None:
            self.reset()
        self.start()
        if self.proc is not None and not self.ready:
            try:
                self.ready = self.read(time.monotonic()).get("ready") is True
            except TimeoutError:
                if time.monotonic()-self.started > 120: self.reset()
            except (OSError, ValueError, AttributeError):
                self.reset()
        return self.ready

    def recognize(self, pcm):
        if not self.available():
            return ""
        try:
            fd = self.proc.stdin.fileno()
            pending = memoryview(struct.pack("!I", len(pcm))+pcm)
            deadline = time.monotonic()+self.timeout
            while pending:
                if not select.select([], [fd], [], max(0., deadline-time.monotonic()))[1]:
                    raise TimeoutError()
                pending = pending[os.write(fd, pending):]
            value = self.read(deadline).get("text")
            return value.strip() if isinstance(value,str) else ""
        except (OSError, ValueError, AttributeError):
            self.reset()
            return ""


def enough_audio_for_refinement(pcm):
    # Extremely quiet material and isolated impulses are not a basis for a
    # generative second pass. 20 ms RMS windows ignore one loud raw sample.
    pcm16 = np.frombuffer(pcm, dtype="<i2")
    frames = len(pcm16) // 320
    if frames < 4:
        return False
    windows = pcm16[:frames * 320].astype(np.float32).reshape(frames, 320)
    rms = np.sqrt(np.mean(windows * windows, axis=1)) / 32768.0
    energetic = rms >= 0.0015
    return bool(energetic.sum() >= 4 and np.any(energetic[:-2] & energetic[1:-1] & energetic[2:]))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--model-dir",required=True,type=Path)
    parser.add_argument("--port",type=int,default=8769)
    parser.add_argument("--mlx-python")
    parser.add_argument("--mlx-worker")
    parser.add_argument("--mlx-model")
    parser.add_argument("--mlx-timeout",type=float,default=2.8)
    args=parser.parse_args()
    mlx = None
    if any((args.mlx_python,args.mlx_worker,args.mlx_model)):
        if not all((args.mlx_python,args.mlx_worker,args.mlx_model)) or not .1 <= args.mlx_timeout <= 4.0:
            parser.error("MLX requires local interpreter, worker and model; timeout must be 0.1–4 seconds")
        mlx = MlxRefiner([args.mlx_python,args.mlx_worker,args.mlx_model],args.mlx_timeout)
    m=args.model_dir
    shared=dict(tokens=str(m/"tokens.txt"),encoder=str(m/"encoder.int8.onnx"),
                decoder=str(m/"decoder.onnx"),joiner=str(m/"joiner.int8.onnx"),
                sample_rate=16000,feature_dim=80,num_threads=2,provider="cpu")
    recognizer=sherpa_onnx.OnlineRecognizer.from_transducer(
        **shared,enable_endpoint_detection=True,rule1_min_trailing_silence=2.0,
        rule2_min_trailing_silence=0.9,rule3_min_utterance_length=18)
    proofreader=sherpa_onnx.OnlineRecognizer.from_transducer(
        **shared,enable_endpoint_detection=False,decoding_method="modified_beam_search",max_active_paths=4)
    sessions={}
    def decode(model,stream):
        while model.is_ready(stream):model.decode_stream(stream)
        return str(model.get_result(stream)).strip()
    # Initialize both inference paths before announcing readiness.
    for model in (recognizer,proofreader):
        warm=model.create_stream()
        warm.accept_waveform(16000,np.zeros(16000,dtype=np.float32));warm.input_finished()
        decode(model,warm)

    class Handler(http.server.BaseHTTPRequestHandler):
        server_version="LocalASR"
        def log_message(self,*args): pass
        def okay(self):
            return self.headers.get("Host") == f"127.0.0.1:{args.port}" and self.headers.get("Origin") is None
        def send_value(self,code,value):
            b=json.dumps(value,ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header("Content-Type","application/json")
            self.send_header("Content-Length",str(len(b)))
            self.send_header("Cache-Control","no-store")
            self.end_headers()
            try: self.wfile.write(b)
            except (BrokenPipeError,ConnectionResetError): pass
        def do_GET(self):
            if not self.okay(): return self.send_value(403,{"error":"loopback requests only"})
            if self.path=="/health": return self.send_value(200,{"ready":True,"model":m.name,"secondPass":True,"mlxConfigured":bool(mlx),"mlxReady":mlx.available() if mlx else False})
            self.send_value(404,{"error":"unknown route"})
        def do_POST(self):
            if not self.okay(): return self.send_value(403,{"error":"loopback requests only"})
            u=urlsplit(self.path)
            match=re.fullmatch(r"/stream/([a-f0-9-]{36})/([0-9]{1,8})",u.path)
            if not match: return self.send_value(404,{"error":"unknown route"})
            if self.headers.get_content_type()!="application/octet-stream" or self.headers.get("Transfer-Encoding"):
                return self.send_value(415,{"error":"expected PCM body"})
            try: n=int(self.headers.get("Content-Length", "-1"))
            except ValueError: n=-1
            if n<0 or n>96000 or n%2: return self.send_value(400,{"error":"invalid PCM length"})
            opts=parse_qs(u.query)
            final=opts.get("finish")==["1"]
            fast=opts.get("fast")==["1"]
            if n==0 and not final: return self.send_value(400,{"error":"empty PCM"})
            self.connection.settimeout(5)
            try: raw=self.rfile.read(n)
            except (TimeoutError,ConnectionError): return self.send_value(400,{"error":"incomplete PCM"})
            if len(raw)!=n: return self.send_value(400,{"error":"incomplete PCM"})
            sid,idx=match[1],int(match[2])
            now=time.monotonic()
            for key in [key for key,s in sessions.items() if now-s["at"]>180]:
                sessions.pop(key,None)
            s=sessions.get(sid)
            if s is None:
                if idx!=0: return self.send_value(409,{"error":"stream expired; replay from committed audio"})
                if len(sessions)>=96:
                    for key in [key for key,value in sessions.items() if value["done"]][:48]: sessions.pop(key,None)
                if len(sessions)>=96: return self.send_value(503,{"error":"too many local streams"})
                s={"stream":recognizer.create_stream(),"next":0,"at":now,"done":False,"pcm":bytearray()}
                sessions[sid]=s
            s["at"]=now
            if idx==s["next"]-1 and "answer" in s: return self.send_value(200,s["answer"])
            if idx!=s["next"] or s["done"]: return self.send_value(409,{"error":"stream cursor mismatch"})
            stream=s["stream"]
            try:
                if raw:
                    if len(s["pcm"])+len(raw)>21*32000:
                        sessions.pop(sid,None)
                        return self.send_value(409,{"error":"bounded segment exceeded"})
                    s["pcm"].extend(raw)
                    stream.accept_waveform(16000,np.frombuffer(raw,dtype="<i2").astype(np.float32)/32768.0)
                if final:
                    stream.accept_waveform(16000,np.zeros(4800,dtype=np.float32))
                    stream.input_finished()
                draft=decode(recognizer,stream)
                end=final or recognizer.is_endpoint(stream)
                result=draft
            except Exception:
                sessions.pop(sid,None)
                return self.send_value(500,{"error":"local decoder could not read this segment"})
            answer={"text":result,"final":bool(end)}
            if end:
                pcm=s.pop("pcm",bytearray())
                if fast:
                    answer.update(draft=draft,secondPass=False,refiner="streaming-catch-up")
                elif pcm and not enough_audio_for_refinement(pcm):
                    # Keep first-pass text if a quiet speaker was recognized.
                    answer.update(draft=draft,secondPass=False,refiner="streaming-low-energy")
                elif pcm:
                    try:
                        local_text=mlx.recognize(pcm) if mlx else ""
                        if local_text:
                            result,alternative,reason=choose_mlx(draft,local_text)
                        else:
                            phrase=proofreader.create_stream()
                            phrase.accept_waveform(16000,np.frombuffer(pcm,dtype="<i2").astype(np.float32)/32768.0)
                            phrase.accept_waveform(16000,np.zeros(4800,dtype=np.float32));phrase.input_finished()
                            candidate=decode(proofreader,phrase)
                            result,alternative,reason=choose_final(draft,candidate)
                        answer.update(text=result,draft=draft,alternative=alternative,review=reason,secondPass=True,
                                      refiner="qwen3-asr-0.6b" if local_text else "zipformer-beam")
                    except Exception:
                        text,_,reason=choose_final(draft,"",failed=True)
                        answer.update(text=text,draft=draft,review=reason,secondPass=False)
            s.update(next=idx+1,answer=answer,done=bool(end))
            if end: s.pop("stream",None)
            self.send_value(200,answer)
    http.server.HTTPServer(("127.0.0.1",args.port),Handler).serve_forever()

if __name__=="__main__":
    main()
