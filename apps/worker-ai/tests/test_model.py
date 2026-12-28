"""Настоящая модель. Без весов тест пропускается: MODELS=/папка/с/весами python3 -m pytest."""

import os
import subprocess
from pathlib import Path

import pytest

from worker_ai.audio import NoAudio, decode

SPEECH = Path(__file__).parent / "speech.flac"
MODELS = os.environ.get("MODELS")


def test_decode_shifts_nothing(tmp_path):
    f = tmp_path / "late.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=s=64x64:d=3", "-itsoffset", "1", "-f", "lavfi", "-i", "sine=f=400:d=2", "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-c:a", "aac", str(f)], check=True)
    a = decode(f, tmp_path / "a.raw")
    assert abs(a.seconds - 3) < 0.1
    assert abs(a.read(0, 0.9)).max() < 0.02 < abs(a.read(1.1, 2)).max(), "звук начинается на второй секунде, как в файле"


def test_no_audio(tmp_path):
    f = tmp_path / "mute.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=s=64x64:d=1", "-c:v", "libx264", str(f)], check=True)
    with pytest.raises(NoAudio):
        decode(f, tmp_path / "a.raw")


@pytest.mark.skipif(not MODELS, reason="нет весов")
def test_two_languages_and_voices(tmp_path):
    from worker_ai.providers import Request
    from worker_ai.providers.gigaam import GigaAM

    model = GigaAM(Path(MODELS), 2)
    steps = []
    t = model.transcribe(Request(decode(SPEECH, tmp_path / "a.raw"), "auto", True, steps.append))
    print([(round(w.start, 2), round(w.end, 2), w.text, w.speaker, w.extra) for w in t.words])
    assert steps == sorted(steps) and steps[-1] < 1
    text = " ".join(w.text for w in t.words).lower()
    for piece in ("находка также позволяет", "далее к северу", "семейные пляжи", "бала багып"):
        assert piece in text, piece
    assert len({w.speaker for w in t.words}) >= 2
    assert all(a.start <= b.start for a, b in zip(t.words, t.words[1:]))
    assert t.words[0].start == pytest.approx(1.5, abs=0.4), "слово стоит там, где звучит"
