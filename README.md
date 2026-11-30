# CMLauncher

Лаунчер Minecraft 26.2 + Fabric для сервера: ник, кнопка «Играть», вкл/выкл модов, онлайн сервера, каталог модов Modrinth и CurseForge.

## Требования
- Windows
- Node.js (LTS)

## Сборка
1. Установи зависимости:

npm install

2. Проверь лаунчер без сборки:

npm start

3. Собери установщик:

npm run build

Готовый файл появится в папке `dist\`: `CMLauncher Setup <версия>.exe`.

## Перед сборкой
- В `config.js` укажи `serverAddress`, `serverName` и ссылки.
- Папка `bundled-mods/` должна лежать рядом с `package.json`, иначе сборка упадёт. Туда кладутся `.jar`-файлы модов, которых нет на Modrinth. Обязательный мод `CML-menu.jar` тоже должен быть там.
- В `mods-catalog.json` укажи моды сборки.

## Обновления лаунчера
В `config.js` укажи адрес последнего релиза на GitHub:
```js
updateUrl: 'https://api.github.com/repos/1matde1/CMLAUNCHER/releases/latest',
```
Чтобы выпустить версию: поменяй `version` в `package.json`, собери установщик, создай релиз с тегом `v<версия>` и прикрепи exe. Тег должен совпадать с версией.

## Ник и сервер
Ник задаётся в лаунчере, авторизации нет. На сервере в `server.properties` должно быть `online-mode=false`.
