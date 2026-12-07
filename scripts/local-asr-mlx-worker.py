"""Private persistent MLX subprocess; read length-prefixed 16 kHz PCM.
Stdout is a JSON-lines response pipe, not a network listener.
"""
import json
import os
import struct
import sys
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
pipe = sys.stdout
sys.stdout = sys.stderr
import numpy as np
from mlx_audio.stt.utils import load_model

def emit(value):
    pipe.write(json.dumps(value, ensure_ascii=False) + "\n")
    pipe.flush()

if __name__ == "__main__":
    model = load_model(Path(sys.argv[1]).resolve(strict=True))
    def transcribe(raw):
        a = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
        if len(a) < 1600 or np.max(np.abs(a)) < .001:
            return ""
        return model.generate(audio=a, temperature=0., max_tokens=160).text.strip()
    # An actual short public/synthetic sample is tested before rollout; warm this graph without real audio.
    model.generate(audio=np.zeros(16000, dtype=np.float32), temperature=0., max_tokens=4)
    emit({"ready": True})
    stdin = sys.stdin.buffer
    while True:
        header = stdin.read(4)
        if not header: break
        if len(header) != 4: sys.exit(2)
        n = struct.unpack("!I", header)[0]
        if not 0 < n <= 21*32000 or n % 2: sys.exit(2)
        raw = stdin.read(n)
        if len(raw) != n: break
        try:
            emit({"text": transcribe(raw)})
        except Exception as exc:
            print(f"Local MLX inference failed: {type(exc).__name__}", file=sys.stderr, flush=True)
            emit({"error": True})
