/**
 * IPK-NB · Збереження ІПК на Google Диск.
 *
 * Сайт ІПК надсилає сюди файл нової консультації. Скрипт:
 *   1) кладе оригінал (DOC/DOCX/RTF) у папку «ІПК база» з назвою 2026-12-04_IPK_6919_id2494999.doc;
 *      для RTF додатково зберігає копію у форматі DOCX;
 *   2) витягає текст (через тимчасове перетворення на Google Документ) і зберігає TXT;
 *   3) повертає сайту текст та ID файлів — ІПК одразу з'являється в пошуку.
 *
 * Налаштування (один раз):
 *   • Служби (Services, «+» ліворуч) → Drive API → Add.
 *   • Налаштування проєкту → Script properties: SECRET = <значення від адміністратора сайту>.
 *   • Deploy → New deployment → Web app: Execute as «Me», Who has access «Anyone» → Deploy.
 */
const FOLDER_ID = '1dPw1CgnDIJBsqMbGN4EGfpyF4VRDOgOI'; // «ІПК база»
const MIME = {
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  rtf: 'application/rtf',
  pdf: 'application/pdf',
};

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const secret = PropertiesService.getScriptProperties().getProperty('SECRET');
    if (!secret || req.secret !== secret) return out_({ error: 'Немає доступу' });
    if (req.action === 'save') return out_(saveIpk_(req));
    if (req.action === 'ping') return out_({ ok: true, folder: DriveApp.getFolderById(FOLDER_ID).getName() });
    if (req.action === 'index') return out_(indexFolder_(req.token));
    return out_({ error: 'Невідома дія' });
  } catch (err) {
    return out_({ error: String(err && err.message || err) });
  }
}

function doGet() {
  return out_({ ok: true, service: 'IPK-NB Drive' });
}

function saveIpk_(req) {
  const base = String(req.base || '').replace(/[^\w.-]/g, '');
  const ext = String(req.ext || 'doc').toLowerCase();
  if (!/^\d{4}-\d{2}-\d{2}_IPK_\w+_id\d+$/.test(base) || !MIME[ext]) throw new Error('Некоректна назва файлу');

  const folder = DriveApp.getFolderById(FOLDER_ID);
  const bytes = Utilities.base64Decode(req.fileBase64);
  const original = Utilities.newBlob(bytes, MIME[ext], base + '.' + ext);

  // 1. Оригінал (повторно не створюємо, якщо файл з такою назвою вже є)
  const origFile = existing_(folder, base + '.' + ext) || folder.createFile(original);

  // 2. Текст через тимчасовий Google Документ
  const tmp = Drive.Files.create(
    { name: 'tmp_' + base, mimeType: MimeType.GOOGLE_DOCS },
    Utilities.newBlob(bytes, MIME[ext], base + '.' + ext),
  );
  let text, docxId = null;
  try {
    text = DocumentApp.openById(tmp.id).getBody().getText();
    if (ext === 'rtf') {
      const name = base + '.docx';
      const ex = existing_(folder, name);
      if (ex) docxId = ex.getId();
      else {
        const docx = UrlFetchApp.fetch('https://docs.google.com/document/d/' + tmp.id + '/export?format=docx', {
          headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
        }).getBlob().setName(name);
        docxId = folder.createFile(docx).getId();
      }
    }
  } finally {
    Drive.Files.remove(tmp.id);
  }
  text = String(text || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('Не вдалося витягти текст');

  // 3. TXT-копія
  const txtName = base + '.txt';
  const txtFile = existing_(folder, txtName) ||
    folder.createFile(Utilities.newBlob('﻿' + (req.header ? req.header + '\n\n' : '') + text + '\n', 'text/plain', txtName));

  return {
    ok: true,
    drive_id: docxId && ext === 'rtf' ? docxId : origFile.getId(),
    original_id: origFile.getId(),
    txt_drive_id: txtFile.getId(),
    text: text,
  };
}

/**
 * Список файлів ІПК у папці «ІПК база» разом з підпапками (порціями) —
 * щоб сайт мав прямі посилання на оригінали. token — стан обходу з попереднього виклику.
 */
function indexFolder_(token) {
  const started = Date.now();
  const st = token ? JSON.parse(token) : { queue: [FOLDER_ID], files: null };
  const items = [];
  while (st.queue.length && Date.now() - started < 240000 && items.length < 5000) {
    const folderId = st.queue[0];
    if (!st.files) {
      const subs = DriveApp.getFolderById(folderId).getFolders();
      while (subs.hasNext()) st.queue.push(subs.next().getId());
    }
    const it = st.files ? DriveApp.continueFileIterator(st.files) : DriveApp.getFolderById(folderId).getFiles();
    while (it.hasNext() && Date.now() - started < 240000 && items.length < 5000) {
      const f = it.next();
      const name = f.getName();
      if (/_id\d+(?: \(\d+\))?\.(docx|doc|rtf|txt|pdf)$/i.test(name)) items.push([name, f.getId(), f.getSize()]);
    }
    if (it.hasNext()) { st.files = it.getContinuationToken(); break; }
    st.files = null;
    st.queue.shift();
  }
  return { items: items, token: st.queue.length ? JSON.stringify(st) : null };
}

function existing_(folder, name) {
  const it = folder.getFilesByName(name);
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed() && f.getSize() > 0) return f;
  }
  return null;
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Перевірка налаштувань: запустіть вручну в редакторі — має вивести назву папки «ІПК база». */
function testSetup() {
  Logger.log('Папка: ' + DriveApp.getFolderById(FOLDER_ID).getName());
  Logger.log('Drive API: ' + (typeof Drive !== 'undefined' ? 'увімкнено' : 'НЕ увімкнено — Services → Drive API'));
  Logger.log('SECRET: ' + (PropertiesService.getScriptProperties().getProperty('SECRET') ? 'задано' : 'НЕ задано'));
}
