import asyncio
import json
import logging
import os
import signal
import tempfile
import threading
import time
import traceback
from pathlib import Path
from typing import Callable

from bullmq import Queue, Worker
from bullmq.custom_errors import DelayedError

from . import models
from .audio import NoAudio, decode
from .config import Config
from .providers import Refused, Request, SpeechProvider
from .search import Embedder, Sweeper
from .shots import VERSION as SHOTS_VERSION, Faces, NoPicture, loudness, sound, study
from .store import MAX_STARTS, Gone, Store

QUEUE = "ai-speech"
SHOTS = "ai-shots"
DESCRIBE = "ai-describe"
EMBED = "ai-embed"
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
    out: dict[str, Callable[[], object]] = {"own": lambda: models.fetch(c.models)} if c.own else {}
    if c.search:
        out["search"] = lambda: models.fetch(c.models, models.SEARCH_FILES)
    return out


class SpeechWorker:
    def __init__(self, store: Store, makers: dict[str, Callable[[], SpeechProvider]], redis_url: str, prepare: dict[str, Callable[[], object]] | None = None, faces: Path | None = None, embedder: Embedder | None = None):
        self.store = store
        self.makers = makers
        self.prepare = dict(prepare or {})
        self.redis_url = redis_url
        self.stopping = threading.Event()
        self.faces = faces
        self.embedder = embedder
        self.describe: Queue | None = None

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

    # ---------- планы и поиск ----------

    def work_shots(self, job: str, last: bool) -> str | None:
        task = self.store.claim_shots(job)
        if not task:
            return None
        if task["attempts"] > MAX_STARTS:
            self.store.fail(job, "SHOTS_FAILED")
            return None
        started = saved = 0.0
        started = time.monotonic()

        def step(value: float) -> None:
            nonlocal saved
            if self.stopping.is_set():
                raise Stopping()
            if time.monotonic() - saved >= 1:
                saved = time.monotonic()
                self.store.beat(job, min(0.99, value))

        try:
            with tempfile.TemporaryDirectory(prefix="editor-shots-") as d:
                step(0)
                source, out = self.store.download(task["key"], Path(d) / "source"), Path(d) / "frames"
                out.mkdir()
                shots = [] if task["kind"] == "audio" else study(source, Faces(self.faces) if self.faces and self.faces.is_file() else None, out, step)
                for s in shots:
                    for name in s.meta["frames"]:
                        self.store.put(task["prefix"] + name, out / name.replace("/", "-"), "image/jpeg")
                step(0.92)
                spans, heard = [], None
                try:
                    speech = json.loads(self.store.read(task["transcript"])) if task["transcript"] else None
                    talk = [(a / 240_000, b / 240_000) for a, b in (speech["speech"] or [w[:2] for w in speech["words"]])] if speech else None
                    spans, db = sound(decode(source, Path(d) / "raw"), talk)
                    lufs, peak = loudness(source)
                    heard = {"step": 120_000, "db": db, "lufs": lufs, "peak": peak}
                except NoAudio:
                    pass
                step(0.98)
                describe = self.store.shots_done(job, task, shots, spans, SHOTS_VERSION, heard)
            log.info("разобран %s: планов %d, склеек %d, за %.0f с", task["asset"], len(shots), sum(s.cut for s in shots[1:]), time.monotonic() - started)
            return describe
        except Gone:
            return None
        except Stopping:
            self.store.give_back(job)
            raise
        except NoPicture:
            self.store.fail(job, "NO_PICTURE")
        except Exception:
            log.error("разбор %s, попытка %d\n%s", task["asset"], task["attempts"], traceback.format_exc())
            if last:
                self.store.fail(job, "SHOTS_FAILED")
            raise
        return None

    async def handle_shots(self, job, token: str) -> None:
        last = job.attemptsMade + 1 >= (job.opts.get("attempts") or 1)
        try:
            describe = await asyncio.to_thread(self.work_shots, job.data["jobId"], last)
        except Stopping:
            await job.moveToDelayed(int(time.time() * 1000) + 1000, token)
            raise DelayedError()
        if describe and self.describe:
            try:
                await self.describe.add(DESCRIBE, {"jobId": describe}, {"jobId": describe, "attempts": 3, "backoff": {"type": "exponential", "delay": 5000}, "removeOnComplete": True, "removeOnFail": True})
            except Exception as e:  # noqa: BLE001  # подберёт сверка api
                log.warning("описания %s ждут сверки: %s", describe, e)

    async def handle_embed(self, job, _token: str):
        v = await asyncio.to_thread(self.embedder, [str(job.data["text"])[:500]], "query")
        return [round(float(x), 5) for x in v[0]]

    async def sweep(self) -> None:
        while True:
            more = False
            try:
                more = await asyncio.to_thread(Sweeper(self.store, None if "search" in self.prepare else self.embedder).once)
            except Exception as e:  # noqa: BLE001
                log.error("поиск: %s", e)
            await asyncio.sleep(0.01 if more else 2)

    def tell(self) -> None:
        self.store.alive(sorted(set(self.makers) - set(self.prepare)))
        self.store.alive(["shots"], "shots")
        if self.embedder and "search" not in self.prepare:
            self.store.alive(["query"], "search")

    async def alive(self) -> None:
        """Сайт показывает кнопки по этой отметке: воркера нет, значит и кнопка честно говорит, что сервис не работает."""
        while True:
            try:
                await asyncio.to_thread(self.tell)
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
                    await asyncio.to_thread(self.tell)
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
        others = [Worker(SHOTS, self.handle_shots, {"connection": self.redis_url, "concurrency": 1, "maxStalledCount": MAX_STARTS, "lockDuration": 60_000})]
        if self.embedder:
            others.append(Worker(EMBED, self.handle_embed, {"connection": self.redis_url, "concurrency": 2}))
        self.describe = Queue(DESCRIBE, {"connection": self.redis_url})
        for w in (worker, *others):
            w.on("error", lambda e, *_: log.error("очередь: %s", e))
        sweep = asyncio.create_task(self.sweep())
        beat = asyncio.create_task(self.alive())
        log.info("worker-ai запущен, умеет: %s", ", ".join(sorted(self.makers)) or "ничего, проверьте настройки")
        ready = asyncio.create_task(self.get_ready())
        await end.wait()
        self.stopping.set()
        beat.cancel()
        ready.cancel()
        sweep.cancel()
        await asyncio.gather(*(w.close() for w in (worker, *others, self.describe)))
        await asyncio.gather(beat, ready, sweep, return_exceptions=True)
        await asyncio.to_thread(self.store.asleep)


__all__ = ["SpeechWorker", "providers"]


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    c = Config.load()
    # Ключи остаются в настройках: программы, которые мы запускаем, и библиотеки их в окружении не увидят.
    for k in ("ELEVENLABS_API_KEY", "S3_SECRET_ACCESS_KEY", "DATABASE_URL"):
        os.environ.pop(k, None)
    asyncio.run(SpeechWorker(Store(c), providers(c), c.redis, preparations(c), c.faces, Embedder(c.models) if c.search else None).run())
