import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Config:
    database: str
    redis: str
    endpoint: str
    region: str
    bucket: str
    access_key: str
    secret_key: str
    models: Path
    threads: int
    own: bool
    scribe_key: str
    search: bool
    faces: Path

    @staticmethod
    def load(env: dict[str, str] | None = None) -> "Config":
        e = dict(os.environ if env is None else env)
        missing = [k for k in ("DATABASE_URL", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY") if not e.get(k)]
        if missing:
            raise SystemExit(f"Не заданы переменные: {', '.join(missing)}")
        return Config(
            database=e["DATABASE_URL"], redis=e.get("REDIS_URL", "redis://localhost:6379"),
            endpoint=e["S3_ENDPOINT"], region=e.get("S3_REGION", "auto"), bucket=e["S3_BUCKET"], access_key=e["S3_ACCESS_KEY_ID"], secret_key=e["S3_SECRET_ACCESS_KEY"],
            models=Path(e.get("AI_MODELS", "~/.cache/editor-models")).expanduser(), threads=max(1, int(e.get("AI_THREADS") or min(4, os.cpu_count() or 1))),
            own=e.get("AI_SPEECH_OWN", "1") != "0", scribe_key=e.get("ELEVENLABS_API_KEY", "").strip(),
            search=e.get("AI_SEARCH", "1") != "0", faces=Path(e.get("AI_FACES") or Path(__file__).parents[2] / "web/models/faces.onnx"),
        )
