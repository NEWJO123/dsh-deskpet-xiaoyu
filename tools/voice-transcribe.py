#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""voice-transcribe.py —— 桌宠本地中文语音转写（SenseVoice 中文模型 / faster-whisper 回退）

用法
    python voice-transcribe.py <音频文件路径> [--model auto|tiny|base|模型目录] [--lang zh|auto]
    python voice-transcribe.py --serve [--model ...]     # 常驻 worker：stdin/stdout 一行一条 JSON

stdout 契约（单次模式：永远恰好一行 JSON）
    成功: {"ok": true,  "text": "识别出的文本", "lang": "zh", "engine": "sensevoice", "dur": 1.23}
    失败: {"ok": false, "error": "原因"}
    dur = 本次进程内总耗时（秒，含模型加载），宿主可据此估算响应预算。

--serve 模式（供 /pet/voice 的热 worker 用）
    启动后先输出 {"ok": true, "ready": true, "engine": "...", "load": 0.8}
    之后每行 stdin:  {"id": "...", "audio": "<音频文件路径>"}
    每行 stdout:     {"id": "...", "ok": true, "text": "...", "lang": "zh", "engine": "...", "dur": 0.2}
    文件不存在/解码失败只回该 id 的错误行，不退出进程。

音频格式: 解码走 PyAV（faster-whisper 自带依赖，内置 FFmpeg 库），
wav / m4a / webm(opus) / mp3 / flac 都能直接读，机器上无需另装 ffmpeg。

模型:
  ① SenseVoice 中文模型目录：目录里有 model.int8.onnx（或 model.onnx）+ tokens.txt，
     用 sherpa-onnx 在 CPU 上跑，中文短句更准也更快；默认优先。
  ② faster-whisper 目录/名称：目录里有 model.bin，或直接传 tiny / base。
  ③ auto：先找 DSH_ASR_MODELS 下的 sensevoice*，再找 DSH_VOICE_MODELS 下的
     faster-whisper-base，最后 tiny。

