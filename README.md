# IPK-NB — пошук індивідуальних податкових консультацій

Внутрішній сайт пошуку ІПК з Єдиного реєстру ДПС: повнотекстовий пошук за словами та їх початками, фільтри
за датою, органом ДПС, категоріями (темами) і статусом, повний текст, завантаження TXT, посилання на оригінал на Google Диску.

## Як це влаштовано

| Частина | Де | Що робить |
|---|---|---|
| `public/` | Cloudflare Workers (статичні файли) | Інтерфейс сайту (дизайн прототипу IPK-NB) |
| `src/worker.js` | Cloudflare Worker | API: `/api/search`, `/api/meta`, `/api/ipk/:id`, `/api/ipk/:id.txt`, захищені `/api/admin/*` |
| База | Cloudflare D1 (SQLite + FTS5) | Метадані, стиснуті повні тексти, повнотекстовий індекс |
| Доступ | Cloudflare Access | Вхід лише для корпоративних адрес |
| Оригінали | Google Диск, папка «ІПК база» | Word + TXT; сайт дає пряме посилання на файл |

Пошук виконується на сервері, тому сторінка не завантажує базу цілком і працює швидко навіть на 100 тис. ІПК
(поточна база 2025–2026: 13 844 ІПК, ~125 МБ у D1, запит — 10–200 мс).

## Розгортання (один раз)

Потрібно: акаунт Cloudflare, Node.js 20+.

```bash
npm install
npx wrangler login
npx wrangler d1 create ipk-nb            # скопіюйте database_id у wrangler.toml
npx wrangler d1 execute ipk-nb --remote --file schema.sql
npx wrangler secret put ADMIN_TOKEN      # довгий випадковий рядок, зберегти в менеджері паролів
npx wrangler deploy
```

Завантаження бази (13 844 ІПК 2025–2026):

```bash
python3 scripts/prepare_data.py <папка з data-XXX.json.gz або consultations-fulltext.json> -o data/records.ndjson
SITE=https://<адреса сайту> ADMIN_TOKEN=<токен> node scripts/import.mjs data/records.ndjson --topics data/taxonomy.json
```

### Доступ лише для працівників (Cloudflare Access)

1. Cloudflare → Zero Trust → Access → Applications → **Add application → Self-hosted**.
2. Domain: адреса сайту (власний піддомен, напр. `ipk.nashabuhgalteria.com`, або `*.workers.dev`).
3. Policy **Allow**: Include → *Emails ending in* `@<домен компанії>` (або список адрес). Безкоштовно до 50 користувачів.
4. Для службових скриптів (імпорт, Apps Script): Access → Service Auth → **Create Service Token**,
   додайте до застосунку політику **Service Auth** з цим токеном і передавайте його як
   `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`. Шлях `/api/admin/*` додатково захищений `ADMIN_TOKEN`.

### Прямі посилання на оригінали

Близько половини записів бази прототипу не мають ID файлу на Диску. Скрипт `apps-script/link_drive_files.gs`
проходить папку «ІПК база», знаходить файли `…_id<ID>.doc/.docx/.rtf/.txt` і прописує посилання в базу.
Вставте його в новий проєкт Google Apps Script, задайте Script properties (`SITE`, `ADMIN_TOKEN`, токен Access) і запустіть
`linkDriveFiles`. Поки посилання немає, кнопка веде на пошук файлу на Диску за `id<ID>`.

## Додавання нових ІПК

`POST /api/admin/import` (заголовок `Authorization: Bearer <ADMIN_TOKEN>`), до 10 записів за запит:

```json
[{ "id": "2494225", "number": "6904/ІПК/99-00-04-01-03 ІПК", "registration_date": "2026-12-01",
   "authority": "ДПС України", "status": "Діючий", "court_case_number": null,
   "registry_topics": [{ "id": 100227, "name": "Екологічний податок" }],
   "text": "повний текст…", "drive_id": "<ID оригіналу>", "txt_drive_id": "<ID TXT>" }]
```

Повторне надсилання того самого ID оновлює запис (дублікатів не буде). `GET /api/admin/ids?from=2026-12-04` повертає
ID, які вже є в базі, щоб не завантажувати повторно.

**Спосіб щоденного оновлення ще не обрано.** Пошук у реєстрі ДПС захищений reCAPTCHA, тому сервер не може забирати нові ІПК
сам. Варіанти — у супровідному повідомленні.

## Ліміти Cloudflare

- D1 безкоштовно: 500 МБ на базу, 5 млн прочитаних рядків на добу — для 2025–2026 і внутрішнього користування достатньо.
  Повний архів 2017–2026 (~600 МБ+) потребуватиме Workers Paid ($5/міс, 10 ГБ на базу).
- Workers безкоштовно: 10 мс процесора на запит. Пошук укладається; якщо імпорт повертатиме помилки ліміту,
  зменште пакет: `BATCH=3 node scripts/import.mjs …` або перейдіть на Workers Paid.

## Локальний запуск

```bash
echo 'ADMIN_TOKEN="local-test-token"' > .dev.vars
npx wrangler d1 execute ipk-nb --local --file schema.sql
npx wrangler dev
SITE=http://127.0.0.1:8787 ADMIN_TOKEN=local-test-token node scripts/import.mjs data/records.ndjson --topics data/taxonomy.json
```
