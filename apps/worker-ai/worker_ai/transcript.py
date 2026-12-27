"""Расшифровка и всё, что с ней делают без модели. Время в тиках: 240 000 в секунде, как в документе проекта."""

import difflib
import re
from dataclasses import dataclass, field

TICKS = 240_000
VERSION = 1
SHORTEST = TICKS // 100


@dataclass
class Word:
    """Время в секундах от начала файла."""

    text: str
    start: float
    end: float
    speaker: int | None = None
    # Слышно, но в чистовой текст не вошло: «э-э», повтор, оговорка.
    extra: bool = False


@dataclass
class Transcript:
    model: str
    language: str
    words: list[Word]
    # Где вообще звучит голос. По нему паузы режут безопаснее, чем по одним словам.
    speech: list[tuple[float, float]] = field(default_factory=list)

    def dump(self, seconds: float) -> dict:
        names: dict[int, int] = {}
        words: list[list] = []
        for w in sorted(self.words, key=lambda w: (w.start, w.end)):
            # Слова не наезжают друг на друга и не бывают пустыми: на это опирается редактор.
            start = max(round(w.start * TICKS), words[-1][0] + SHORTEST if words else 0)
            if words:
                words[-1][1] = min(words[-1][1], start)
            voice = 0 if w.speaker is None else names.setdefault(w.speaker, len(names))
            words.append([start, max(start + SHORTEST, round(w.end * TICKS)), w.text, voice, int(w.extra)])
        return {
            "version": VERSION, "model": self.model, "language": self.language, "duration": round(seconds * TICKS), "speakers": max(1, len(names)),
            "words": words, "speech": [[round(a * TICKS), round(b * TICKS)] for a, b in self.speech],
        }


def plain(text: str) -> str:
    return re.sub(r"[^\w]", "", text.lower().replace("ё", "е"))


def merge(clean: list[Word], raw: list[Word]) -> list[Word]:
    """
    Модель пишет текст дважды: чистовик со знаками и «как слышно». Берём слова чистовика, а время и пропущенные им слова из второго:
    «1/3» в чистовике это два произнесённых слова, и резать надо по обоим.
    """
    out: list[Word] = []
    match = difflib.SequenceMatcher(None, [plain(w.text) for w in clean], [plain(w.text) for w in raw], autojunk=False)
    for kind, a, b, c, d in match.get_opcodes():
        if kind == "equal":
            out += [Word(x.text, min(x.start, y.start), max(x.end, y.end)) for x, y in zip(clean[a:b], raw[c:d])]
        elif kind == "delete":
            out += clean[a:b]
        elif kind == "insert":
            out += [Word(y.text, y.start, y.end, extra=True) for y in raw[c:d]]
        elif b - a == d - c:
            out += [Word(x.text, min(x.start, y.start), max(x.end, y.end)) for x, y in zip(clean[a:b], raw[c:d])]
        else:
            # Разное число слов на одно и то же место: делим его по времени чистовика.
            block = clean[a:b]
            for i, w in enumerate(block):
                start = min(w.start, raw[c].start) if i == 0 else w.start
                end = max(w.end, raw[d - 1].end) if i == len(block) - 1 else max(w.end, block[i + 1].start)
                out.append(Word(w.text, start, end))
    return sorted(out, key=lambda w: (w.start, w.end))


def stretch(words: list[Word], speech: list[tuple[float, float]]) -> list[Word]:
    """Модель отмечает конец слова рано. Если голос ещё звучит, а следующего слова нет, слово тянется до конца голоса."""
    k = 0
    for i, w in enumerate(words):
        while k < len(speech) and speech[k][1] <= w.start:
            k += 1
        if k == len(speech):
            break
        limit = min(speech[k][1], words[i + 1].start if i + 1 < len(words) else speech[k][1], w.end + 0.6)
        if speech[k][0] <= w.end < limit:
            w.end = limit
    return words


KYRGYZ = {"жана", "менен", "болот", "үчүн", "эмес", "бул", "ошол", "деп", "бар", "жок", "мен", "сен", "биз", "кандай", "эле", "дагы", "керек", "ошондой", "анан", "азыр"}


def language_of(words: list[Word]) -> str:
    """Какого языка больше. Решает по буквам и частым словам: модель в режиме «сам» язык не называет."""
    score = {"ru": 0.0, "ky": 0.0, "en": 0.0}
    for w in words:
        t = plain(w.text)
        if not t:
            continue
        if re.search(r"[a-z]", t):
            score["en"] += 1
        elif re.search(r"[ңөү]", t) or t in KYRGYZ:
            score["ky"] += 1
        elif re.search(r"[а-я]", t):
            # Половина кыргызских слов обходится общими буквами, поэтому русским слово считаем не целиком.
            score["ru"] += 0.35 if not re.search(r"[щцфьъ]|(ть|ся|ый|ий|ая|ое|ые|ого|его|ли|не)$", t) else 1
    return max(score, key=lambda k: score[k]) if any(score.values()) else "ru"
