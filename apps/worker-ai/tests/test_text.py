import numpy as np

from worker_ai.segments import chunks, speech_spans
from worker_ai.transcript import TICKS, Transcript, Word, language_of, merge, stretch
from worker_ai.voices import WINDOW, assign, group, unit, windows


def words(*items):
    return [Word(t, a, b) for t, a, b in items]


def test_merge_keeps_clean_text_and_raw_time():
    clean = words(("Итак,", 1.0, 1.2), ("1/3", 1.5, 1.7), ("бөлүккө.", 2.2, 2.6))
    raw = words(("ээ", 0.2, 0.5), ("итак", 1.0, 1.3), ("үчтөн", 1.5, 1.8), ("бир", 1.9, 2.1), ("бөлүккө", 2.2, 2.7))
    got = merge(clean, raw)
    assert [(w.text, w.start, w.end, w.extra) for w in got] == [("ээ", 0.2, 0.5, True), ("Итак,", 1.0, 1.3, False), ("1/3", 1.5, 2.1, False), ("бөлүккө.", 2.2, 2.7, False)]


def test_merge_without_raw_loses_nothing():
    clean = words(("Да", 0, 1), ("нет", 1, 2))
    assert [w.text for w in merge(clean, [])] == ["Да", "нет"]


def test_words_never_overlap_and_speakers_go_by_appearance():
    t = Transcript("m", "ru", [Word("б", 1.0, 1.6, 7), Word("а", 0.2, 1.1, 3), Word("в", 1.5, 1.5, 7)], [(0.1, 2)])
    d = t.dump(3)
    assert d["duration"] == 3 * TICKS and d["speakers"] == 2
    assert [w[2:4] for w in d["words"]] == [["а", 0], ["б", 1], ["в", 1]]
    for a, b in zip(d["words"], d["words"][1:]):
        assert a[0] < a[1] <= b[0] < b[1]


def test_word_lasts_while_voice_sounds():
    w = stretch(words(("да", 1.0, 1.1), ("нет", 5.0, 5.1)), [(0.9, 1.5), (4.9, 9.0)])
    assert [round(x.end, 2) for x in w] == [1.5, 5.7]


def test_language():
    say = lambda s: language_of([Word(x, 0, 1) for x in s.split()])  # noqa: E731
    assert say("Бүгүн биз жаңы долбоор тууралуу сүйлөшөбүз") == "ky"
    assert say("Сегодня мы поговорим о новом проекте и посмотрим что получилось") == "ru"
    assert say("Today we talk about the new project") == "en"
    assert say("Ооба бул маселе боюнча жаңы программа керек экен деп ойлойм") == "ky"
    assert say("123") == "ru"


def test_speech_spans_and_chunks():
    step = 0.04
    p = np.zeros(int(200 / step))
    talk = [(1, 20), (20.5, 26), (27, 40), (60, 130), (131, 131.05)]
    for a, b in talk:
        p[int(a / step):int(b / step)] = 0.95
    p[int(90 / step)] = 0.4
    spans = speech_spans(p, step, 200)
    assert [(round(a), round(b)) for a, b in spans] == [(1, 20), (20, 26), (27, 40), (60, 130)]
    parts = chunks(spans, p, step, 200)
    assert all(b - a <= 28.01 for a, b in parts), parts
    assert all(b[0] >= a[1] - 0.401 for a, b in zip(parts, parts[1:]))
    # Ни одной секунды голоса не потеряли.
    for a, b in spans:
        covered = sum(max(0, min(b, y) - max(a, x)) for x, y in parts)
        assert covered >= b - a - 1e-6
    # Сплошную речь режем там, где голос слабее.
    assert any(abs(b - 0.2 - 90) < 0.1 or abs(a + 0.2 - 90) < 0.1 or abs(b - 90) < 0.3 for a, b in parts), parts


def test_voices():
    r = np.random.default_rng(1)
    base = unit(r.normal(size=(3, 192)))
    truth = np.array([0] * 40 + [1] * 30 + [2] * 20 + [0] * 25)
    e = unit(base[truth] + unit(r.normal(size=(len(truth), 192))) * 0.7)
    lab = group(e)
    assert lab.max() == 2
    assert all(len(set(lab[truth == k])) == 1 for k in range(3))
    assert group(e[:1]).tolist() == [0] and len(group(e[:0])) == 0
    spans = [(i * 0.75, i * 0.75 + WINDOW) for i in range(len(truth))]
    line = [Word("x", i * 0.5, i * 0.5 + 0.3) for i in range(160)]
    assign(line, spans, lab)
    assert line[10].speaker == lab[0] and line[90].speaker == lab[45]


def test_windows_cover_speech():
    w = windows([(0.0, 0.5), (2.0, 7.1)], 10)
    assert w[0] == (0.0, WINDOW) and w[-1][1] == 7.1
    assert all(abs((b - a) - WINDOW) < 1e-9 for a, b in w)