语言: 默认强制中文（--lang zh），输出统一转成简体中文；传 --lang auto 才让模型自检。
"""

import argparse
import json
import os
import sys
import time

# 模型缓存目录：宿主(index.js)通过 DSH_VOICE_MODELS 注入（桌宠家目录下，D 盘）；
# 没注入时落到脚本同级的 whisper-models（绝不写死机器路径 —— 发布审计扫这条）
MODEL_DIR = os.environ.get("DSH_VOICE_MODELS",
                           os.path.join(os.path.dirname(os.path.abspath(__file__)), "whisper-models"))
ASR_MODEL_DIR = os.environ.get("DSH_ASR_MODELS",
                               os.path.join(os.path.dirname(os.path.abspath(MODEL_DIR)), "asr-models"))

# huggingface_hub 在 import 时读取 HF_HOME，必须赶在 faster_whisper 之前设好
os.environ.setdefault("HF_HOME", MODEL_DIR)


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def emit(payload: dict, code: int) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)
    sys.exit(code)


def fail(err: str, code: int = 1) -> None:
    emit({"ok": False, "error": err}, code)


class JsonArgParser(argparse.ArgumentParser):
    """参数错误也输出一行 JSON（退出码 2），不让 argparse 的 usage 文本干扰宿主解析。"""

    def error(self, message: str) -> None:
        fail(f"用法错误: {message}", 2)


# ── 简体中文：模型偶尔会吐繁体，统一转成简体；zhconv 没装就原样返回 ──────────
try:
    from zhconv import convert as _zh_convert
except Exception:  # pragma: no cover - 环境缺包时不影响识别
    _zh_convert = None


def to_simplified(text: str) -> str:
    if not text:
        return text
    if _zh_convert is None:
        return text
    try:
        return _zh_convert(text, "zh-cn")
    except Exception:
        return text


# ── 模型选择 ────────────────────────────────────────────────────────────────
def _sensevoice_dir(path: str) -> bool:
    if not path or not os.path.isdir(path):
        return False
    has_model = os.path.isfile(os.path.join(path, "model.int8.onnx")) or \
        os.path.isfile(os.path.join(path, "model.onnx"))
    return has_model and os.path.isfile(os.path.join(path, "tokens.txt"))


def find_sensevoice_model() -> str:
    """在 ASR_MODEL_DIR 下找 sensevoice 模型目录；找不到返回空串。"""
    root = ASR_MODEL_DIR
    if not os.path.isdir(root):
        return ""
    try:
        names = sorted(os.listdir(root))
    except Exception:
        return ""
    for name in names:
        if "sensevoice" not in name.lower():
            continue
        path = os.path.join(root, name)
        if _sensevoice_dir(path):
            return path
    return ""


def resolve_model(model_arg: str) -> tuple:
    """返回 (engine, 模型参数)。engine 为 sensevoice / whisper。"""
    arg = str(model_arg or "").strip()
    if arg and os.path.isdir(arg) and _sensevoice_dir(arg):
        return "sensevoice", os.path.abspath(arg)
    if arg.lower() in ("", "auto", "sensevoice"):
        found = find_sensevoice_model()
        if found:
            return "sensevoice", found
        # 没有 SenseVoice 时继续按 faster-whisper 的 auto 规则找
        base = os.path.join(MODEL_DIR, "faster-whisper-base")
        if os.path.isfile(os.path.join(base, "model.bin")):
            return "whisper", base
        return "whisper", "tiny"
    return "whisper", arg


def load_whisper(model_arg: str):
    from faster_whisper import WhisperModel

    os.makedirs(MODEL_DIR, exist_ok=True)
    try:
        return WhisperModel(
            model_arg,
            device="cpu",
            compute_type="int8",
            download_root=MODEL_DIR,
            local_files_only=True,
        )
    except Exception as offline_err:
        log(f"[voice-transcribe] 本地无模型缓存，联网下载中（{offline_err}）")
        return WhisperModel(model_arg, device="cpu", compute_type="int8", download_root=MODEL_DIR)


def load_sensevoice(model_dir: str, lang: str):
    import sherpa_onnx

    model_file = os.path.join(model_dir, "model.int8.onnx")
    if not os.path.isfile(model_file):
        model_file = os.path.join(model_dir, "model.onnx")
    language = "auto" if str(lang).lower() == "auto" else str(lang or "zh")
    log(f"[voice-transcribe] SenseVoice 模型：{model_dir}（language={language}）")
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=model_file,
        tokens=os.path.join(model_dir, "tokens.txt"),
        num_threads=4,
        use_itn=True,
        language=language,
        debug=False,
    )


def load_model(model_arg: str, lang: str):
    """返回 (engine, model_obj)。SenseVoice 不可用时自动退回 faster-whisper。"""
    engine, arg = resolve_model(model_arg)
    if engine == "sensevoice":
        try:
            return "sensevoice", load_sensevoice(arg, lang)
        except Exception as exc:
            log(f"[voice-transcribe] SenseVoice 加载失败，回退 faster-whisper：{type(exc).__name__}: {exc}")
            base = os.path.join(MODEL_DIR, "faster-whisper-base")
            fallback = base if os.path.isfile(os.path.join(base, "model.bin")) else "tiny"
            return "whisper", load_whisper(fallback)
    return "whisper", load_whisper(arg)


# ── 音频解码（SenseVoice 需要 16k / 单声道 / float32）────────────────────────
def decode_audio_16k(audio: str):
    import av
    import numpy as np

    container = av.open(audio)
    try:
        stream = container.streams.audio[0]
        resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
        chunks = []
        for frame in container.decode(stream):
            for out in resampler.resample(frame):
                chunks.append(out.to_ndarray().reshape(-1))
        for out in resampler.resample(None):
            chunks.append(out.to_ndarray().reshape(-1))
    finally:
        container.close()
    if not chunks:
        return np.zeros(0, dtype="float32")
    return np.concatenate(chunks).astype("float32") / 32768.0


# ── 转写 ────────────────────────────────────────────────────────────────────
def transcribe_one(engine: str, model, audio: str, lang: str, hotwords: str):
    """返回 (text, lang)。"""
    if engine == "sensevoice":
        import numpy as np  # noqa: F401  (确保 numpy 可用)
        samples = decode_audio_16k(audio)
        if samples.size == 0:
            raise ValueError("音频为空或无法解码")
        stream = model.create_stream()
        stream.accept_waveform(16000, samples)
        model.decode_stream(stream)
        text = to_simplified(str(stream.result.text or "").strip())
        return text, ("auto" if str(lang).lower() == "auto" else "zh")

    language = None if str(lang).lower() == "auto" else lang
    segments, info = model.transcribe(
        audio,
        language=language,
        beam_size=5,
        vad_filter=True,
        vad_parameters=dict(min_silence_duration_ms=500),
        condition_on_previous_text=False,
        initial_prompt="以下是普通话的句子，请用简体中文转写。",
        hotwords=(str(hotwords or "").strip() or None),
    )
    text = to_simplified("".join(seg.text for seg in segments).strip())
    return text, (getattr(info, "language", None) or lang)


def serve(args) -> None:
    t0 = time.perf_counter()
    try:
        engine, model = load_model(args.model, args.lang)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False), flush=True)
        return
    print(json.dumps({"ok": True, "ready": True, "engine": engine, "load": round(time.perf_counter() - t0, 2)}, ensure_ascii=False), flush=True)

    for raw in sys.stdin:
        line = str(raw or "").strip()
        if not line:
            continue
        req = {}
        t1 = time.perf_counter()
        try:
            req = json.loads(line)
            audio = str(req.get("audio") or "")
            if not audio or not os.path.isfile(audio):
                raise FileNotFoundError(f"音频文件不存在: {audio}")
            text, used_lang = transcribe_one(engine, model, audio, args.lang, args.hotwords)
            out = {
                "id": req.get("id"),
                "ok": True,
                "text": text,
                "lang": used_lang,
                "engine": engine,
                "dur": round(time.perf_counter() - t1, 2),
            }
        except Exception as exc:
            out = {"id": req.get("id"), "ok": False, "error": f"{type(exc).__name__}: {exc}", "engine": engine}
        print(json.dumps(out, ensure_ascii=False), flush=True)


def main() -> None:
    t0 = time.perf_counter()
    for stream in (sys.stdout, sys.stderr):
        try:  # Windows 控制台默认 GBK，强制 UTF-8，宿主按 utf-8 解析 stdout
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

    parser = JsonArgParser(description="桌宠本地中文语音转写（SenseVoice / faster-whisper, CPU）")
    parser.add_argument("audio", nargs="?", default="", help="音频文件路径（wav/m4a/webm/mp3 等）")
    parser.add_argument("--model", default="auto", help="auto | tiny | base | 模型目录，默认 auto（优先 SenseVoice）")
    parser.add_argument("--lang", default="zh", help="强制语言，默认 zh；传 auto 由模型自检")
    parser.add_argument("--hotwords", default="", help="热词（faster-whisper 回退时用于纠正同音误识别）")
    parser.add_argument("--serve", action="store_true", help="常驻 worker 模式：stdin/stdout 逐行 JSON")
    args = parser.parse_args()

    if args.serve:
        serve(args)
        return

    if not args.audio:
        parser.error("需要音频文件路径（或使用 --serve）")
    if not os.path.isfile(args.audio):
        fail(f"音频文件不存在: {args.audio}", 2)

    try:
        engine, model = load_model(args.model, args.lang)
        text, lang = transcribe_one(engine, model, args.audio, args.lang, args.hotwords)
    except Exception as exc:  # 任何失败都必须以 JSON 落到 stdout，宿主才好解析
        fail(f"{type(exc).__name__}: {exc}")

    emit(
        {
            "ok": True,
            "text": text,
            "lang": lang,
            "engine": engine,
            "dur": round(time.perf_counter() - t0, 2),
        },
        0,
    )


if __name__ == "__main__":
    main()
