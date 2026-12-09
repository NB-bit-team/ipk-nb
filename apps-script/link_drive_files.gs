/**
 * IPK-NB · Прив'язка ІПК до файлів на Google Диску.
 *
 * Проходить папку «ІПК база» (з підпапками), знаходить файли з назвою виду
 *   2026-12-01_IPK_6904_id2494225.docx / .doc / .rtf / .txt
 * і передає сайту пари «ID реєстру → ID файлу», щоб кнопка «Відкрити оригінал»
 * вела прямо на файл. Повторні копії «… (1).doc» нульового розміру пропускаються.
 *
 * Налаштування: Project Settings → Script properties:
 *   SITE                    https://ipk.ваш-домен
 *   ADMIN_TOKEN             той самий, що в Cloudflare (wrangler secret put ADMIN_TOKEN)
 *   CF_ACCESS_CLIENT_ID     (якщо сайт закритий Cloudflare Access) сервісний токен
 *   CF_ACCESS_CLIENT_SECRET
 *
 * Запуск: функція linkDriveFiles. Якщо файлів багато, скрипт зупиняється до ліміту 6 хв
 * і сам ставить продовження через 1 хвилину, поки не пройде всю папку.
 */
const ROOT_FOLDER_ID = '1dPw1CgnDIJBsqMbGN4EGfpyF4VRDOgOI';
const NAME_RE = /_id(\d+)(?: \(\d+\))?\.(docx|doc|rtf|txt)$/i;
const TIME_LIMIT_MS = 5 * 60 * 1000;

function linkDriveFiles() {
  const props = PropertiesService.getScriptProperties();
  const started = Date.now();
  let queue = JSON.parse(props.getProperty('LINK_QUEUE') || 'null') || [{ folder: ROOT_FOLDER_ID, token: null }];
  const found = {};
  let files = 0;

  while (queue.length && Date.now() - started < TIME_LIMIT_MS) {
    const job = queue[0];
    const folder = DriveApp.getFolderById(job.folder);
    if (!job.subDone) {
      const subs = folder.getFolders();
      while (subs.hasNext()) queue.push({ folder: subs.next().getId(), token: null });
      job.subDone = true;
    }
    const it = job.token ? DriveApp.continueFileIterator(job.token) : folder.getFiles();
    while (it.hasNext() && Date.now() - started < TIME_LIMIT_MS) {
      const f = it.next();
      files++;
      const m = f.getName().match(NAME_RE);
      if (!m || f.getSize() === 0) continue;
      const id = m[1];
      const rec = found[id] || (found[id] = { id });
      if (m[2].toLowerCase() === 'txt') rec.txt_drive_id = rec.txt_drive_id || f.getId();
      else rec.drive_id = rec.drive_id || f.getId();
    }
    if (it.hasNext()) { job.token = it.getContinuationToken(); break; }
    queue.shift();
  }

  const links = Object.values(found);
  for (let i = 0; i < links.length; i += 500) send_('/api/admin/links', links.slice(i, i + 500));
  Logger.log('Переглянуто файлів: %s, знайдено ІПК: %s', files, links.length);

  clearTriggers_('linkDriveFiles');
  if (queue.length) {
    props.setProperty('LINK_QUEUE', JSON.stringify(queue));
    ScriptApp.newTrigger('linkDriveFiles').timeBased().after(60 * 1000).create();
    Logger.log('Продовження через 1 хв, папок у черзі: %s', queue.length);
  } else {
    props.deleteProperty('LINK_QUEUE');
    Logger.log('Готово.');
  }
}

function send_(path, body) {
  const p = PropertiesService.getScriptProperties();
  const headers = { Authorization: 'Bearer ' + p.getProperty('ADMIN_TOKEN') };
  if (p.getProperty('CF_ACCESS_CLIENT_ID')) {
    headers['CF-Access-Client-Id'] = p.getProperty('CF_ACCESS_CLIENT_ID');
    headers['CF-Access-Client-Secret'] = p.getProperty('CF_ACCESS_CLIENT_SECRET');
  }
  const r = UrlFetchApp.fetch(p.getProperty('SITE').replace(/\/$/, '') + path, {
    method: 'post', contentType: 'application/json', headers, payload: JSON.stringify(body), muteHttpExceptions: true,
  });
  if (r.getResponseCode() !== 200) throw new Error(r.getResponseCode() + ' ' + r.getContentText().slice(0, 300));
  return JSON.parse(r.getContentText());
}

function clearTriggers_(fn) {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === fn).forEach(t => ScriptApp.deleteTrigger(t));
}
