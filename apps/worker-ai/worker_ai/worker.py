import asyncio
import logging
import os
import signal
import tempfile
import threading
import time
import traceback
from pathlib import Path
from typing import Callable

from bullmq import Worker
from bullmq.custom_errors import DelayedError

from . import models
from .audio import NoAudio, decode
from .config import Config
from .providers import Refused, Request, SpeechProvider
from .store import MAX_STARTS, Gone, Store

QUEUE = "ai-speech"
LIMIT = 2 * 3600
MAX_SECONDS = 10 * 3600
log = logging.getLogger("worker-ai")


class Stopping(Exception):
    pass


def providers(c: Config) -> dict[str, Callable[[], SpeechProvider]]:
    """Поставщик собирается при первой задаче: без ключа или без весов воркер всё равно живёт."""
    out: dict[str, Callable[[], SpeechProvider]] = {}
    if c.own:
        from .providers.gigaam import GigaAM

        own = GigaAM(c.models, c.threads)

        out["own"] = lambda: own
    if c.scribe_key:
        from .providers.scribe import Scribe

        scribe = Scribe(c.scribe_key)
        out["scribe"] = lambda: scribe
    return out


def preparations(c: Config) -> dict[str, Callable[[], object]]:
    """Что нужно сделать до первой задачи. Пока веса качаются, сайт этого поставщика не предлагает."""
    return {"own": lambda: models.fetch(c.models)} if c.own else {}


class SpeechWorker:
    def __init__(self, store: Store, makers: dict[str, Callable[[], SpeechProvider]], redis_url: str, prepare: dict[str, Callable[[], object]] | None = None):
        self.store = store
        self.makers = makers
        self.prepare = dict(prepare or {})
        self.redis_url = redis_url
        self.stopping = threading.Event()

    def work(self, job: str, last: bool) -> None:
        """Одна расшифровка. Идёт в своём потоке: очередь тем временем продлевает замок задачи."""
        task = self.store.claim(job)
        if not task:
            return
        if task.attempts > MAX_STARTS:
            return self.store.fail(job, "SPEECH_FAILED")
        started = time.monotonic()
        saved = 0.0

        def step(value: float) -> None:
            nonlocal saved
            if self.stopping.is_set():
                raise Stopping()
            if time.monotonic() - started > LIMIT:
                raise Refused("TOO_LONG", "расшифровка дольше двух часов")
            if time.monotonic() - saved >= 1:
                saved = time.monotonic()
                self.store.beat(job, min(0.99, value))

        try:
            maker = self.makers.get(task.provider)
            if not maker:
                raise Refused("PROVIDER_OFF", task.provider)
            with tempfile.TemporaryDirectory(prefix="editor-speech-") as d:
                step(0)
                audio = decode(self.store.download(task.key, Path(d) / "source"), Path(d) / "speech.raw")
                (Path(d) / "source").unlink()
                if audio.seconds > MAX_SECONDS:
                    raise Refused("TOO_LONG")
                if audio.seconds < 0.1:
                    raise Refused("NO_SPEECH")
                provider = maker()
                result = provider.transcribe(Request(audio, task.language, task.speakers, step))
                self.store.done(task, result.dump(audio.seconds))
            log.info("готово %s: %d слов, %.0f с звука за %.0f с, %s", task.asset, len(result.words), audio.seconds, time.monotonic() - started, result.model)
        except Gone:
            self.store.drop(task)
        except Stopping:
            self.store.give_back(job)
            raise
        except NoAudio:
            self.store.fail(job, "NO_AUDIO")
        except Refused as e:
            log.warning("отказ %s: %s %s", task.asset, e.code, e)
            self.store.fail(job, e.code)
        except Exception:
            log.error("сбой %s, попытка %d\n%s", task.asset, task.attempts, traceback.format_exc())
            if last:
                self.store.fail(job, "SPEECH_FAILED")
            raise

    async def handle(self, job, token: str) -> None:
        last = job.attemptsMade + 1 >= (job.opts.get("attempts") or 1)
        try:
            await asyncio.to_thread(self.work, job.data["jobId"], last)
        except Stopping:
            await job.moveToDelayed(int(time.time() * 1000) + 1000, token)
            raise DelayedError()

    async def alive(self) -> None:
        """Сайт показывает кнопки по этой отметке: воркера нет, значит и кнопка честно говорит, что сервис не работает."""
        while True:
            try:
                await asyncio.to_thread(self.store.alive, sorted(set(self.makers) - set(self.prepare)))
            except Exception as e:  # noqa: BLE001
                log.error("база: %s", e)
            await asyncio.sleep(20)

    async def get_ready(self) -> None:
        while self.prepare:
            for name, f in list(self.prepare.items()):
                try:
                    await asyncio.to_thread(f)
                    del self.prepare[name]
                    log.info("готов: %s", name)
                    await asyncio.to_thread(self.store.alive, sorted(set(self.makers) - set(self.prepare)))
                except Exception as e:  # noqa: BLE001
                    log.error("%s не готов, повторю через минуту: %s", name, e)
            if self.prepare:
                await asyncio.sleep(60)

    async def run(self) -> None:
        loop = asyncio.get_running_loop()
        end = asyncio.Event()
        for s in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(s, end.set)
        worker = Worker(QUEUE, self.handle, {"connection": self.redis_url, "concurrency": 1, "maxStalledCount": MAX_STARTS, "lockDuration": 60_000})
        worker.on("error", lambda e, *_: log.error("очередь: %s", e))
        beat = asyncio.create_task(self.alive())
        log.info("worker-ai запущен, умеет: %s", ", ".join(sorted(self.makers)) or "ничего, проверьте настройки")
        ready = asyncio.create_task(self.get_ready())
        await end.wait()
        self.stopping.set()
        beat.cancel()
        ready.cancel()
        await worker.close()
        await asyncio.gather(beat, ready, return_exceptions=True)
        await asyncio.to_thread(self.store.asleep)


__all__ = ["SpeechWorker", "providers"]


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    c = Config.load()
    # Ключи остаются в настройках: программы, которые мы запускаем, и библиотеки их в окружении не увидят.
    for k in ("ELEVENLABS_API_KEY", "S3_SECRET_ACCESS_KEY", "DATABASE_URL"):
        os.environ.pop(k, None)
    asyncio.run(SpeechWorker(Store(c), providers(c), c.redis, preparations(c)).run())
