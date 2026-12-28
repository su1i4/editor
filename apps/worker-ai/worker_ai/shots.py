"""Планы ролика: склейки, качество, лица, кадры для описания (TL-24, AI-04, AI-05, раздел 35). Только наш сервер, без внешних моделей."""

import json
import math
import os
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterator

import numpy as np

VERSION = 1
TICKS = 240_000
#: Длинный план делим: описание одного кадра на минуту съёмки ничего не говорит.
LONGEST = 10.0
#: Кадры для лиц, качества и описаний.
LOOK_FPS = 3
SIDE = 640
Y, UV = (128, 72), (64, 36)
FRAME = Y[0] * Y[1] + 2 * UV[0] * UV[1]


class NoPicture(Exception):
    pass


@dataclass
class Shot:
    start: float
    end: float
    cut: bool = True
    quality: float = 0.0
    meta: dict = field(default_factory=dict)


def probe(path: Path) -> tuple[int, int, float, float]:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate:format=duration", "-of", "json", str(path)], capture_output=True, timeout=120, env={"PATH": os.environ.get("PATH", "")})
    d = json.loads(r.stdout or b"{}")
    if not d.get("streams"):
        raise NoPicture()
    s = d["streams"][0]
    n, _, m = s["avg_frame_rate"].partition("/")
    fps = float(n) / float(m or 1) if float(m or 1) else 25.0
    return s["width"], s["height"], min(60.0, fps or 25.0), float(d["format"]["duration"])


def frames(path: Path, filters: str, pixel: str, size: int) -> Iterator[np.ndarray]:
    p = subprocess.Popen(["ffmpeg", "-hide_banner", "-v", "error", "-nostdin", "-i", str(path), "-map", "0:v:0", "-an", "-vf", filters, "-pix_fmt", pixel, "-f", "rawvideo", "pipe:1"],
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={"PATH": os.environ.get("PATH", ""), "LANG": "C.UTF-8"}, bufsize=size * 8)
    try:
        while len(b := p.stdout.read(size)) == size:
            yield np.frombuffer(b, np.uint8)
        err = p.stderr.read().decode(errors="replace")
        if p.wait():
            raise RuntimeError(f"ffmpeg: {err[-800:]}")
    finally:
        p.kill()
        p.wait()


# ---------- склейки ----------


def signature(f: np.ndarray) -> np.ndarray:
    """Цвета кадра без их места: движение камеры почти не меняет, другой план меняет целиком."""
    y = np.bincount(f[: Y[0] * Y[1]] >> 3, minlength=32) / (Y[0] * Y[1])
    c = f[Y[0] * Y[1]:].reshape(2, -1) >> 4
    uv = np.bincount(c[0] * 16 + c[1], minlength=256) / c.shape[1]
    return np.concatenate([y, uv]).astype(np.float32) / 2


class CutFinder:
    """
    Резкая склейка это выброс среди соседних кадров. Вспышка и дрожь тоже выброс, но после них картинка возвращается.
    Растворение ищем отдельно: картинка до и после разная, хотя соседние кадры похожи.
    """

    def __init__(self, fps: float):
        self.fps = fps
        self.diff: list[float] = [0.0]
        self.back: list[float] = [255.0]
        self.signs: list[np.ndarray] = []
        self.last: list[np.ndarray] = []

    def add(self, f: np.ndarray) -> None:
        x = f.astype(np.int16)
        far = lambda a, b: float(np.abs(a - b).mean())  # noqa: E731
        if self.last:
            self.diff.append(far(x, self.last[-1]))
            # Чем кадр отличается от позапрошлого: у вспышки почти ничем.
            self.back.append(far(x, self.last[-2]) if len(self.last) > 1 else 255.0)
        self.last = [*self.last[-1:], x]
        self.signs.append(signature(f))

    def cuts(self) -> list[int]:
        d = np.array(self.diff, np.float32)
        n = len(d)
        if n < 3:
            return []
        gap = max(3, round(self.fps * 0.15))
        signs = np.stack(self.signs)
        hop = lambda a, b: float(np.abs(signs[a] - signs[b]).sum())  # noqa: E731
        out: list[int] = []
        for i in range(1, n):
            if d[i] < 5:
                continue
            near = np.concatenate([d[max(1, i - 8): i], d[i + 1: i + 9]])
            calm = float(np.median(near)) if len(near) else 0.0
            if d[i] < 3.2 * calm + 4 or d[i] < near.max(initial=0) * 0.999:
                continue
            # Вспышка: через кадр-два всё как было.
            flash = any(i + k < n and float(np.abs(signs[i - 1] - signs[i + k]).sum()) < 0.25 * hop(i - 1, i) for k in range(1, gap + 1))
            if flash or (hop(i - 1, i) < 0.12 and d[i] < 14):
                continue
            out.append(i)
        hard = set(out)
        # Растворение и уход в чёрное.
        # w: от середины до чистой картинки, m: сколько она после этого не меняется.
        w, m = max(4, round(self.fps * 0.7)), max(3, round(self.fps * 0.3))
        far = np.array([np.abs(signs[i - w] - signs[i + w]).sum() if w + m <= i < n - w - m else 0 for i in range(n)], np.float32)
        side = lambda k: (hop(k - w - m, k - w), hop(k + w, k + w + m))  # noqa: E731
        i = w + m
        while i < n - w - m:
            j = min(n - w - m, i + 2 * w)
            top = float(far[i:j].max())
            pool = [k for k in range(i, j) if far[k] > 0.8 * top] if top > 0.7 else []
            k = min(pool, key=lambda k: sum(side(k))) if pool else -1
            if k > 0 and max(side(k)) < 0.3 * far[k] and not any(h in hard for h in range(k - w, k + w + 1)):
                out.append(k)
                i = k + 2 * w
            else:
                i += w
        out.sort()
        kept: list[int] = []
        for c in out:
            if not kept or c - kept[-1] >= gap:
                kept.append(c)
        return kept


