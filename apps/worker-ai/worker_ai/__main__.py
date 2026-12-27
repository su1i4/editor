"""python3 -m worker_ai [файл .env]. На сервере переменные даёт Docker, у себя их читают из apps/api/.env."""

import os
import sys
from pathlib import Path

from .worker import main

for name in sys.argv[1:]:
    for line in Path(name).read_text().splitlines():
        key, eq, value = line.partition("=")
        if eq and not key.lstrip().startswith("#"):
            os.environ.setdefault(key.strip(), value.strip())
main()
