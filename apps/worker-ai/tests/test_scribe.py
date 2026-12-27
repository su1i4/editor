"""Живого ключа нет. Ответы составлены по документации ElevenLabs: /docs/api-reference/speech-to-text/convert."""

import json

import httpx
import numpy as np
import pytest

from worker_ai.audio import RATE, Audio
from worker_ai.providers import Refused, Request
from worker_ai.providers.scribe import URL, Scribe

ANSWER = {
    "language_code": "kir", "language_probability": 0.98, "text": "Салам, кандайсыз? (күлөт) Жакшы.",
    "words": [
        {"text": "Салам,", "start": 0.12, "end": 0.61, "type": "word", "speaker_id": "speaker_0", "logprob": -0.1},
        {"text": " ", "start": 0.61, "end": 0.7, "type": "spacing", "speaker_id": "speaker_0"},
        {"text": "кандайсыз?", "start": 0.7, "end": 1.4, "type": "word", "speaker_id": "speaker_0", "logprob": -0.2},
        {"text": "(күлөт)", "start": 1.5, "end": 2.0, "type": "audio_event", "speaker_id": "speaker_1"},
        {"text": "Жакшы.", "start": 2.1, "end": 2.6, "type": "word", "speaker_id": "speaker_1", "logprob": -0.1},
    ],
}


@pytest.fixture
def audio(tmp_path):
    f = tmp_path / "speech.raw"
    f.write_bytes((np.sin(np.arange(RATE * 3) / 20) * 9000).astype(np.int16).tobytes())
    return Audio(f)


def ask(audio, replies, **more):
    seen = []

    def server(q: httpx.Request) -> httpx.Response:
        seen.append((q, q.read()))
        status, body = replies[min(len(seen), len(replies)) - 1]
        return httpx.Response(status, json=body)

    s = Scribe("secret", httpx.Client(transport=httpx.MockTransport(server)), pause=0.01)
    r = Request(audio, more.get("language", "auto"), more.get("speakers", True), more.get("step", lambda v: None))
    return s, r, seen


def test_request_and_answer(audio):
    s, r, seen = ask(audio, [(200, ANSWER)], language="ky")
    t = s.transcribe(r)
    q, body = seen[0]
    assert str(q.url) == URL and q.headers["xi-api-key"] == "secret"
    for part in (b'name="model_id"\r\n\r\nscribe_v3', b'name="language_code"\r\n\r\nky', b'name="secondary_language_codes"\r\n\r\nru', b'name="diarize"\r\n\r\ntrue', b'filename="speech.flac"', b"fLaC"):
        assert part in body, part
    assert [(w.text, w.start, w.speaker) for w in t.words] == [("Салам,", 0.12, 0), ("кандайсыз?", 0.7, 0), ("Жакшы.", 2.1, 1)]
    d = t.dump(audio.seconds)
    assert (d["language"], d["model"], d["speakers"], d["speech"]) == ("ky", "scribe_v3", 2, [])
    json.dumps(d)


def test_language_comes_from_answer_or_text(audio):
    s, r, seen = ask(audio, [(200, ANSWER)], speakers=False)
    t = s.transcribe(r)
    assert t.language == "ky" and all(w.speaker is None for w in t.words) and b"language_code" not in seen[0][1]
    s, r, _ = ask(audio, [(200, {**ANSWER, "language_code": "kaz"})])
    assert s.transcribe(r).language in ("ky", "ru")


def test_busy_and_broken_provider_is_asked_again(audio):
    s, r, seen = ask(audio, [(429, {}), (503, {}), (200, ANSWER)])
    assert len(s.transcribe(r).words) == 3 and len(seen) == 3
    s, r, seen = ask(audio, [(500, {})])
    with pytest.raises(RuntimeError):
        s.transcribe(r)
    assert len(seen) == 4


@pytest.mark.parametrize("status,code", [(401, "PROVIDER_DENIED"), (402, "PROVIDER_DENIED"), (422, "PROVIDER_FAILED")])
def test_no_retry_when_useless(audio, status, code):
    s, r, seen = ask(audio, [(status, {"detail": "нет"})])
    with pytest.raises(Refused) as e:
        s.transcribe(r)
    assert e.value.code == code and len(seen) == 1 and "secret" not in str(e.value)


def test_silence_and_cancel(audio):
    s, r, _ = ask(audio, [(200, {"language_code": "ru", "text": "", "words": []})])
    with pytest.raises(Refused) as e:
        s.transcribe(r)
    assert e.value.code == "NO_SPEECH"

    class Stop(Exception):
        pass

    def step(_):
        raise Stop()

    s, r, _ = ask(audio, [(200, ANSWER)], step=step)
    with pytest.raises(Stop):
        s.transcribe(r)
