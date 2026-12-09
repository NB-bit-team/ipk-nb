#!/usr/bin/env node
// Завантажує data/records.ndjson у базу сайту через захищений API.
//
//   SITE=https://ipk.example.com ADMIN_TOKEN=... node scripts/import.mjs [data/records.ndjson] [--topics taxonomy.json]
//
// Якщо сайт закритий Cloudflare Access, додайте сервісний токен:
//   CF_ACCESS_CLIENT_ID=... CF_ACCESS_CLIENT_SECRET=...
import fs from 'node:fs';
import readline from 'node:readline';

const SITE = (process.env.SITE || 'http://localhost:8787').replace(/\/$/, '');
const TOKEN = process.env.ADMIN_TOKEN;
const BATCH = Number(process.env.BATCH || 10);
const PARALLEL = Number(process.env.PARALLEL || 4);
if (!TOKEN) { console.error('Вкажіть ADMIN_TOKEN'); process.exit(1); }

const args = process.argv.slice(2);
const ti = args.indexOf('--topics');
const topicsFile = ti >= 0 ? args.splice(ti, 2)[1] : null;
const file = args[0] || 'data/records.ndjson';

const headers = { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` };
if (process.env.CF_ACCESS_CLIENT_ID) {
  headers['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID;
  headers['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET;
}

async function post(path, body, tries = 5) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(SITE + path, { method: 'POST', headers, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && !j.error) return j;
      throw new Error(`${r.status} ${j.error || ''} ${j.detail || ''}`);
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise(res => setTimeout(res, 1000 * i));
    }
  }
}

if (topicsFile) {
  const t = JSON.parse(fs.readFileSync(topicsFile, 'utf8'));
  console.log('Теми:', await post('/api/admin/topics', t));
}

const batches = [];
let cur = [];
for await (const line of readline.createInterface({ input: fs.createReadStream(file) })) {
  if (!line.trim()) continue;
  cur.push(JSON.parse(line));
  if (cur.length === BATCH) { batches.push(cur); cur = []; }
}
if (cur.length) batches.push(cur);

let done = 0, next = 0;
const t0 = Date.now();
async function worker() {
  while (next < batches.length) {
    const b = batches[next++];
    const r = await post('/api/admin/import', b);
    done += r.imported;
    if (done % 500 < BATCH) process.stdout.write(`\r${done} / ${batches.length * BATCH}…`);
  }
}
await Promise.all(Array.from({ length: PARALLEL }, worker));
console.log(`\nГотово: ${done} ІПК за ${Math.round((Date.now() - t0) / 1000)} с`);
