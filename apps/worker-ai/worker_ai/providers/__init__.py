"""Кто умеет расшифровывать. Поставщик меняется настройкой, остальной код о нём не знает."""

from dataclasses import dataclass
from typing import Callable, Protocol

from ..audio import Audio
from ..transcript import Transcript


class Refused(Exception):
    """Причина, которую повтор не исправит. code увидит человек, тексты лежат на сайте в speech.errors."""

    def __init__(self, code: str, message: str = ""):
        super().__init__(message or code)
        self.code = code


@dataclass
class Request:
    audio: Audio
    # ru, ky, en или auto
    language: str
    speakers: bool
    # Доля сделанного, 0..1. Заодно проверяет отмену: может бросить исключение.
    step: Callable[[float], None]


class SpeechProvider(Protocol):
    name: str

    def transcribe(self, r: Request) -> Transcript: ...
