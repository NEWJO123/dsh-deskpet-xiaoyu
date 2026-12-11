#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""tools/pet-tts-worker.py —— 常驻 edge-tts worker（stdin/stdout JSON 行协议）。

一次启动、常驻复用：`python -u tools/pet-tts-worker.py`
stdin/stdout 都是 UTF-8，一行一个 JSON；最多 2 路并发合成。

## ⭐ 2026-11-29 连接池（真机探针实测后加的，别改回去）

原来每个请求都走 `edge_tts.Communicate.save()`，而它**每次合成都会新建一条
WebSocket 连接**（见 edge_tts 源码 `Communicate.__stream()`）。实测：

    TCP 建连 speech.platform.bing.com  471~480 ms（跨境）
    WS 握手                            628 / 708 / 1636 ms
    新连接第 1 轮 首包                  378 ms
    同一条连接第 2 轮 首包              309 ms
    同一条连接第 3 轮 首包              283 ms
    空闲 30 秒后仍可用 / 45 秒后被服务端关掉

⇒ **1.9 秒里 1.2~1.6 秒全是建连，真正合成只要 280~660 ms。**
所以这里改成：常驻若干条连接、每 15 秒 ping 保活、每句只发一次 ssml。
任何一步出错都**回退老的 `Communicate.save()`**，绝不让语音变哑。

协议：
  启动：{"ready":true,"version":"<edge_tts.__version__>"}
        （import 失败：{"ready":false,"error":"..."}，进程退出码 3）
  请求：{"id", "text", "voice", "rate"?, "pitch"?, "mp3Path", "srtPath", "timeoutMs"?}
  成功：{"id","ok":true,"mp3Path","bytes","ms","via":"pool"|"fallback"}
  失败：{"id","ok":false,"error","ms"}（超时的 error 固定为 "timeout"）
  EOF：等所有在途请求完成后退出 0。

测试后门：PET_TTS_WORKER_FAKE=1 时**完全不 import edge_tts**，
写 6000 字节 0xFF 的假 mp3、延迟 30ms；请求带 "fail":true 时返回错误。仅供测试。

环境变量：
  PET_TTS_POOL=2          连接池大小（默认 2，对应线程池 2 路并发）
  PET_TTS_KEEPALIVE_S=15  空闲连接 ping 间隔（实测 45 秒会被服务端关掉）
  PET_TTS_POOL=0          关掉连接池，退回每条新建连接（排障用）
