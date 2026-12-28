"""База и хранилище. Правда о задаче лежит в PostgreSQL, Redis только раздаёт работу."""

import json
from dataclasses import dataclass
from pathlib import Path

import boto3
import psycopg
from botocore.config import Config as Boto
from psycopg.rows import dict_row

from .config import Config

MAX_STARTS = 4


@dataclass
class Task:
    job: str
    asset: str
    workspace: str
    language: str
    provider: str
    speakers: bool
    key: str
    attempts: int


class Gone(Exception):
    """Задачу отменили или файл удалили."""


class Store:
    def __init__(self, c: Config):
        self.c = c
        self.s3 = boto3.client(
            "s3", endpoint_url=c.endpoint, region_name=c.region, aws_access_key_id=c.access_key, aws_secret_access_key=c.secret_key,
            config=Boto(s3={"addressing_style": "path"}, retries={"max_attempts": 4, "mode": "standard"}, request_checksum_calculation="when_required", response_checksum_validation="when_required"),
        )

    def query(self, sql: str, *args) -> list[dict]:
        with psycopg.connect(self.c.database, row_factory=dict_row, connect_timeout=10) as db:
            cur = db.execute(sql, args)
            return cur.fetchall() if cur.description else []

    def claim(self, job: str) -> Task | None:
        """Повторная доставка готовой или отменённой задачи ничего не делает."""
        rows = self.query(
            """UPDATE jobs j SET status = 'running', attempts = attempts + 1, progress = 0, updated_at = now()
               FROM assets a WHERE j.id = %s AND j.type = 'speech' AND j.status IN ('queued', 'running') AND a.id = j.ref_id
               RETURNING a.id AS asset, a.workspace_id AS workspace, j.input, j.attempts""", job)
        if not rows:
            return None
        r = rows[0]
        prefix = f"assets/{r['workspace']}/{r['asset']}/"
        # Прокси меньше оригинала в разы, а звук в нём тот же и с тем же нулём времени.
        best = self.query(
            "SELECT storage_key FROM asset_derivatives WHERE asset_id = %s AND kind IN ('proxy', 'mezzanine') ORDER BY kind = 'proxy' DESC LIMIT 1", r["asset"])
        return Task(job, str(r["asset"]), str(r["workspace"]), r["input"]["language"], r["input"]["provider"], bool(r["input"]["speakers"]),
                    best[0]["storage_key"] if best else f"{prefix}original", r["attempts"])

    def download(self, key: str, target: Path) -> Path:
        self.s3.download_file(self.c.bucket, key, str(target))
        return target

    def beat(self, job: str, progress: float) -> None:
        if not self.query("UPDATE jobs SET progress = %s, updated_at = now() WHERE id = %s AND status = 'running' RETURNING id", progress, job):
            raise Gone()

    def done(self, t: Task, data: dict) -> None:
        body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
        # Новая расшифровка ложится рядом: пока её пишут, сайт читает прежнюю.
        key = f"assets/{t.workspace}/{t.asset}/speech-{t.job}.json"
        self.s3.put_object(Bucket=self.c.bucket, Key=key, Body=body, ContentType="application/json")
        with psycopg.connect(self.c.database, row_factory=dict_row, connect_timeout=10) as db:
            if not db.execute("SELECT 1 FROM jobs WHERE id = %s AND status = 'running' FOR UPDATE", (t.job,)).fetchone() or not db.execute("SELECT 1 FROM assets WHERE id = %s", (t.asset,)).fetchone():
                raise Gone()
            old = db.execute("SELECT storage_key FROM transcripts WHERE asset_id = %s FOR UPDATE", (t.asset,)).fetchone()
            db.execute(
                """INSERT INTO transcripts (id, asset_id, language, model, storage_key, size, duration, words, speakers)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                   ON CONFLICT (asset_id) DO UPDATE SET id = excluded.id, language = excluded.language, model = excluded.model, storage_key = excluded.storage_key, size = excluded.size,
                     duration = excluded.duration, words = excluded.words, speakers = excluded.speakers, created_at = now()""",
                (t.job, t.asset, data["language"], data["model"], key, len(body), data["duration"], len(data["words"]), data["speakers"]))
            db.execute("UPDATE jobs SET status = 'done', progress = 1, finished_at = now(), updated_at = now() WHERE id = %s", (t.job,))
        if old and old["storage_key"] != key:
            self.s3.delete_object(Bucket=self.c.bucket, Key=old["storage_key"])

    def drop(self, t: Task) -> None:
        self.s3.delete_object(Bucket=self.c.bucket, Key=f"assets/{t.workspace}/{t.asset}/speech-{t.job}.json")

    def fail(self, job: str, code: str) -> None:
        self.query("UPDATE jobs SET status = 'failed', error_code = %s, finished_at = now(), updated_at = now() WHERE id = %s AND status IN ('queued', 'running')", code, job)

    def alive(self, can: list[str], name: str = "speech") -> None:
        self.query("INSERT INTO ai_services (name, can) VALUES (%s, %s) ON CONFLICT (name) DO UPDATE SET can = excluded.can, seen_at = now()", name, can)

    def asleep(self) -> None:
        self.query("DELETE FROM ai_services WHERE name IN ('speech', 'shots', 'search')")

    # ---------- разбор ----------

    def read(self, key: str) -> bytes:
        return self.s3.get_object(Bucket=self.c.bucket, Key=key)["Body"].read()

    def claim_shots(self, job: str) -> dict | None:
        rows = self.query(
            """UPDATE jobs j SET status = 'running', attempts = attempts + 1, progress = 0, updated_at = now()
               FROM assets a WHERE j.id = %s AND j.type = 'shots' AND j.status IN ('queued', 'running') AND a.id = j.ref_id
               RETURNING a.id AS asset, a.workspace_id AS workspace, a.kind, j.input, j.attempts, j.project_id, j.created_by""", job)
        if not rows:
            return None
        r = rows[0]
        best = self.query("SELECT storage_key FROM asset_derivatives WHERE asset_id = %s AND kind IN ('proxy', 'mezzanine') ORDER BY kind = 'proxy' DESC LIMIT 1", r["asset"])
        speech = self.query("SELECT storage_key FROM transcripts WHERE asset_id = %s", r["asset"])
        prefix = f"assets/{r['workspace']}/{r['asset']}/"
        return {**r, "prefix": prefix, "key": best[0]["storage_key"] if best else f"{prefix}original", "transcript": speech[0]["storage_key"] if speech else None}

    def put(self, key: str, path: Path, mime: str) -> None:
        self.s3.upload_file(str(path), self.c.bucket, key, ExtraArgs={"ContentType": mime})

    def shots_done(self, job: str, task: dict, shots: list, spans: list, version: int, sound: dict | None) -> str | None:
        """Всё одной записью. Возвращает задачу на описания, если её просили."""
        rows = [(task["asset"], "shot", n, round(s.start * 240_000), round(s.end * 240_000), s.quality, json.dumps(s.meta), version) for n, s in enumerate(shots)]
        rows += [(task["asset"], "sound", n, round(a * 240_000), round(b * 240_000), None, json.dumps({"kind": k, "db": db}), version) for n, (a, b, k, db) in enumerate(spans)]
        key = f"{task['prefix']}sound.json"
        if sound:
            self.s3.put_object(Bucket=self.c.bucket, Key=key, Body=json.dumps(sound, separators=(",", ":")).encode(), ContentType="application/json")
        with psycopg.connect(self.c.database, row_factory=dict_row, connect_timeout=10) as db:
            if not db.execute("SELECT 1 FROM jobs WHERE id = %s AND status = 'running' FOR UPDATE", (job,)).fetchone():
                raise Gone()
            db.execute("DELETE FROM media_segments WHERE asset_id = %s AND kind IN ('shot', 'sound')", (task["asset"],))
            db.execute("DELETE FROM media_analysis WHERE asset_id = %s AND step = 'described'", (task["asset"],))
            with db.cursor() as cur:
                cur.executemany("INSERT INTO media_segments (id, asset_id, kind, number, start_tick, end_tick, quality, meta, version) VALUES (gen_random_uuid(), %s, %s, %s, %s, %s, %s, %s, %s)", rows)
            db.execute("INSERT INTO media_analysis (asset_id, step, version) VALUES (%s, 'shots', %s) ON CONFLICT (asset_id, step) DO UPDATE SET version = excluded.version, created_at = now()", (task["asset"], version))
            if sound:
                db.execute("INSERT INTO asset_derivatives (asset_id, kind, storage_key, size, meta) VALUES (%s, 'sound', %s, 0, %s) ON CONFLICT (asset_id, kind) DO UPDATE SET meta = excluded.meta",
                           (task["asset"], key, json.dumps({"lufs": sound["lufs"], "peak": sound["peak"]})))
            db.execute("UPDATE jobs SET status = 'done', progress = 1, finished_at = now(), updated_at = now() WHERE id = %s", (job,))
            if not shots or not (task["input"] or {}).get("describe"):
                return None
            # paid: за какую задачу зарезервированы кредиты.
            r = db.execute("INSERT INTO jobs (id, type, workspace_id, ref_id, status, project_id, created_by, input) VALUES (gen_random_uuid(), 'describe', %s, %s, 'queued', %s, %s, %s) ON CONFLICT DO NOTHING RETURNING id",
                           (task["workspace"], task["asset"], task["project_id"], task["created_by"], json.dumps({"paid": job}))).fetchone()
            return str(r["id"]) if r else None

    def phrases(self, asset, transcript, rows: list[dict], version: int) -> None:
        with psycopg.connect(self.c.database, connect_timeout=10) as db:
            if not db.execute("SELECT 1 FROM transcripts WHERE id = %s FOR UPDATE", (transcript,)).fetchone():
                return
            db.execute("DELETE FROM media_segments WHERE asset_id = %s AND kind = 'phrase'", (asset,))
            with db.cursor() as cur:
                cur.executemany("INSERT INTO media_segments (id, asset_id, kind, number, start_tick, end_tick, text, meta, version) VALUES (gen_random_uuid(), %s, 'phrase', %s, %s, %s, %s, %s, %s)",
                                [(asset, n, p["from"], p["to"], p["text"], json.dumps({"speaker": p["speaker"], "words": p["words"]}), version) for n, p in enumerate(rows)])
            db.execute("INSERT INTO media_analysis (asset_id, step, version, source) VALUES (%s, 'phrases', %s, %s) ON CONFLICT (asset_id, step) DO UPDATE SET version = excluded.version, source = excluded.source, created_at = now()", (asset, version, transcript))

    def vectors(self, rows: list) -> None:
        with psycopg.connect(self.c.database, connect_timeout=10) as db, db.cursor() as cur:
            # Текст могли сменить, пока считали: чужой вектор не ставим.
            cur.executemany("UPDATE media_segments SET vector = %s::vector WHERE id = %s AND text = %s", [("[" + ",".join(f"{x:.5f}" for x in v) + "]", i, t) for i, t, v in rows])

    def give_back(self, job: str) -> None:
        """Остановка сервера не вина файла: попытка не тратится."""
        self.query("UPDATE jobs SET status = 'queued', attempts = greatest(0, attempts - 1), updated_at = now() WHERE id = %s AND status = 'running'", job)
