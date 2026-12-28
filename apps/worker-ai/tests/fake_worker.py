"""Настоящая очередь, база и хранилище, а вместо модели заготовка. Запускает его тест api: node ставит задачу, python её делает."""

import time

from worker_ai import worker
from worker_ai.config import Config
from worker_ai.providers import Refused, Request
from worker_ai.store import Store
from worker_ai.transcript import Transcript, Word


class Fake:
    name = "fake"

    def transcribe(self, r: Request) -> Transcript:
        if r.language == "en":
            raise Refused("NO_SPEECH")
        for i in range(30 if r.language == "ky" else 1):
            r.step(i / 30)
            time.sleep(0.2)
        return Transcript("fake", "ru", [Word("Привет,", 0.1, 0.5, 0), Word("мир", 0.6, r.audio.seconds, 1)], [(0.1, r.audio.seconds)])


worker.providers = lambda c: {"own": Fake}
worker.preparations = lambda c: {}
worker.main()
