"""本机配音引擎：Fun-CosyVoice3-0.5B（零样本克隆 / 指令控制 / 语种）

由 server/voice.mjs 以 sidecar 方式拉起，走「一行一个 JSON」的 stdin/stdout 协议：

  请求  {"op":"synth","text":"...","out":"D:/x.wav","ref_audio":"...","ref_text":"...","instruct":"...","seed":1}
  响应  {"op":"audio","out":"D:/x.wav","sample_rate":24000,"sec":3.2}
        {"op":"error","stage":"synth","message":"..."}
        {"op":"ready","device":"cuda","sample_rate":24000}

只用 VoiceStudio 已经装好的 CosyVoice 代码与权重，不改它任何文件：
  代码  D:\\VoiceStudio\\engines\\cosyvoice
  权重  ...\\pretrained_models\\Fun-CosyVoice3-0.5B
  解释器 D:\\VoiceStudio\\.venvs\\cosy\\Scripts\\python.exe

v3 模型自身没有内置音色，不给参考音频时会退化成上游示例音色（asset/zero_shot_prompt.wav）。
"""
from __future__ import annotations

import contextlib
import json
import os
import sys
import traceback
import wave

CHECKOUT = os.environ.get("COSY_CHECKOUT", r"D:\VoiceStudio\engines\cosyvoice")
MODEL_DIR = os.environ.get(
    "COSY_MODEL", os.path.join(CHECKOUT, "pretrained_models", "Fun-CosyVoice3-0.5B")
)
SAMPLE_RATE = 24_000
ENDOFPROMPT = "<|endofprompt|>"
SYSTEM_PROMPT = "You are a helpful assistant."
DEFAULT_PROMPT_CLIP = os.path.join(CHECKOUT, "asset", "zero_shot_prompt.wav")

# stdout 留给协议帧，库里的 print 全部丢到 stderr
_out = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
os.dup2(2, 1)
sys.stdout = sys.stderr

MODEL = None


def send(obj: dict) -> None:
    _out.write(json.dumps(obj, ensure_ascii=False) + "\n")
    _out.flush()


@contextlib.contextmanager
def qwen_full_precision_load():
    """按 fp32 载入 Qwen 权重，避免 bf16 构造把训练权重不可逆地舍入。"""
    import torch
    import transformers

    Qwen2ForCausalLM = getattr(transformers, "Qwen2ForCausalLM", None)
    if Qwen2ForCausalLM is None:
        yield
        return
    owned = Qwen2ForCausalLM.__dict__.get("from_pretrained")
    original = Qwen2ForCausalLM.from_pretrained

    def load(cls, *args, **kwargs):
        if "dtype" not in kwargs and "torch_dtype" not in kwargs:
            kwargs["torch_dtype"] = torch.float32
        return original(*args, **kwargs)

    Qwen2ForCausalLM.from_pretrained = classmethod(load)
    try:
        yield
    finally:
        if owned is None:
            del Qwen2ForCausalLM.from_pretrained
        else:
            Qwen2ForCausalLM.from_pretrained = owned


def qwen_attention_mask(xs, masks, cache):
    """新版 transformers 会把单 token mask 当字面量，从而遮掉缓存的文本/音色提示。"""
    if cache is None or masks.shape[-1] != xs.shape[1]:
        return masks
    length = (
        cache.get_seq_length() if hasattr(cache, "get_seq_length") else cache[0][0].shape[-2]
    )
    if not length:
        return masks
    import torch

    prefix = masks.new_ones((*masks.shape[:-1], length))
    return torch.cat((prefix, masks), dim=-1)


def repair_qwen_cache(model) -> None:
    from cosyvoice.llm import llm as llm_module

    Qwen2Encoder = getattr(llm_module, "Qwen2Encoder", None)
    if Qwen2Encoder is None:
        return
    components = getattr(model, "model", model)
    encoder = getattr(getattr(components, "llm", None), "llm", None)
    if not isinstance(encoder, Qwen2Encoder):
        return
    original = encoder.forward_one_step

    def forward_one_step(xs, masks, cache=None):
        return original(xs, qwen_attention_mask(xs, masks, cache), cache)

    encoder.forward_one_step = forward_one_step


def load_model():
    global MODEL
    if MODEL is not None:
        return MODEL
    if not os.path.isdir(MODEL_DIR):
        raise RuntimeError(f"找不到 CosyVoice 权重目录：{MODEL_DIR}")
    for path in (os.path.join(CHECKOUT, "third_party", "Matcha-TTS"), CHECKOUT):
        if path not in sys.path:
            sys.path.insert(0, path)
    send({"op": "progress", "stage": "loading_model", "percent": 0})
    from cosyvoice.cli.cosyvoice import AutoModel
    import torch

    with qwen_full_precision_load():
        MODEL = AutoModel(model_dir=MODEL_DIR)
    repair_qwen_cache(MODEL)
    send({"op": "progress", "stage": "loading_model", "percent": 100})
    device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cpu":
        components = getattr(MODEL, "model", MODEL)
        for name in ("llm", "flow", "hift"):
            component = getattr(components, name, None)
            if component is not None and hasattr(component, "float"):
                component.float()
    return MODEL


