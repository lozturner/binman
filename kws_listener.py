"""
Mike the Bin Man — KWS Listener (Python sidecar)
sherpa-onnx + sounddevice. Outputs JSON lines to stdout.

Wake words:  BIN MAN, MIKE, MICHAEL, HEY MIKE, HEY MICHAEL
End session: BIN MAN DONE, BIN MAN FINISHED
"""
import sherpa_onnx
import sounddevice as sd
import numpy as np
import json
import sys
import os
import time
import ctypes

MODEL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "kwsmodel")
SAMPLE_RATE = 16000
GAIN = 5.0  # tanh soft clip gain

# Keywords that end the session rather than starting a new entry
DONE_KEYWORDS = {"BIN MAN DONE", "BIN MAN FINISHED"}

def set_high_priority():
    try:
        if sys.platform == "win32":
            kernel32 = ctypes.windll.kernel32
            handle = kernel32.GetCurrentProcess()
            kernel32.SetPriorityClass(handle, 0x00000080)
            emit({"event": "priority", "level": "HIGH_PRIORITY_CLASS"})
    except Exception as e:
        emit({"event": "priority-error", "message": str(e)})

def emit(obj):
    try:
        print(json.dumps(obj), flush=True)
    except Exception:
        pass

def main():
    set_high_priority()

    default_dev = sd.query_devices(kind="input")

    kws = sherpa_onnx.KeywordSpotter(
        tokens=os.path.join(MODEL_DIR, "tokens.txt"),
        encoder=os.path.join(MODEL_DIR, "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx"),
        decoder=os.path.join(MODEL_DIR, "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx"),
        joiner=os.path.join(MODEL_DIR, "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx"),
        keywords_file=os.path.join(MODEL_DIR, "binman_keywords.txt"),
        keywords_threshold=0.05,
        keywords_score=2.0,
        num_threads=2,
        provider="cpu",
    )
    stream = kws.create_stream()

    level_acc = [0.0, 0]

    def audio_callback(indata, frames, time_info, status):
        if status:
            emit({"event": "audio-status", "status": str(status)})

        raw = indata[:, 0]
        raw_max = float(np.max(np.abs(raw)))
        level_acc[0] = max(level_acc[0], raw_max)
        level_acc[1] += 1

        boosted = np.tanh(raw * GAIN).astype(np.float32)
        stream.accept_waveform(SAMPLE_RATE, boosted)
        while kws.is_ready(stream):
            kws.decode_stream(stream)

        result = kws.get_result(stream)
        if result and result.strip():
            kw = result.strip().upper()
            boosted_max = round(float(np.tanh(raw_max * GAIN)), 4)
            is_done = kw in DONE_KEYWORDS
            emit({
                "event": "wake",
                "keyword": kw,
                "is_done": is_done,
                "level": round(raw_max, 4),
                "boosted_max": boosted_max
            })

    emit({
        "event": "ready",
        "keywords": ["BIN MAN", "MIKE", "MICHAEL", "HEY MIKE", "HEY MICHAEL",
                     "BIN MAN DONE", "BIN MAN FINISHED"],
        "done_keywords": list(DONE_KEYWORDS),
        "mic": default_dev["name"],
        "gain": GAIN,
    })

    with sd.InputStream(
        samplerate=SAMPLE_RATE,
        channels=1,
        blocksize=800,
        dtype="float32",
        callback=audio_callback,
        latency="low",
    ):
        while True:
            time.sleep(0.15)
            if level_acc[1] > 0:
                amp = level_acc[0]
                boosted_val = round(float(np.tanh(amp * GAIN)), 4)
                emit({"event": "level", "amp": round(amp, 4), "boosted": boosted_val})
                level_acc[0] = 0.0
                level_acc[1] = 0

if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except Exception as e:
        emit({"event": "error", "message": str(e)})
        sys.exit(1)
