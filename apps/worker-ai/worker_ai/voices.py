"""Кто говорит. Отпечаток голоса на каждые полторы секунды, похожие отпечатки собираются в группы. Имён модель не знает и не ищет."""

import numpy as np

from .audio import RATE
from .segments import Span
from .transcript import Word

WINDOW = 1.5
STEP = 0.75
# Насколько похожи два отпечатка одного человека. Подобрано на речи из набора FLEURS, см. README.
SAME = 0.35
MERGE = 0.6
MAX_VOICES = 32
# Полное сравнение всех со всеми растёт квадратом: длинную запись группируем по выборке, остальное относим к ближайшему голосу.
SAMPLE = 2500


def windows(speech: list[Span], total: float) -> list[Span]:
    out: list[Span] = []
    for a, b in speech:
        if b - a <= WINDOW:
            start = max(0.0, min(total - WINDOW, (a + b - WINDOW) / 2))
            out.append((start, start + WINDOW))
            continue
        at = a
        while at + WINDOW < b:
            out.append((at, at + WINDOW))
            at += STEP
        out.append((b - WINDOW, b))
    return out


def average_linkage(e: np.ndarray, threshold: float) -> np.ndarray:
    """Склеивает самые похожие группы, пока среднее сходство выше порога. Цепочка ближайших соседей: квадрат, а не куб."""
    n = len(e)
    sim = (e @ e.T).astype(np.float32)
    np.fill_diagonal(sim, -np.inf)
    size = np.ones(n)
    alive = np.ones(n, bool)
    parent = np.arange(n)
    merges: list[tuple[float, int, int]] = []
    chain: list[int] = []
    for _ in range(n - 1):
        if not chain:
            chain.append(int(np.flatnonzero(alive)[0]))
        while True:
            a = chain[-1]
            b = int(sim[a].argmax())
            if len(chain) > 1 and sim[a, chain[-2]] >= sim[a, b]:
                b = chain[-2]
                break
            chain.append(b)
        chain = chain[:-2]
        merges.append((float(sim[a, b]), a, b))
        row = (sim[a] * size[a] + sim[b] * size[b]) / (size[a] + size[b])
        sim[a], sim[:, a] = row, row
        sim[a, a] = -np.inf
        sim[b], sim[:, b] = -np.inf, -np.inf
        size[a] += size[b]
        alive[b] = False
    # Склейки ниже порога не считаются. Порядок в цепочке не по силе, но для среднего сходства это не важно.
    def root(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = int(parent[x])
        return x
    for s, a, b in merges:
        if s >= threshold:
            parent[root(b)] = root(a)
    return np.unique([root(i) for i in range(n)], return_inverse=True)[1]


def unit(x: np.ndarray) -> np.ndarray:
    return x / np.maximum(1e-9, np.linalg.norm(x, axis=-1, keepdims=True))


def group(e: np.ndarray) -> np.ndarray:
    if len(e) < 2:
        return np.zeros(len(e), int)
    pick = np.linspace(0, len(e) - 1, min(len(e), SAMPLE)).round().astype(int)
    lab = average_linkage(e[pick], SAME)
    centers = np.stack([e[pick][lab == k].mean(0) for k in range(lab.max() + 1)])
    lab = (e @ unit(centers).T).argmax(1)
    for _ in range(12):
        ids, n = np.unique(lab, return_counts=True)
        # Голос, который мелькнул на пару секунд за всю запись, это кашель или чужой возглас.
        big = [i for i, c in sorted(zip(ids, n), key=lambda x: -x[1]) if c >= max(3, 0.02 * len(e))][:MAX_VOICES] or [ids[n.argmax()]]
        c = unit(np.stack([e[lab == i].mean(0) for i in big]))
        new = (e @ c.T).argmax(1)
        near = c @ c.T - 2 * np.eye(len(c))
        if len(c) > 1 and near.max() > MERGE:
            i, j = np.unravel_index(near.argmax(), near.shape)
            new[new == j] = i
        if np.array_equal(new, lab):
            break
        lab = new
    return np.unique(lab, return_inverse=True)[1]


def assign(words: list[Word], spans: list[Span], labels: np.ndarray) -> None:
    """Слову достаётся голос, которого вокруг него больше. Одно чужое слово посреди фразы это ошибка, а не реплика."""
    starts = np.array([s for s, _ in spans])
    votes: list[np.ndarray] = []
    count = int(labels.max()) + 1 if len(labels) else 1
    for w in words:
        v = np.zeros(count)
        mid = (w.start + w.end) / 2
        for k in range(int(np.searchsorted(starts, w.start - WINDOW)), len(spans)):
            a, b = spans[k]
            if a > w.end:
                break
            if b > w.start:
                v[labels[k]] += max(0.0, 1 - abs((a + b) / 2 - mid) / WINDOW)
        votes.append(v)
    line = [int(v.argmax()) for v in votes]
    i = 0
    while i < len(line):
        j = i
        while j < len(line) and line[j] == line[i]:
            j += 1
        around = 0 < i and j < len(line) and line[i - 1] == line[j]
        if around and words[j - 1].end - words[i].start < 0.6 and words[i].start - words[i - 1].end < 0.3 and words[j].start - words[j - 1].end < 0.3:
            line[i:j] = [line[j]] * (j - i)
        i = j
    for w, k in zip(words, line):
        w.speaker = k


class VoicePrints:
    """3D-Speaker CAM++, 192 числа на окно. Считает onnxruntime."""

    def __init__(self, path: str, threads: int):
        import onnxruntime

        o = onnxruntime.SessionOptions()
        o.intra_op_num_threads = threads
        self.session = onnxruntime.InferenceSession(path, o, providers=["CPUExecutionProvider"])

    def __call__(self, waves: list[np.ndarray]) -> np.ndarray:
        import torch
        from torchaudio.compliance.kaldi import fbank

        size = round(WINDOW * RATE)
        feats = []
        for x in waves:
            x = np.pad(x, (0, max(0, size - len(x))))[:size]
            f = fbank(torch.from_numpy(x)[None], num_mel_bins=80, frame_length=25, frame_shift=10, dither=0, sample_frequency=RATE).numpy()
            feats.append(f - f.mean(0))
        out = self.session.run(None, {self.session.get_inputs()[0].name: np.stack(feats).astype(np.float32)})[0]
        return unit(out)
