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

    def alive(self, can: list[str]) -> None:
        self.query("INSERT INTO ai_services (name, can) VALUES ('speech', %s) ON CONFLICT (name) DO UPDATE SET can = excluded.can, seen_at = now()", can)

    def asleep(self) -> None:
        self.query("DELETE FROM ai_services WHERE name = 'speech'")

    def give_back(self, job: str) -> None:
        """Остановка сервера не вина файла: попытка не тратится."""
        self.query("UPDATE jobs SET status = 'queued', attempts = greatest(0, attempts - 1), updated_at = now() WHERE id = %s AND status = 'running'", job)
