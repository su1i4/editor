import subprocess
from pathlib import Path

import numpy as np
import pytest

from worker_ai.shots import Faces, NoPicture, lead, loudness, sound, split, study

MODEL = Path(__file__).parents[2] / "web/models/faces.onnx"


def ff(*a):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, a)], check=True)


@pytest.fixture(scope="module")
def film(tmp_path_factory):
    """Десять разных картинок с движением камеры и шумом. Склейки на известных секундах, внутри вспышка и растворение."""
    d = tmp_path_factory.mktemp("film")
    looks = ["testsrc2=s=640x360:r=25", "mandelbrot=s=640x360:r=25:start_scale=0.4:end_scale=0.1", "gradients=s=640x360:r=25:c0=navy:c1=orange:speed=0.02:seed=5", "smptehdbars=s=640x360:r=25", "gradients=s=640x360:r=25:c0=green:c1=white:speed=0.03:seed=6",
             "testsrc=s=640x360:r=25", "gradients=s=640x360:r=25:c0=black:c1=red:speed=0.01:seed=7", "rgbtestsrc=s=640x360:r=25", "mandelbrot=s=640x360:r=25:start_x=-0.3:start_y=0.65:start_scale=0.01", "gradients=s=640x360:r=25:c0=purple:c1=yellow:speed=0.02:seed=8"]
    long = [2, 3.2, 1.6, 2.4, 0.8, 3, 2, 1.2, 4, 2]
    # Камера едет, матрица шумит.
    parts = ";".join(f"[{i}:v]trim=duration={n},setpts=PTS-STARTPTS,crop=560:320:'40+38*sin(t*2)':'20+18*cos(t*3)',noise=alls=8:allf=t,format=yuv420p,settb=1/25[v{i}]" for i, n in enumerate(long))
    f = d / "film.mp4"
    ff(*[x for s in looks for x in ("-f", "lavfi", "-i", s)], "-filter_complex", f"{parts};{''.join(f'[v{i}]' for i in range(10))}concat=n=10,eq=brightness='if(between(t,3,3.04),0.6,0)':eval=frame[o]", "-map", "[o]", "-c:v", "libx264", "-g", 12, f)
    return f, np.cumsum(long)[:-1]


def test_cuts(film, tmp_path):
    f, real = film
    (tmp_path / "o").mkdir()
    shots = study(f, None, tmp_path / "o", lambda _: None)
    found = [s.start for s in shots if s.cut][1:]
    assert len(found) == len(real), (found, real)
    assert np.abs(np.array(found) - real).max() <= 0.041, "с точностью до кадра"
    assert all(s.meta["frames"] and (tmp_path / "o" / s.meta["frames"][0].replace("/", "-")).stat().st_size > 500 for s in shots)
    assert all(0 <= s.quality <= 1 for s in shots)


@pytest.mark.parametrize("seed", [1, 3, 4, 6])
def test_dissolve_and_steady_picture(tmp_path, seed):
    f = tmp_path / "x.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=s=320x180:r=25:d=6", "-f", "lavfi", "-i", "gradients=s=320x180:r=25:c0=navy:c1=orange:speed=0.01:d=6:seed=" + str(seed), "-filter_complex", "xfade=transition=fade:duration=1:offset=4.5", "-c:v", "libx264", f)
    cuts = [s.start for s in study(f, None, tmp_path, lambda _: None) if s.cut][1:]
    assert len(cuts) == 1 and abs(cuts[0] - 5) < 0.3, cuts
    ff("-f", "lavfi", "-i", "color=gray:s=320x180:r=25:d=3", "-vf", "noise=alls=12:allf=t", "-c:v", "libx264", f)
    assert len(study(f, None, tmp_path, lambda _: None)) == 1


def test_long_plan_is_split():
    shots = split([4.0], 34.0)
    assert [(round(s.start, 2), round(s.end, 2), s.cut) for s in shots] == [(0, 4, True), (4, 14, True), (14, 24, False), (24, 34, False)]


def test_no_picture(tmp_path):
    f = tmp_path / "a.m4a"
    ff("-f", "lavfi", "-i", "sine=d=1", f)
    with pytest.raises(NoPicture):
        study(f, None, tmp_path, lambda _: None)


def test_lead_keeps_to_one_person():
    a = [(t / 3, [(0.1 + t * 0.01, 0.2, 0.1, 0.2, 0.9), (0.7, 0.2, 0.1 + (t == 3) * 0.02, 0.2, 0.9)]) for t in range(6)]
    xs = [f[1] for f in lead(a)]
    assert max(xs) < 0.2 or min(xs) > 0.6, "не прыгает между людьми"


@pytest.mark.skipif(not MODEL.is_file(), reason="нет модели лиц")
def test_faces_model_runs():
    assert Faces(MODEL).find(np.zeros((360, 640, 3), np.uint8)) == []


def test_sound(tmp_path):
    from worker_ai.audio import decode

    f = tmp_path / "s.wav"
    ff("-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=2", "-f", "lavfi", "-i", "aevalsrc='0.2*sin(2*PI*220*t)+0.2*sin(2*PI*277*t)+0.15*sin(2*PI*330*t)':s=16000:d=4", "-f", "lavfi", "-i", "anoisesrc=r=16000:a=0.1:d=4", "-filter_complex", "concat=n=3:v=0:a=1", f)
    spans, db = sound(decode(f, tmp_path / "r"), None)
    assert [s[2] for s in spans] == ["silence", "music", "noise"], spans
    assert len(db) == 20
    lufs, peak = loudness(f)
    assert -30 < lufs < -8 and peak < 0
