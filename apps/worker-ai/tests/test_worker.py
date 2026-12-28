import asyncio

from worker_ai import worker


class Db:
    def __init__(self):
        self.seen = []

    def alive(self, can, name="speech"):
        if name == "speech":
            self.seen.append(can)


def test_not_offered_until_ready(monkeypatch):
    """Пока веса не скачались, сайт кнопку этого поставщика не показывает. Обрыв сети не роняет воркер."""
    tries = []

    def fetch():
        tries.append(1)
        if len(tries) < 3:
            raise RuntimeError("нет сети")

    real = asyncio.sleep
    monkeypatch.setattr(worker.asyncio, "sleep", lambda s: real(0))
    db = Db()
    w = worker.SpeechWorker(db, {"own": None, "scribe": None}, "", {"own": fetch})

    async def go():
        beat = asyncio.create_task(w.alive())
        while not db.seen:
            await real(0.01)
        assert db.seen[0] == ["scribe"]
        await w.get_ready()
        assert db.seen[-1] == ["own", "scribe"]
        beat.cancel()

    asyncio.run(go())
    assert len(tries) == 3
