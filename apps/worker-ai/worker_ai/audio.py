"""Звук файла: 16 кГц, моно, на диске. Десять часов в память не берём."""

import os
import subprocess
from pathlib import Path

import numpy as np

RATE = 16_000
# Как в worker-media: дыры в метках времени заполняются тишиной, поэтому секунда расшифровки равна секунде прокси.
SYNC = "aresample=async=1000:first_pts=0"


class NoAudio(Exception):
    pass


class Audio:
    def __init__(self, path: Path):
        self.path = path
        self.samples = np.memmap(path, dtype=np.int16, mode="r") if path.stat().st_size else np.zeros(0, np.int16)

    @property
    def seconds(self) -> float:
        return len(self.samples) / RATE

    def read(self, start: float, end: float) -> np.ndarray:
        a, b = max(0, round(start * RATE)), max(0, round(end * RATE))
        return self.samples[a:b].astype(np.float32) / 32768


def ffmpeg(*args: str, timeout: float = 3600) -> None:
    # Ключи и пароли программе, которая разбирает чужой файл, не видны.
    r = subprocess.run(["ffmpeg", "-hide_banner", "-v", "error", "-nostdin", "-y", *args], capture_output=True, timeout=timeout, env={"PATH": os.environ.get("PATH", ""), "LANG": "C.UTF-8"})
    if r.returncode:
        raise RuntimeError(f"ffmpeg: {r.stderr.decode(errors='replace')[-1500:]}")


def decode(source: Path, target: Path) -> Audio:
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "csv=p=0", str(source)], capture_output=True, timeout=120, env={"PATH": os.environ.get("PATH", "")})
    if not probe.stdout.strip():
        raise NoAudio()
    ffmpeg("-i", str(source), "-map", "0:a:0", "-af", SYNC, "-ac", "1", "-ar", str(RATE), "-f", "s16le", str(target))
    return Audio(target)


def pack(audio: Audio, target: Path) -> Path:
    """Для внешнего поставщика: тот же звук без потерь, вдвое меньше."""
    ffmpeg("-f", "s16le", "-ar", str(RATE), "-ac", "1", "-i", str(audio.path), "-c:a", "flac", str(target))
    return target
