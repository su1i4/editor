# Модели

| Файл | Что делает | Откуда | Лицензия |
|---|---|---|---|
| `faces.onnx` | Находит лица (MK-08) | YuNet 2023mar, OpenCV Zoo | MIT, © 2020 Shiqi Yu |
| `person.onnx` | Отделяет человека от фона (MK-10) | MODNet, сборка Xenova/modnet | Apache 2.0, © ZHKKKe |

Скрипт `scripts/vision.mjs` перед сборкой кладёт их в `public/vision` вместе с файлами onnxruntime-web.
Считает всё браузер человека: ролики на чужие серверы не уходят.