def split(cuts: list[float], total: float) -> list[Shot]:
    out: list[Shot] = []
    edges = [0.0, *[c for c in cuts if 0 < c < total], total]
    for a, b in zip(edges, edges[1:]):
        parts = max(1, math.ceil((b - a) / LONGEST - 1e-6))
        for k in range(parts):
            out.append(Shot(a + (b - a) * k / parts, a + (b - a) * (k + 1) / parts, cut=k == 0))
    return out


# ---------- лица ----------


class Faces:
    """YuNet, та же модель, что в браузере (MK-08)."""

    def __init__(self, model: Path):
        import onnxruntime as ort

        o = ort.SessionOptions()
        o.intra_op_num_threads = 2
        self.session = ort.InferenceSession(str(model), o, providers=["CPUExecutionProvider"])
        self.names = [x.name for x in self.session.get_outputs()]

    def find(self, bgr: np.ndarray, least: float = 0.6) -> list[tuple[float, float, float, float, float]]:
        h, w = bgr.shape[:2]
        box = np.zeros((1, 3, SIDE, SIDE), np.float32)
        box[0, :, :h, :w] = bgr.transpose(2, 0, 1)
        out = dict(zip(self.names, self.session.run(None, {self.session.get_inputs()[0].name: box})))
        found = []
        for s in (8, 16, 32):
            n = SIDE // s
            score = np.sqrt(np.clip(out[f"cls_{s}"].reshape(-1), 0, 1) * np.clip(out[f"obj_{s}"].reshape(-1), 0, 1))
            b = out[f"bbox_{s}"].reshape(-1, 4)
            for i in np.flatnonzero(score >= least):
                fw, fh = math.exp(b[i, 2]) * s, math.exp(b[i, 3]) * s
                found.append((float((i % n + b[i, 0]) * s - fw / 2) / w, float((i // n + b[i, 1]) * s - fh / 2) / h, fw / w, fh / h, float(score[i])))
        found.sort(key=lambda f: -f[4])
        kept: list = []
        for f in found:
            if all(_overlap(k, f) < 0.3 for k in kept):
                kept.append(f)
        return kept


def _overlap(a, b) -> float:
    w = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    h = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    return 0.0 if w <= 0 or h <= 0 else w * h / (a[2] * a[3] + b[2] * b[3] - w * h)


def lead(seen: list[tuple[float, list]]) -> list[list[float]]:
    """Одно лицо на план: самое крупное и заметное. За ним идём, пока оно есть, и не прыгаем на соседа."""
    if not seen:
        return []
    out: list[list[float]] = []
    prev = None
    for t, faces in seen:
        if not faces:
            continue
        size = lambda f: f[2] * f[3] * f[4]  # noqa: E731
        near = [f for f in faces if prev and math.hypot(f[0] + f[2] / 2 - prev[0] - prev[2] / 2, f[1] + f[3] / 2 - prev[1] - prev[3] / 2) < max(f[2], prev[2]) * 1.5]
        best = max(near, key=size) if near else max(faces, key=size)
        out.append([round(t * TICKS), *(round(v, 4) for v in best[:4])])
        prev = best
    return out


# ---------- качество ----------


def sharpness(gray: np.ndarray) -> float:
    g = gray.astype(np.float32)
    lap = 4 * g[1:-1, 1:-1] - g[:-2, 1:-1] - g[2:, 1:-1] - g[1:-1, :-2] - g[1:-1, 2:]
    return float(lap.var())


def shift(a: np.ndarray, b: np.ndarray) -> tuple[float, float]:
    """На сколько сдвинулась картинка, доли ширины. Фазовая корреляция на маленьком кадре."""
    wa, wb = np.fft.rfft2(a - a.mean()), np.fft.rfft2(b - b.mean())
    c = np.fft.irfft2((r := wa * np.conj(wb)) / (np.abs(r) + 1e-3), a.shape)
    y, x = np.unravel_index(int(np.argmax(c)), c.shape)
    h, w = a.shape
    return ((x - w if x > w / 2 else x) / w, (y - h if y > h / 2 else y) / w)


def grade(looks: list[dict]) -> tuple[float, dict]:
    sharp = min(1.0, math.log1p(float(np.median([x["sharp"] for x in looks]))) / 7)
    mean = float(np.mean([x["mean"] for x in looks]))
    clip = float(np.mean([x["clip"] for x in looks]))
    light = max(0.0, min(1.0, mean / 0.25) * min(1.0, (1 - mean) / 0.25) * (1 - min(1.0, clip * 3)))
    moves = np.array([x["move"] for x in looks[1:]], np.float32) if len(looks) > 1 else np.zeros((0, 2), np.float32)
    # Плавный проезд это не тряска: смотрим, как меняется сама скорость.
    jerk = float(np.abs(np.diff(moves, axis=0)).mean()) if len(moves) > 2 else 0.0
    steady = max(0.0, 1 - jerk * 25)
    motion = min(1.0, float(np.mean([x["diff"] for x in looks])) / 25)
    face = max((x["face"] for x in looks), default=0.0)
    quality = 0.35 * sharp + 0.3 * light + 0.25 * steady + 0.1 * min(1.0, face * 12)
    return round(quality, 3), {"sharp": round(sharp, 3), "light": round(light, 3), "steady": round(steady, 3), "motion": round(motion, 3)}


def study(path: Path, faces: Faces | None, out: Path, step: Callable[[float], None]) -> list[Shot]:
    from PIL import Image

    w, h, fps, total = probe(path)
    finder = CutFinder(fps)
    count = max(1, round(total * fps))
    for i, f in enumerate(frames(path, f"fps={fps:.6f}:start_time=0,scale={Y[0]}:{Y[1]}:flags=area", "yuv420p", FRAME)):
        finder.add(f)
        if i % 50 == 0:
            step(min(1.0, i / count) * 0.4)
    if not finder.signs:
        raise NoPicture()
    total = max(total, len(finder.signs) / fps)
    shots = split([c / fps for c in finder.cuts()], total)

    k = SIDE / max(w, h)
    fw, fh = max(2, round(w * k / 2) * 2), max(2, round(h * k / 2) * 2)
    n, looks, seen, best, prev = 0, [], [], [], None

    def close(s: Shot) -> None:
        if looks:
            s.quality, m = grade(looks)
            s.meta.update(m)
        s.meta["faces"] = lead(seen)
        s.meta["people"] = int(np.median([len(x) for _, x in seen])) if seen else 0
        # Короткому плану хватает одного кадра, длинному нужны начало и конец.
        want = 1 if s.end - s.start < 4 else 2
        names = []
        for part in range(want):
            a, b = s.start + (s.end - s.start) * part / want, s.start + (s.end - s.start) * (part + 1) / want
            pool = [x for x in best if a <= x[0] < b] or best
            if not pool:
                continue
            _, _, img = max(pool, key=lambda x: x[1])
            name = f"frames/{shots.index(s)}-{part}.jpg"
            Image.fromarray(img[:, :, ::-1]).save(out / name.replace("/", "-"), quality=80)
            names.append(name)
        s.meta["frames"] = names

    for i, raw in enumerate(frames(path, f"fps={LOOK_FPS}:start_time=0,scale={fw}:{fh}:flags=area", "bgr24", fw * fh * 3)):
        t = i / LOOK_FPS
        while n < len(shots) - 1 and t >= shots[n].end:
            close(shots[n])
            n, looks, seen, best, prev = n + 1, [], [], [], None
        img = raw.reshape(fh, fw, 3)
        gray = img.mean(axis=2)
        small = gray[: fh // 8 * 8, : fw // 8 * 8].reshape(fh // 8, 8, fw // 8, 8).mean(axis=(1, 3))
        found = faces.find(img) if faces else []
        look = {"sharp": sharpness(gray[::2, ::2]), "mean": float(gray.mean()) / 255, "clip": float(((gray > 250) | (gray < 4)).mean()), "face": max((f[2] * f[3] for f in found), default=0.0),
                "move": shift(prev, small) if prev is not None else (0.0, 0.0), "diff": float(np.abs(small - prev).mean()) if prev is not None else 0.0}
        prev = small
        looks.append(look)
        seen.append((t, found))
        # Держим несколько лучших кадров, а не весь план.
        best.append((t, look["sharp"] * (1 - min(0.9, look["clip"] * 2)), img))
        if len(best) > 16:
            best.remove(min(best, key=lambda x: x[1]))
        step(0.4 + min(1.0, t / total) * 0.5)
    close(shots[n])
    for s in shots:
        s.meta["cut"] = s.cut
        s.meta.setdefault("faces", [])
        s.meta.setdefault("frames", [])
    return shots


# ---------- звук ----------


def sound(audio, speech: list[tuple[float, float]] | None, step: float = 0.5) -> tuple[list[tuple[float, float, str, float]], list[float]]:
    """Где говорят, играет музыка, шумно или тихо, и громкость по полсекунды. Музыку выдаёт ровный тон: его частоты держатся дольше речи."""
    from .audio import RATE

    size = round(step * RATE)
    n = math.ceil(len(audio.samples) / size)
    db, kinds, prev = [], [], None
    window = np.hanning(2048).astype(np.float32)
    for i in range(n):
        x = audio.samples[i * size: (i + 1) * size].astype(np.float32) / 32768
        level = 20 * math.log10(max(1e-5, float(np.sqrt(np.mean(x * x))) if len(x) else 1e-5))
        db.append(round(level, 1))
        t = i * step
        if level < -52:
            kinds.append("silence")
            prev = None
            continue
        if speech is not None and any(a < t + step and b > t for a, b in speech):
            kinds.append("speech")
            continue
        spec = np.abs(np.fft.rfft(x[: len(x) // 2048 * 2048].reshape(-1, 2048) * window, axis=1)).mean(axis=0) if len(x) >= 2048 else np.ones(1025)
        spec = spec[4:512]
        peaks = np.sort(spec)[-12:].sum() / (spec.sum() + 1e-9)
        same = float(np.dot(spec, prev) / (np.linalg.norm(spec) * np.linalg.norm(prev) + 1e-9)) if prev is not None else 0.0
        prev = spec
        kinds.append("music" if peaks > 0.28 and same > 0.6 else "noise")
    out: list[tuple[float, float, str, float]] = []
    i = 0
    while i < n:
        j = i
        while j < n and kinds[j] == kinds[i]:
            j += 1
        # Полсекунды другого вида посреди одного это не новый кусок.
        if j - i < 2 and out and j < n:
            a, _, kind, level = out.pop()
            out.append((a, j * step, kind, level))
        elif out and out[-1][2] == kinds[i]:
            a, _, kind, level = out.pop()
            out.append((a, j * step, kind, max(level, float(np.mean(db[i:j])))))
        else:
            out.append((i * step, min(j * step, audio.seconds), kinds[i], round(float(np.mean(db[i:j])), 1)))
        i = j
    return out, db


def loudness(path: Path) -> tuple[float | None, float | None]:
    """LUFS и истинный пик файла целиком."""
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-nostdin", "-i", str(path), "-map", "0:a:0", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"], capture_output=True, timeout=3600, env={"PATH": os.environ.get("PATH", "")})
    text = r.stderr.decode(errors="replace")
    pick = lambda key: next((float(line.split(":")[1].split()[0]) for line in reversed(text.splitlines()) if line.strip().startswith(key) and line.split(":")[1].split()[0] not in ("-inf", "nan")), None)  # noqa: E731
    lufs = pick("I:")
    return (None if lufs is None or lufs <= -70 else lufs), pick("Peak:")
