"""Поиск по смыслу (AI-07): multilingual-e5-small на процессоре. Фразы нарезаются из расшифровок, вектора дописываются сами."""

import json
import logging
import re
import threading
from pathlib import Path

import numpy as np

log = logging.getLogger("worker-ai")
TICKS = 240_000
PHRASES_VERSION = 1


def phrases(words: list[list], pause: float = 0.7, limit: int = 220) -> list[dict]:
    """Фраза: один человек, до точки или паузы. Слишком длинную режем по запятой или по слову."""
    out: list[dict] = []
    group: list[int] = []

    def flush() -> None:
        if group:
            first, last = words[group[0]], words[group[-1]]
            out.append({"from": first[0], "to": max(words[i][1] for i in group), "text": " ".join(words[i][2] for i in group), "speaker": first[3], "words": [group[0], last_index(group) + 1]})
            group.clear()

    last_index = lambda g: g[-1]  # noqa: E731
    for i, w in enumerate(words):
        if w[4]:
            continue
        if group:
            p = words[group[-1]]
            size = sum(len(words[k][2]) + 1 for k in group)
            ended = re.search(r"[.!?…][\"»”')\]]*$", p[2])
            if w[3] != p[3] or w[0] - p[1] > pause * TICKS or (ended and size > 12) or size > limit or (size > limit * 0.6 and p[2].endswith(",")):
                flush()
        group.append(i)
    flush()
    return out


class Embedder:
    def __init__(self, folder: Path, threads: int = 2):
        self.folder = folder
        self.threads = threads
        self.lock = threading.Lock()
        self.session = None

    def load(self) -> None:
        import onnxruntime as ort
        from tokenizers import Tokenizer

        with self.lock:
            if self.session:
                return
            o = ort.SessionOptions()
            o.intra_op_num_threads = self.threads
            self.tokenizer = Tokenizer.from_file(str(self.folder / "search-tokenizer.json"))
            self.tokenizer.enable_truncation(256)
            self.tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
            self.session = ort.InferenceSession(str(self.folder / "search.onnx"), o, providers=["CPUExecutionProvider"])
            self.inputs = {x.name for x in self.session.get_inputs()}

    def __call__(self, texts: list[str], kind: str) -> np.ndarray:
        """kind: query или passage, модель обучена различать вопрос и ответ."""
        self.load()
        enc = self.tokenizer.encode_batch([f"{kind}: {t}" for t in texts])
        ids = np.array([e.ids for e in enc], np.int64)
        mask = np.array([e.attention_mask for e in enc], np.int64)
        feed = {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)}
        hidden = self.session.run(None, {k: v for k, v in feed.items() if k in self.inputs})[0]
        v = (hidden * mask[..., None]).sum(1) / mask.sum(1, keepdims=True)
        return v / np.linalg.norm(v, axis=1, keepdims=True)


class Sweeper:
    """
    Сама находит, чего не хватает: у новой расшифровки фраз, у фраз и описаний векторов.
    Очередь для этого не нужна: упали на середине, следующий проход доделает.
    """

    def __init__(self, store, embedder: Embedder | None):
        self.store = store
        self.embedder = embedder

    def once(self) -> bool:
        return self.cut() | (self.embed() if self.embedder else False)

    def cut(self) -> bool:
        rows = self.store.query(
            """SELECT t.id, t.asset_id, t.storage_key FROM transcripts t LEFT JOIN media_analysis m ON m.asset_id = t.asset_id AND m.step = 'phrases'
               WHERE m.asset_id IS NULL OR m.source IS DISTINCT FROM t.id OR m.version <> %s LIMIT 8""", PHRASES_VERSION)
        for r in rows:
            try:
                words = json.loads(self.store.read(r["storage_key"]))["words"]
            except Exception as e:  # noqa: BLE001
                log.error("фразы %s: %s", r["asset_id"], e)
                words = []
            self.store.phrases(r["asset_id"], r["id"], phrases(words), PHRASES_VERSION)
        return bool(rows)

    def embed(self) -> bool:
        rows = self.store.query("SELECT id, text FROM media_segments WHERE vector IS NULL AND text <> '' ORDER BY length(text) LIMIT 32")
        if rows:
            v = self.embedder([r["text"] for r in rows], "passage")
            self.store.vectors([(r["id"], r["text"], x) for r, x in zip(rows, v)])
        return bool(rows)
