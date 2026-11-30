# Лаунчер «Ламповый» (Minecraft 26.2 + Fabric)

Две части:
- `launcher/` — программа-лаунчер (Electron): ник, кнопка «Играть», моды вкл/выкл, онлайн сервера.
- `mod/` — мод для игры: в главном меню вместо «Одиночная игра» появляется «Играть на сервер».

## 1. Настрой под себя
Открой `launcher/config.js` и впиши `serverAddress` (адрес твоего сервера), название, ссылки VK и сайта.

## 2. Собери мод (нужен JDK 25)
```
cd mod
gradle wrapper --gradle-version 9.5.1     # один раз, если стоит Gradle
./gradlew build                           # на Windows: gradlew.bat build
```
Готовый файл: `mod/build/libs/lampovy-menu-1.0.0.jar`.
Скопируй его в `launcher/bundled-mods/` и назови **lampovy-menu.jar**.

Если Gradle нет: сгенерируй пустой проект на https://fabricmc.net/develop/template (Minecraft 26.2),
в нём будет gradlew. Затем скопируй в него папку `src/` из `mod/`.

## 3. Запусти лаунчер (нужен Node.js)
```
cd launcher
npm install
npm start          # запустить для проверки
npm run build      # собрать установщик .exe (папка dist/)
```
Первый запуск «Играть» скачивает Java, Minecraft 26.2, Fabric и моды — это несколько минут.
Игра хранится в `%APPDATA%\.lampovy` (папка игры — кнопка внизу слева в лаунчере).

## Как добавлять моды
Правь `launcher/mods-catalog.json`:
- с Modrinth: `"source": { "modrinth": "slug-мода" }` (берётся последняя версия под 26.2)
- свой jar: положи в `bundled-mods/` и укажи `"source": { "bundled": "имя.jar" }`
- прямая ссылка: `"source": { "url": "https://...", "sha1": "..." }`

`"required": true` — мод нельзя выключить; `"default": false` — по умолчанию выключен.
Чтобы менять моды без пересборки лаунчера, выложи этот файл на сайт и укажи ссылку в `catalogUrl`.

## Важно про ник
Ник в лаунчере задаётся игроком сам (офлайн-режим), поэтому на сервере должно быть
`online-mode=false` в `server.properties`. Без этого сервер не пустит игроков.

Фон: положи картинку в `launcher/renderer/assets/bg.jpg`.
