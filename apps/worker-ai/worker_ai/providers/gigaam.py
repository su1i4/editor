"""Своя модель: GigaAM Multilingual v2, 21 язык, MIT. Работает на процессоре, звук с сервера не уходит."""

import json
import threading
from pathlib import Path

import numpy as np

from ..audio import RATE
from ..segments import chunks, speech_spans
from ..transcript import Transcript, Word, language_of, merge, stretch
from ..voices import VoicePrints, assign, group, windows
from . import Refused, Request

# Кыргызская речь мешается с русской в одной фразе, поэтому подсказываем модели оба языка.
TAGS = {"ru": "ru", "ky": "ky-ru", "en": "en", "auto": "auto"}
VAD_BLOCK = 600


class GigaAM:
    name = "gigaam"
    model = "GigaAM-Multilingual-v2"

    def __init__(self, folder: Path, threads: int):
        self.folder = folder
        self.threads = threads
        self.lock = threading.Lock()
        self.loaded: tuple | None = None

    def load(self) -> tuple:
        """Модель занимает около 5 ГБ и поднимается один раз, при первой задаче."""
        with self.lock:
            if self.loaded:
                return self.loaded
            import torch
            from gigaam.model import GigaAMDualASR
            from gigaam.vad_utils import GigaAMVAD
            from omegaconf import OmegaConf
            from safetensors.torch import load_file

            torch.set_num_threads(self.threads)
            strip = lambda w: {k.removeprefix("model."): v for k, v in w.items()}  # noqa: E731
            cfg = OmegaConf.create(json.loads((self.folder / "config.json").read_text())["cfg"])
            for head in ("raw", "e2e"):
                cfg.decodings[head].model_path = str(self.folder / f"{head}_tokenizer.model")
            asr = GigaAMDualASR(cfg)
            asr.load_state_dict(strip(load_file(self.folder / "model.safetensors")))
            vad = GigaAMVAD(json.loads((self.folder / "vad_config.json").read_text()))
            vad.load_state_dict(strip(load_file(self.folder / "vad.safetensors")))
            self.loaded = (asr.float().eval(), vad.float().eval(), VoicePrints(str(self.folder / "voices.onnx"), self.threads))
            return self.loaded

    def transcribe(self, r: Request) -> Transcript:
        import torch

        asr, vad, prints = self.load()
        total = r.audio.seconds
        r.step(0.01)
        probs = []
        # Модель голоса смотрит окнами по 10 секунд, поэтому по кускам выходит то же самое, что целиком.
        for at in np.arange(0, total, VAD_BLOCK):
            block = r.audio.read(at, at + VAD_BLOCK)
            if len(block) >= RATE // 20:
                probs.append(vad.speech_probs(torch.from_numpy(block)).numpy())
            r.step(0.01 + 0.04 * min(1, (at + VAD_BLOCK) / total))
        p = np.concatenate(probs) if probs else np.zeros(0)
        speech = speech_spans(p, vad.step_sec, total)
        if not speech:
            raise Refused("NO_SPEECH")

        words: list[Word] = []
        parts = chunks(speech, p, vad.step_sec, total)
        whole = sum(b - a for a, b in parts)
        done = 0.0
        share = 0.85 if r.speakers else 0.94
        for a, b in parts:
            with torch.inference_mode():
                wave = torch.from_numpy(r.audio.read(a, b))[None]
                length = torch.tensor([wave.shape[1]])
                encoded, size = asr.forward(wave, length, TAGS[r.language])
                heads = asr._decode(encoded, size, length, True)
            place = lambda x: [Word(w.text, w.start + a, min(b, w.end + a)) for w in x[0][1] or []]  # noqa: E731,B023
            words += merge(place(heads["e2e"]), place(heads["raw"]))
            done += b - a
            r.step(0.05 + share * done / whole)
        words = [w for w in words if any(c.isalnum() for c in w.text)]
        if not words:
            raise Refused("NO_SPEECH")
        words.sort(key=lambda w: w.start)
        stretch(words, speech)

        if r.speakers:
            spans = windows(speech, total)
            e = []
            for i in range(0, len(spans), 64):
                e.append(prints([r.audio.read(*s) for s in spans[i:i + 64]]))
                r.step(0.9 + 0.09 * (i + 64) / max(64, len(spans)) if i + 64 < len(spans) else 0.99)
            assign(words, spans, group(np.concatenate(e)))
        return Transcript(self.model, r.language if r.language != "auto" else language_of(words), words, speech)
