-- Схема бази ІПК (Cloudflare D1 / SQLite)
CREATE TABLE IF NOT EXISTS ipk (
  id            INTEGER PRIMARY KEY,      -- ID документа в реєстрі ДПС
  number        TEXT NOT NULL,            -- «6904/ІПК/99-00-24-03-03 ІПК»
  num_int       INTEGER,                  -- перше число номера, для сортування
  reg_date      TEXT NOT NULL,            -- YYYY-MM-DD, дата реєстрації ІПК
  authority     TEXT,                     -- орган, що видав ІПК
  status        TEXT,                     -- «Діючий» / «Анульовано …»
  court_case    TEXT,                     -- номер судової справи (за наявності)
  topics        TEXT,                     -- JSON: [{"id":100249,"name":"…"}]
  drive_id      TEXT,                     -- ID оригіналу на Google Диску
  drive_url     TEXT,                     -- пряме посилання на оригінал
  txt_drive_id  TEXT,                     -- ID TXT-копії на Диску
  source_url    TEXT,                     -- посилання на джерело в реєстрі ДПС
  text_gz       BLOB,                     -- повний текст, gzip
  text_len      INTEGER,
  added_at      TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ipk_date ON ipk(reg_date DESC, num_int DESC);
CREATE INDEX IF NOT EXISTS ipk_auth ON ipk(authority, reg_date DESC);

CREATE TABLE IF NOT EXISTS topic (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ipk_topic (
  ipk_id   INTEGER NOT NULL,
  topic_id INTEGER NOT NULL,
  PRIMARY KEY (topic_id, ipk_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ipk_topic_ipk ON ipk_topic(ipk_id);

-- Повнотекстовий індекс: нормалізований текст (нижній регістр, без апострофів, ґ→г).
-- Сам текст зберігається стиснутим у ipk.text_gz, тому індекс без власної копії тексту.
CREATE VIRTUAL TABLE IF NOT EXISTS ipk_fts USING fts5(
  meta, body,
  content = '',
  contentless_delete = 1,
  tokenize = 'unicode61 remove_diacritics 0'
);

CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT
);