def is_v3(model) -> bool:
    return type(model).__name__ == "CosyVoice3"


def v3_prompt(text: str) -> str:
    return text if ENDOFPROMPT in text else f"{SYSTEM_PROMPT}{ENDOFPROMPT}{text}"


def instr_text(text: str, v3: bool) -> str:
    if not text.endswith(ENDOFPROMPT):
        text = f"{text}{ENDOFPROMPT}"
    if v3 and not text.startswith(SYSTEM_PROMPT):
        text = f"{SYSTEM_PROMPT} {text}"
    return text


def run_model(model, req: dict):
    text = req["text"]
    ref_audio = req.get("ref_audio") or None
    ref_text = req.get("ref_text") or None
    instruct = req.get("instruct") or None
    v3 = is_v3(model)
    if not ref_audio and v3:
        ref_audio, ref_text = DEFAULT_PROMPT_CLIP, None
    speed = float(req.get("speed") or 1.0)
    if instruct and ref_audio:
        return model.inference_instruct2(text, instr_text(instruct, v3), ref_audio, stream=False, speed=speed)
    if ref_audio and ref_text:
        return model.inference_zero_shot(
            text, v3_prompt(ref_text) if v3 else ref_text, ref_audio, stream=False, speed=speed
        )
    if ref_audio:
        return model.inference_cross_lingual(
            v3_prompt(text) if v3 else text, ref_audio, stream=False, speed=speed
        )
    speakers = model.list_available_spks()
    if not speakers:
        raise ValueError("这个模型没有内置音色，请给一段参考音频（ref_audio）。")
    return model.inference_sft(text, speakers[0], stream=False, speed=speed)


def write_wav(path: str, chunks, sample_rate: int) -> float:
    import numpy as np
    import torch

    pieces = [c["tts_speech"] for c in chunks if c.get("tts_speech") is not None]
    if not pieces:
        raise RuntimeError("CosyVoice 没有产出音频")
    wav = torch.cat([torch.as_tensor(p, dtype=torch.float32).reshape(-1) for p in pieces])
    if sample_rate != SAMPLE_RATE:
        import torchaudio

        wav = torchaudio.functional.resample(wav, sample_rate, SAMPLE_RATE)
    arr = np.clip(wav.detach().cpu().numpy(), -1.0, 1.0)
    pcm = (arr * 32767.0).astype("<i2").tobytes()
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    with wave.open(path, "wb") as fp:
        fp.setnchannels(1)
        fp.setsampwidth(2)
        fp.setframerate(SAMPLE_RATE)
        fp.writeframes(pcm)
    return round(len(arr) / SAMPLE_RATE, 2)


def handle_synth(req: dict) -> None:
    import torch

    text = (req.get("text") or "").strip()
    if not text:
        raise ValueError("synth: text 为空")
    out = req.get("out")
    if not out:
        raise ValueError("synth: 缺少 out 路径")
    model = load_model()
    if req.get("seed") is not None:
        torch.manual_seed(int(req["seed"]))
    chunks = list(run_model(model, req))
    rate = int(getattr(model, "sample_rate", SAMPLE_RATE) or SAMPLE_RATE)
    sec = write_wav(out, chunks, rate)
    send({"op": "audio", "out": out, "sample_rate": SAMPLE_RATE, "sec": sec})


def main() -> int:
    send({"op": "ready", "engine": "cosyvoice3", "model": os.path.basename(MODEL_DIR)})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as exc:  # noqa: BLE001
            send({"op": "error", "stage": "parse", "message": f"{type(exc).__name__}: {exc}"})
            continue
        op = req.get("op")
        try:
            if op == "synth":
                handle_synth(req)
            elif op == "preload":
                load_model()
                send({"op": "loaded"})
            elif op == "ping":
                send({"op": "pong"})
            elif op == "quit":
                return 0
            else:
                send({"op": "error", "stage": "dispatch", "message": f"未知 op：{op!r}"})
        except Exception as exc:  # noqa: BLE001
            send(
                {
                    "op": "error",
                    "stage": op or "unknown",
                    "message": f"{type(exc).__name__}: {exc}",
                    "traceback": traceback.format_exc()[-1500:],
                }
            )
    return 0


if __name__ == "__main__":
    sys.exit(main())
