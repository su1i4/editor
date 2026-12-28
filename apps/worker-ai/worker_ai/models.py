"""Веса модели. Скачиваются один раз в общий том, версия и сумма каждого файла закреплены здесь."""

import hashlib
import logging
import shutil
from pathlib import Path

import httpx

log = logging.getLogger("worker-ai")
GIGAAM = "https://huggingface.co/ai-sage/GigaAM-Multilingual-v2/resolve/c21483b5e185ff32f6fb2e2c801f92f4e7fbfee8/"
VOICES = "https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/7829dca2f727a909e19d85983779c16db91a8f98/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx"
SEARCH = "https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/"
FILES = {
    "config.json": (f"{GIGAAM}config.json", "a5d0b02874ba2956558a43a230b74faa71ae4dc491c26b68caf4f6c3cc862dda"),
    "vad_config.json": (f"{GIGAAM}vad_config.json", "a2668614c2e0f8385115b6676c10c4cc02eb105bec4b4982582c56838c4b1141"),
    "e2e_tokenizer.model": (f"{GIGAAM}e2e_tokenizer.model", "3b049685e51a893350452f31613b47f4bd7640857f53facdf32266de82df3c0a"),
    "raw_tokenizer.model": (f"{GIGAAM}raw_tokenizer.model", "c51fe228b747218891e3facdaeda12957065f4238452c377f38f76d3c2d4c423"),
    "vad.safetensors": (f"{GIGAAM}vad.safetensors", "fd8dfeba717992416d7f76689977c4ae9e9cc99737c1853ed625355b9f2bf692"),
    "model.safetensors": (f"{GIGAAM}model.safetensors", "1ea6b24faa308791b02e6916450a63b2a2ff401a7d890e08deaf34fc2acfe869"),
    "voices.onnx": (VOICES, "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b"),
}
#: Поиск по смыслу: multilingual-e5-small (MIT), 135 МБ.
SEARCH_FILES = {
    "search.onnx": (f"{SEARCH}onnx/model_quantized.onnx", "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"),
    "search-tokenizer.json": (f"{SEARCH}tokenizer.json", "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"),
}


def digest(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(1 << 22):
            h.update(block)
    return h.hexdigest()


def ready(folder: Path) -> bool:
    return all((folder / name).is_file() and (folder / f"{name}.ok").is_file() for name in FILES)


def fetch(folder: Path, files: dict = FILES) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    for name, (url, want) in files.items():
        target, seal = folder / name, folder / f"{name}.ok"
        if target.is_file() and seal.is_file():
            continue
        if not target.is_file() or digest(target) != want:
            part = folder / f"{name}.part"
            log.info("скачиваю %s", name)
            with httpx.stream("GET", url, follow_redirects=True, timeout=60) as r:
                r.raise_for_status()
                need = int(r.headers.get("content-length") or 0)
                if shutil.disk_usage(folder).free < need + (1 << 28):
                    raise RuntimeError(f"Не хватает места под модель: нужно {need >> 20} МБ в {folder}")
                with part.open("wb") as f:
                    for block in r.iter_bytes(1 << 20):
                        f.write(block)
            got = digest(part)
            if got != want:
                part.unlink()
                raise RuntimeError(f"{name}: сумма не сошлась, ждали {want}, пришло {got}")
            part.replace(target)
        seal.touch()
    return folder
