"""ElevenLabs Scribe v3. Звук уходит за границу сервера, поэтому api пускает сюда только с отдельным согласием."""

import re
import threading
import time
from pathlib import Path

import httpx

from ..audio import pack
from ..transcript import Transcript, Word, language_of
from . import Refused, Request

URL = "https://api.elevenlabs.io/v1/speech-to-text"
CODES = {"ru": "ru", "rus": "ru", "ky": "ky", "kir": "ky", "en": "en", "eng": "en"}


class Scribe:
    name = "scribe"
    model = "scribe_v3"

    def __init__(self, key: str, client: httpx.Client | None = None, pause: float = 5):
        # Поставщик отвечает, когда закончит всю запись, поэтому ждём ответа долго, а соединения недолго.
        self.client = client or httpx.Client(timeout=httpx.Timeout(7000, connect=20))
        self.key = key
        self.pause = pause

    def transcribe(self, r: Request) -> Transcript:
        file = pack(r.audio, r.audio.path.with_suffix(".flac"))
        data: dict[str, str | list[str]] = {"model_id": self.model, "timestamps_granularity": "word", "diarize": str(r.speakers).lower(), "tag_audio_events": "false"}
        if r.language != "auto":
            data["language_code"] = r.language
            if r.language == "ky":
                data["secondary_language_codes"] = ["ru"]
        return self.read(self.send(file, data, r), r)

    def send(self, file: Path, data: dict, r: Request) -> dict:
        """Ход поставщик не сообщает: полоса ползёт по обычной скорости, а отмену проверяем раз в секунду."""
        for attempt in range(4):
            r.step(0.05)
            box: list = []

            def ask() -> None:
                try:
                    with file.open("rb") as f:
                        box.append(self.client.post(URL, headers={"xi-api-key": self.key}, data=data, files={"file": ("speech.flac", f, "audio/flac")}))
                except httpx.HTTPError as e:
                    box.append(e)

            thread = threading.Thread(target=ask, daemon=True)
            started = time.monotonic()
            thread.start()
            while thread.is_alive():
                thread.join(1)
                r.step(0.05 + 0.85 * (1 - 1 / (1 + 30 * (time.monotonic() - started) / max(30, r.audio.seconds))))
            answer = box[0]
            if isinstance(answer, httpx.Response) and answer.is_success:
                return answer.json()
            status = answer.status_code if isinstance(answer, httpx.Response) else 0
            # Ключ, оплата и негодный файл от повтора не исправятся. Тело ответа в журнал, ключа в нём нет.
            if status in (401, 402, 403):
                raise Refused("PROVIDER_DENIED", f"Scribe {status}: {answer.text[:500]}")
            if status and status != 429 and status < 500:
                raise Refused("PROVIDER_FAILED", f"Scribe {status}: {answer.text[:500]}")
            if attempt < 3:
                time.sleep(self.pause * 2**attempt)
        raise RuntimeError(f"Scribe не ответил: {status or answer}")

    def read(self, body: dict, r: Request) -> Transcript:
        words = []
        for w in body.get("words") or []:
            if w.get("type", "word") != "word" or w.get("start") is None or w.get("end") is None or not any(c.isalnum() for c in w["text"]):
                continue
            speaker = re.search(r"\d+", w.get("speaker_id") or "")
            words.append(Word(w["text"].strip(), float(w["start"]), float(w["end"]), int(speaker[0]) if speaker and r.speakers else None))
        if not words:
            raise Refused("NO_SPEECH")
        language = r.language if r.language != "auto" else CODES.get(str(body.get("language_code", "")).lower()) or language_of(words)
        return Transcript(self.model, language, words)
