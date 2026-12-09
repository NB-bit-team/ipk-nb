#!/usr/bin/env python3
"""Готує записи ІПК до завантаження в базу сайту.

Вхід: JSON-фрагменти бази прототипу (data-XXX.json.gz) або consultations-fulltext.json
з Google Диска. Вихід: data/records.ndjson — по одному запису на рядок.

    python3 scripts/prepare_data.py <файли або папки> [-o data/records.ndjson]
"""
import argparse, glob, gzip, json, os, re, sys

DRIVE_ID = re.compile(r'/d/([A-Za-z0-9_-]{20,})')


def load(path):
    if os.path.isdir(path):
        out = []
        for f in sorted(glob.glob(os.path.join(path, '*.json*'))):
            out += load(f)
        return out
    raw = gzip.open(path).read() if path.endswith('.gz') else open(path, 'rb').read()
    data = json.loads(raw)
    if isinstance(data, dict):
        data = data.get('records') or data.get('items') or data.get('consultations') or []
    return data


def convert(x):
    url = x.get('original_url') or x.get('source_url') or ''
    drive_url = url if ('docs.google.com' in url or 'drive.google.com' in url) else None
    drive_id = x.get('drive_original_id') or x.get('drive_file_id')
    if not drive_id and drive_url:
        m = DRIVE_ID.search(drive_url)
        drive_id = m.group(1) if m else None
    src = x.get('source_url') or ''
    topics = x.get('registry_topics') or []
    if not topics and x.get('topic'):
        topics = [{'id': 0, 'name': t.strip()} for t in x['topic'].split(',') if t.strip()]
    return {
        'id': str(x['id']),
        'number': x['number'],
        'registration_date': x['registration_date'][:10],
        'authority': x.get('authority'),
        'status': x.get('status'),
        'court_case_number': x.get('court_case_number'),
        'registry_topics': [t for t in topics if t.get('id')],
        'text': x.get('text') or '',
        'drive_id': drive_id,
        'drive_url': drive_url,
        'txt_drive_id': x.get('drive_text_id'),
        'source_url': src if 'cabinet.tax.gov.ua' in src else None,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('inputs', nargs='+')
    ap.add_argument('-o', '--out', default='data/records.ndjson')
    a = ap.parse_args()
    seen, recs = set(), []
    for p in a.inputs:
        for x in load(p):
            r = convert(x)
            if r['id'] in seen or not r['text'].strip():
                continue
            seen.add(r['id'])
            recs.append(r)
    recs.sort(key=lambda r: (r['registration_date'], r['id']))
    os.makedirs(os.path.dirname(a.out) or '.', exist_ok=True)
    with open(a.out, 'w', encoding='utf-8') as f:
        for r in recs:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    linked = sum(1 for r in recs if r['drive_id'] or r['drive_url'])
    print(f'{len(recs)} ІПК · {recs[0]["registration_date"]}–{recs[-1]["registration_date"]} · '
          f'з посиланням на оригінал: {linked} → {a.out}', file=sys.stderr)


if __name__ == '__main__':
    main()
