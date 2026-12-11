#!/usr/bin/env python3
"""Generate static sitemap.xml with all book URLs from Supabase (for GitHub Pages / static hosts)."""
import json
import urllib.parse
import urllib.request
from xml.sax.saxutils import escape

SB_URL = 'https://bxivghromqjuzrsatisk.supabase.co'
SB_KEY = 'sb_publishable_dxdXuhBao3X1D5n9PO_gqA_5Jr-ycXm'
SITE_URL = 'https://readora-onlinebookstore.netlify.app'

STATIC_URLS = [
    (f'{SITE_URL}/', '1.0'),
    (f'{SITE_URL}/newarrival.html', '0.9'),
    (f'{SITE_URL}/authors.html', '0.8'),
    (f'{SITE_URL}/publications.html', '0.8'),
    (f'{SITE_URL}/sellers.html', '0.8'),
    (f'{SITE_URL}/Review.html', '0.7'),
    (f'{SITE_URL}/about.html', '0.6'),
]

def main():
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ]
    for loc, prio in STATIC_URLS:
        lines.append(f'  <url><loc>{escape(loc)}</loc><priority>{prio}</priority></url>')

    offset = 0
    page_size = 1000
    book_count = 0
    while offset < 45000:
        url = f'{SB_URL}/rest/v1/public_books?select=book_id,created_at&order=book_id.asc&limit={page_size}&offset={offset}'
        headers = {
            'apikey': SB_KEY,
            'User-Agent': 'Mozilla/5.0 (compatible; Readora-Sitemap/1.0)'
        }
        if SB_KEY.startswith('eyJ'):
            headers['Authorization'] = f'Bearer {SB_KEY}'
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=20) as resp:
            rows = json.loads(resp.read().decode('utf-8'))
        if not rows:
            break
        for r in rows:
            bid = r.get('book_id')
            if bid is None:
                continue
            loc = f"{SITE_URL}/book.html?id={urllib.parse.quote(str(bid))}"
            lastmod = str(r.get('created_at') or '')[:10]
            lm_tag = f'<lastmod>{escape(lastmod)}</lastmod>' if lastmod else ''
            lines.append(f'  <url><loc>{escape(loc)}</loc>{lm_tag}<priority>0.7</priority></url>')
            book_count += 1
        if len(rows) < page_size:
            break
        offset += page_size

    lines.append('</urlset>')
    with open('sitemap.xml', 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    print(f'Generated sitemap.xml with {len(STATIC_URLS)} static pages + {book_count} book URLs')

if __name__ == '__main__':
    main()
