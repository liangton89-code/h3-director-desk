# -*- coding: utf-8 -*-
"""本地 Spark-TTS 常驻进程：Node 侧用 stdin/stdout 每行一个 JSON 指令驱动它。

为什么不是一个子进程一次合成：Spark-TTS 每次冷启要加载约 3.7 GB 权重（实测 15 秒），
试音一次要出 1–4 段，逐次冷启会白等几分钟。所以模型只加载一次，空闲超过
SPARK_IDLE_SECONDS（默认 180 秒）就把权重从显存卸掉（进程不退，下次再装回来），
好把卡让给 tela 出片。

指令：
  {"cmd":"ping"}                                     → {"ok":true,"loaded":false}
  {"cmd":"synth","text":"…","gender":"male","age":"Youth-Adult",
   "pitch":"moderate","speed":"moderate","seed":42,"out":"D:\\…\\x.wav"}
  {"cmd":"unload"}                                   → {"ok":true}
"""
import json
import os
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# 运行时（venv / 模型 / aicg3d_sparktts 包）都在工作台自己的 .tts 目录下
SPARK_HOME = os.environ.get("SPARK_HOME") or os.path.join(ROOT, ".tts")

os.environ.setdefault("AICG3D_SPARK_TTS_MODEL", os.path.join(SPARK_HOME, "models", "Spark-TTS-0.5B"))
os.environ.setdefault("NUMBA_CACHE_DIR", os.path.join(ROOT, ".numba-cache"))
sys.path.insert(0, os.path.join(SPARK_HOME, "lib"))

IDLE_SECONDS = int(os.environ.get("SPARK_IDLE_SECONDS", "180"))

_LOCK = threading.RLock()
_STATE = {"tts": None, "used_at": 0.0}


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _load():
    from aicg3d_sparktts.builtin_node import SparkTTS, _device, _load_models, _ready_model

    device = _device()
    tokenizer, model, audio_tokenizer = _load_models(device)
    _STATE["tts"] = SparkTTS(tokenizer, model, audio_tokenizer, device, _ready_model())
    _STATE["used_at"] = time.time()
    return _STATE["tts"]


def _unload():
    tts, _STATE["tts"] = _STATE.get("tts"), None
    if tts is not None:
        tts.cleanup()


def _synth(msg):
    import numpy as np
    import soundfile as sf
    import torch

    text = str(msg.get("text") or "").strip()
    if not text:
        raise ValueError("台词不能为空")
    out = str(msg.get("out") or "").strip()
    if not out:
        raise ValueError("缺少输出路径")

    with _LOCK:
        tts = _STATE.get("tts") or _load()
        seed = msg.get("seed")
        if isinstance(seed, int) and seed >= 0:
            torch.manual_seed(seed)
            np.random.seed(seed & 0xFFFFFFFF)
        started = time.time()
        wav = tts.inference(
            text=text,
            gender=str(msg.get("gender") or "female"),
            age=str(msg.get("age") or "Youth-Adult"),
            pitch=str(msg.get("pitch") or "moderate"),
            speed=str(msg.get("speed") or "moderate"),
        )
        values = np.asarray(wav, dtype=np.float32).squeeze()
        if not values.size:
            raise RuntimeError("Spark-TTS 返回空音频")
        os.makedirs(os.path.dirname(out), exist_ok=True)
        sf.write(out, values, tts.sample_rate, subtype="PCM_16")
        _STATE["used_at"] = time.time()
        return {
            "ok": True,
            "out": out,
            "seconds": round(values.size / tts.sample_rate, 2),
            "sampleRate": int(tts.sample_rate),
            "cost": round(time.time() - started, 1),
        }


def _idle_loop():
    while True:
        time.sleep(20)
        with _LOCK:
            if _STATE.get("tts") is None:
                continue
            if time.time() - _STATE["used_at"] < IDLE_SECONDS:
                continue
            _unload()
        emit({"event": "idle-unload"})


def main():
    threading.Thread(target=_idle_loop, daemon=True).start()
    emit({"ok": True, "event": "ready"})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            emit({"ok": False, "error": "指令不是合法 JSON"})
            continue
        cmd = msg.get("cmd")
        try:
            if cmd == "ping":
                emit({"ok": True, "loaded": _STATE.get("tts") is not None})
            elif cmd == "unload":
                with _LOCK:
                    _unload()
                emit({"ok": True})
            elif cmd == "synth":
                emit(_synth(msg))
            else:
                emit({"ok": False, "error": f"不认识的指令：{cmd}"})
        except Exception as error:  # noqa: BLE001 - 单条失败不能带走常驻进程
            import traceback

            emit({"ok": False, "error": str(error), "trace": traceback.format_exc()[-1200:]})


if __name__ == "__main__":
    main()