"""
import asyncio
import json
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

FAKE = os.environ.get("PET_TTS_WORKER_FAKE") == "1"
DEFAULT_TIMEOUT_MS = 60_000
OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3"

try:
    POOL_SIZE = int(os.environ.get("PET_TTS_POOL", "2"))
except (TypeError, ValueError):
    POOL_SIZE = 2
try:
    KEEPALIVE_S = float(os.environ.get("PET_TTS_KEEPALIVE_S", "15"))
except (TypeError, ValueError):
    KEEPALIVE_S = 15.0

# UTF-8 是协议的一部分（Windows 默认代码页可能是 GBK，必须显式重设）
try:
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

_stdout_lock = threading.Lock()


def _emit(obj):
    """把一条响应写成一行完整 JSON（多线程共享 stdout，必须加锁）。"""
    line = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    with _stdout_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def _ms(t0):
    return int((time.monotonic() - t0) * 1000)


def _error_text(exc):
    msg = str(exc).strip()
    if msg:
        return (type(exc).__name__ + ": " + msg)[:500]
    return type(exc).__name__


if FAKE:
    _EDGE_VERSION = "fake"
else:
    try:
        import edge_tts
        _EDGE_VERSION = str(getattr(edge_tts, "__version__", "unknown"))
    except Exception as _exc:
        _emit({"ready": False, "error": "import edge_tts failed: " + _error_text(_exc)})
        sys.exit(3)

    try:
        import aiohttp
        from xml.sax.saxutils import escape as _xml_escape
        from edge_tts.constants import WSS_URL, WSS_HEADERS, SEC_MS_GEC_VERSION
        from edge_tts.drm import DRM
        from edge_tts.communicate import (
            connect_id,
            date_to_string,
            ssml_headers_plus_data,
            get_headers_and_data,
        )
        from edge_tts.submaker import SubMaker
        _POOL_OK = POOL_SIZE > 0
    except Exception as _exc:  # 任何一步 import 不到 ⇒ 老实退回老路
        _POOL_OK = False
        _POOL_IMPORT_ERROR = _error_text(_exc)


def _fake_synthesize(req, mp3_path, srt_path):
    """测试后门：假合成（不碰网络、不 import edge_tts）。"""
    time.sleep(0.03)
    if req.get("fail"):
        raise RuntimeError("fake failure requested")
    with open(mp3_path, "wb") as f:
        f.write(b"\xff" * 6000)
    with open(srt_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("1\n00:00:00,000 --> 00:00:01,000\nfake\n")


async def _edge_synthesize(text, voice, rate, pitch, mp3_path, srt_path, timeout_s):
    """老路：每条新建一条连接（连接池不可用时的回退，行为跟以前完全一样）。"""
    communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
    await asyncio.wait_for(communicate.save(mp3_path, srt_path), timeout=timeout_s)


# ─────────────────────────── 连接池（2026-11-29）───────────────────────────

def _cfg_msg():
    return (
        "X-Timestamp:" + date_to_string() + "\r\n"
        "Content-Type:application/json; charset=utf-8\r\n"
        "Path:speech.config\r\n\r\n"
        '{"context":{"synthesis":{"audio":{"metadataoptions":{'
        '"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"true"},'
        '"outputFormat":"' + OUTPUT_FORMAT + '"'
        "}}}}\r\n"
    )


def _ssml_msg(text, voice, rate, pitch):
    ssml = (
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>"
        "<voice name='" + voice + "'>"
        "<prosody pitch='" + pitch + "' rate='" + rate + "' volume='+0%'>"
        + _xml_escape(text)
        + "</prosody></voice></speak>"
    )
    return ssml_headers_plus_data(connect_id(), date_to_string(), ssml)


class _Conn:
    """一条常驻 WebSocket 连接。同一时刻只跑一轮（服务端本来也是串行的）。"""

    __slots__ = ("session", "ws", "busy")

    def __init__(self, session):
        self.session = session
        self.ws = None
        self.busy = False

    async def close(self):
        ws, self.ws = self.ws, None
        if ws is not None:
            try:
                await ws.close()
            except Exception:
                pass

    async def _open(self):
        url = (
            WSS_URL + "&ConnectionId=" + connect_id()
            + "&Sec-MS-GEC=" + DRM.generate_sec_ms_gec()
            + "&Sec-MS-GEC-Version=" + SEC_MS_GEC_VERSION
        )
        ws = await self.session.ws_connect(
            url, compress=15, headers=DRM.headers_with_muid(WSS_HEADERS)
        )
        # 建连时发一次 speech.config；后面每一轮只发 ssml（实测可行）
        await ws.send_str(_cfg_msg())
        self.ws = ws

    async def _ensure(self):
        if self.ws is None or self.ws.closed:
            await self.close()
            await self._open()

    async def _turn(self, text, voice, rate, pitch):
        await self._ensure()
        ws = self.ws
        await ws.send_str(_ssml_msg(text, voice, rate, pitch))
        audio = bytearray()
        metas = []
        while True:
            msg = await ws.receive()
            t = msg.type
            if t == aiohttp.WSMsgType.TEXT:
                raw = msg.data.encode("utf-8")
                cut = raw.find(b"\r\n\r\n")
                if cut < 0:
                    continue
                headers, data = get_headers_and_data(raw, cut)
                path = headers.get(b"Path", b"")
                if path == b"turn.end":
                    break
                if path == b"audio.metadata":
                    metas.extend(_parse_metadata(data))
            elif t == aiohttp.WSMsgType.BINARY:
                # 二进制帧 = [2 字节头长度][头][音频数据]。⚠️ 头必须一起跳过，
                # 只跳 2 字节会把头当音频写进 mp3（宿主那边报「文件头不对」）。
                if len(msg.data) >= 2:
                    hlen = int.from_bytes(msg.data[:2], "big")
                    start = 2 + hlen
                    if start < len(msg.data):
                        audio += msg.data[start:]
            elif t in (aiohttp.WSMsgType.PING, aiohttp.WSMsgType.PONG):
                continue
            elif t == aiohttp.WSMsgType.CLOSE:
                raise ConnectionError("service closed the connection")
            elif t in (aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.CLOSING):
                raise ConnectionError("connection closed")
            elif t == aiohttp.WSMsgType.ERROR:
                raise ConnectionError("websocket error")
        if not audio:
            raise RuntimeError("service returned no audio")
        return bytes(audio), metas

    async def synth(self, text, voice, rate, pitch):
        try:
            return await self._turn(text, voice, rate, pitch)
        except Exception:
            # 半路失败 ⇒ 这条连接状态不可信，直接丢掉，下次重连
            await self.close()
            raise


def _parse_metadata(data):
    """把 audio.metadata 的 JSON 转成 SubMaker.feed() 要的形状。"""
    out = []
    try:
        obj = json.loads(data)
    except Exception:
        return out
    for item in obj.get("Metadata") or []:
        if not isinstance(item, dict):
            continue
        if item.get("Type") not in ("WordBoundary", "SentenceBoundary"):
            continue
        d = item.get("Data") or {}
        txt = d.get("text") or {}
        out.append({
            "type": item.get("Type"),
            "offset": int(d.get("Offset") or 0),
            "duration": int(d.get("Duration") or 0),
            "text": str(txt.get("Text") or ""),
        })
    return out


class _Pool:
    """独立线程跑一个事件循环，池子里若干条常驻连接。"""

    def __init__(self, size):
        self.size = max(1, int(size))
        self.loop = asyncio.new_event_loop()
        self.thread = threading.Thread(target=self._run, name="tts-pool", daemon=True)
        self._booted = threading.Event()
        self._boot_error = None
        self._session = None
        self._free = None
        self._all = []
        self.ready_ms = 0

    # ——— 线程侧 ———
    def _run(self):
        asyncio.set_event_loop(self.loop)
        try:
            self.loop.run_until_complete(self._boot())
        except Exception as exc:
            self._boot_error = exc
            self._booted.set()
            return
        self._booted.set()
        self.loop.run_forever()

    async def _boot(self):
        t0 = time.monotonic()
        self._session = aiohttp.ClientSession()
        self._all = [_Conn(self._session) for _ in range(self.size)]
        self._free = asyncio.Queue()
        for c in self._all:
            self._free.put_nowait(c)
        # 启动就先把连接建好：第一句就不用等握手了
        for c in self._all:
            try:
                await c._ensure()
            except Exception:
                pass  # 建不上也不报错，真用的时候会再试
        self.ready_ms = int((time.monotonic() - t0) * 1000)
        self.loop.create_task(self._keepalive())

    async def _keepalive(self):
        """空闲连接每 KEEPALIVE_S 秒 ping 一次（实测 45 秒不吭声会被服务端关掉）。"""
        while True:
            try:
                await asyncio.sleep(KEEPALIVE_S)
            except asyncio.CancelledError:
                return
            for c in self._all:
                ws = c.ws
                if c.busy or ws is None or ws.closed:
                    continue
                try:
                    await ws.ping()
                except Exception:
                    await c.close()

    async def _synth(self, text, voice, rate, pitch, timeout_s):
        conn = await asyncio.wait_for(self._free.get(), timeout=timeout_s)
        conn.busy = True
        try:
            deadline = time.monotonic() + timeout_s
            try:
                return await asyncio.wait_for(conn.synth(text, voice, rate, pitch), timeout=timeout_s)
            except Exception:
                # 重连再试一次（新连接会重新拿 Sec-MS-GEC）
                left = deadline - time.monotonic()
                if left <= 0.5:
                    raise
                return await asyncio.wait_for(conn.synth(text, voice, rate, pitch), timeout=left)
        finally:
            conn.busy = False
            self._free.put_nowait(conn)

    # ——— 调用侧 ———
    def start(self):
        if self.thread.is_alive():
            return
        self.thread.start()

    def wait_ready(self, timeout_s=25):
        self._booted.wait(timeout_s)
        if self._boot_error is not None:
            raise self._boot_error

    def synth(self, text, voice, rate, pitch, timeout_s):
        self.wait_ready()
        fut = asyncio.run_coroutine_threadsafe(
            self._synth(text, voice, rate, pitch, timeout_s), self.loop
        )
        return fut.result(timeout=timeout_s + 5)


_POOL = None
_POOL_LOCK = threading.Lock()


def _pool():
    global _POOL
    if not _POOL_OK:
        return None
    with _POOL_LOCK:
        if _POOL is None:
            _POOL = _Pool(POOL_SIZE)
            _POOL.start()
        return _POOL


def _write_outputs(mp3_path, srt_path, audio, metas):
    with open(mp3_path, "wb") as f:
        f.write(audio)
    srt = ""
    if metas:
        try:
            sm = SubMaker()
            for m in metas:
                try:
                    sm.feed(m)
                except Exception:
                    pass
            srt = sm.get_srt() if sm.cues else ""
        except Exception:
            srt = ""
    with open(srt_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(srt)


def _handle_request(req):
    t0 = time.monotonic()
    rid = req.get("id")
    try:
        text = req.get("text")
        voice = req.get("voice")
        mp3_path = req.get("mp3Path")
        srt_path = req.get("srtPath")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("missing text")
        if not isinstance(voice, str) or not voice.strip():
            raise ValueError("missing voice")
        if not isinstance(mp3_path, str) or not mp3_path.strip():
            raise ValueError("missing mp3Path")
        if not isinstance(srt_path, str) or not srt_path.strip():
            raise ValueError("missing srtPath")

        try:
            timeout_ms = float(req.get("timeoutMs") or DEFAULT_TIMEOUT_MS)
        except (TypeError, ValueError):
            timeout_ms = float(DEFAULT_TIMEOUT_MS)
        if timeout_ms <= 0:
            timeout_ms = float(DEFAULT_TIMEOUT_MS)
        timeout_s = timeout_ms / 1000.0

        via = "fake" if FAKE else "fallback"
        if FAKE:
            _fake_synthesize(req, mp3_path, srt_path)
        else:
            rate = req.get("rate") or "+0%"
            pitch = req.get("pitch") or "+0Hz"
            pool = _pool()
            used_pool = False
            if pool is not None:
                try:
                    audio, metas = pool.synth(text, voice, rate, pitch, timeout_s)
                    _write_outputs(mp3_path, srt_path, audio, metas)
                    used_pool = True
                    via = "pool"
                except TimeoutError:
                    raise
                except Exception:
                    used_pool = False
            if not used_pool:
                # 回退老路：跟以前完全一样，绝不让语音变哑
                asyncio.run(_edge_synthesize(text, voice, rate, pitch, mp3_path, srt_path, timeout_s))
                via = "fallback"

        size = os.path.getsize(mp3_path)
        _emit({"id": rid, "ok": True, "mp3Path": mp3_path, "bytes": size,
               "ms": _ms(t0), "via": via})
    except TimeoutError:
        _emit({"id": rid, "ok": False, "error": "timeout", "ms": _ms(t0)})
    except Exception as exc:
        _emit({"id": rid, "ok": False, "error": _error_text(exc), "ms": _ms(t0)})


def main():
    ready = {"ready": True, "version": _EDGE_VERSION}
    if not FAKE:
        ready["pool"] = POOL_SIZE if _POOL_OK else 0
    _emit(ready)
    # 后台先把连接建好（不阻塞 ready，也不阻塞第一条请求）
    if not FAKE and _POOL_OK:
        try:
            _pool()
        except Exception:
            pass
    executor = ThreadPoolExecutor(max_workers=max(2, POOL_SIZE))
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except Exception as exc:
                _emit({"id": None, "ok": False, "error": "bad json: " + _error_text(exc), "ms": 0})
                continue
            if not isinstance(req, dict):
                _emit({"id": None, "ok": False, "error": "bad request: not a JSON object", "ms": 0})
                continue
            executor.submit(_handle_request, req)
    except KeyboardInterrupt:
        pass
    finally:
        # EOF 后要等在途请求全部完成，再退出 0
        executor.shutdown(wait=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
