# Новогодняя ёлка (Telegram Mini App)

Мини-приложение: создаёшь свою ёлку, делишься ссылкой, друзья вешают шарики (фото/рисунок/текст) в выбранное место.

## Запуск локально

Нужен Node.js 22+.

```bash
npm install
npm start
```

Открой `http://localhost:3000`.

По умолчанию данные хранятся в локальном файле `data.sqlite` (рядом с проектом).

## Переменные окружения

- `PORT` — порт сервера (по умолчанию `3000`)
- `TURSO_DATABASE_URL` — URL базы Turso (например `libsql://...turso.io`). Если не задан, используется локальный `file:./data.sqlite`
- `TURSO_AUTH_TOKEN` — токен Turso (нужен для удалённой базы)

## Деплой на Render + Turso (чтобы данные не пропадали)

1. Задеплой репозиторий на Render как Web Service.
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Env: `NODE_VERSION=22`

2. Создай базу в Turso (https://turso.tech):
   - установи CLI и залогинься (`turso auth login`)
   - `turso db create tg-newyear-tree`
   - `turso db show tg-newyear-tree --url` → это `TURSO_DATABASE_URL`
   - `turso db tokens create tg-newyear-tree` → это `TURSO_AUTH_TOKEN`

3. В Render → Environment добавь:
   - `TURSO_DATABASE_URL`
   - `TURSO_AUTH_TOKEN`

4. Сделай redeploy. Данные будут сохраняться в Turso.

## Telegram

Ссылку на приложение укажи в BotFather (Mini App URL). 
Ссылка на конкретную ёлку: `https://t.me/<bot>/<app>?startapp=<treeId>` (поддерживается `start_param`).
