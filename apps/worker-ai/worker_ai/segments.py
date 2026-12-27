"""Где говорят и какими кусками отдавать модели. Чистые функции поверх вероятностей голоса."""

import math

import numpy as np

Span = tuple[float, float]


def speech_spans(probs: np.ndarray, step: float, total: float, on: float = 0.5, off: float = 0.35, silence: float = 0.12, shortest: float = 0.1) -> list[Span]:
    """Голос начался выше on, кончился, когда вероятность ниже off держится дольше silence."""
    out: list[Span] = []
    start: int | None = None
    quiet: int | None = None
    need = max(1, math.ceil(silence / step - 1e-9))
    for i, p in enumerate(probs):
        if p >= on:
            quiet = None
            if start is None:
                start = i
        elif p < off and start is not None:
            if quiet is None:
                quiet = i
            if i - quiet + 1 >= need:
                if (quiet - start) * step > shortest:
                    out.append((start * step, quiet * step))
                start = quiet = None
    if start is not None:
        end = min(total, (quiet if quiet is not None else len(probs)) * step)
        if end - start * step > shortest:
            out.append((start * step, end))
    return out


def chunks(speech: list[Span], probs: np.ndarray, step: float, total: float, limit: float = 28.0, gap: float = 0.8, pad: float = 0.2) -> list[Span]:
    """
    Куски до limit секунд. Соседние фразы держим вместе, чтобы модель видела контекст, а режем в самой длинной паузе.
    Сплошная речь без пауз режется там, где голос слабее всего.
    """
    parts: list[Span] = []
    for a, b in speech:
        while b - a > limit - 2 * pad:
            lo, hi = a + (limit - 2 * pad) * 0.5, a + limit - 2 * pad
            i, j = math.ceil(lo / step), max(math.ceil(lo / step) + 1, math.floor(hi / step))
            cut = (i + int(np.argmin(probs[i:j]))) * step if i < len(probs) else hi
            parts.append((a, cut))
            a = cut
        parts.append((a, b))
    out: list[Span] = []
    group: list[Span] = []

    def flush(items: list[Span]) -> None:
        out.append((max(out[-1][1] if out else 0.0, items[0][0] - pad), min(total, items[-1][1] + pad)))

    for p in parts:
        if group and (p[0] - group[-1][1] > gap):
            flush(group)
            group = []
        while group and p[1] - group[0][0] > limit - 2 * pad:
            k = max(range(1, len(group) + 1), key=lambda k: ((group[k] if k < len(group) else p)[0] - group[k - 1][1], k))
            flush(group[:k])
            group = group[k:]
        group.append(p)
    if group:
        flush(group)
    return out
