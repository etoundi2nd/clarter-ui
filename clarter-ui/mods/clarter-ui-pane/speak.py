# Speaks the Markdown on stdin with Aloud's Kokoro voice. Run with Aloud's own Python
# (its venv holds Kokoro); `speak.py stop` ends a running one. The pid file lets a second
# "Read aloud" stop the first instead of talking over it.
import os, signal, subprocess, sys, tempfile

PID = os.path.expanduser("~/.cache/clarter-ui/speak.pid")


def stop():
    try:
        pid = int(open(PID).read())
        os.kill(pid, signal.SIGTERM)
    except (OSError, ValueError):
        pass
    subprocess.run(["killall", "afplay"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        os.remove(PID)
    except OSError:
        pass


def speak(markdown):
    from aloud.config import load_config
    from aloud.daemon import KokoroSynthesizer
    from aloud.paths import default_paths
    from aloud.text import speech_chunks, to_speech

    os.makedirs(os.path.dirname(PID), exist_ok=True)
    with open(PID, "w") as f:
        f.write(str(os.getpid()))
    synth = KokoroSynthesizer(load_config(default_paths()))
    text = to_speech(markdown, max_chars=200_000)
    with tempfile.TemporaryDirectory() as tmp:
        for i, chunk in enumerate(speech_chunks(text, 600)):
            out = os.path.join(tmp, f"{i}.wav")
            if synth.synthesize(chunk, out):
                subprocess.run(["afplay", out])
    try:
        os.remove(PID)
    except OSError:
        pass


if __name__ == "__main__":
    if sys.argv[1:] == ["stop"]:
        stop()
    else:
        stop()
        speak(sys.stdin.read())
