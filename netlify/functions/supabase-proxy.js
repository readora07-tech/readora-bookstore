// netlify/functions/supabase-proxy.js
// Fast Supabase proxy for Readora:
// - Public GET (?public=books|stock|reviews): CDN-cached 30s-60s for 1,000+ concurrent shoppers
// - Authenticated POST: verifies session token via Apps Script (cached 5m) and writes directly to Supabase
// Set SUPABASE_SERVICE_KEY (and optional SUPABASE_URL, APPS_SCRIPT_URL) in Netlify Environment Variables.

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://bxivghromqjuzrsatisk.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const APPS_SCRIPT_URL =
  process.env.APPS_SCRIPT_URL ||
  'https://script.google.com/macros/s/AKfycbytkKNosSa4ntwBl7RqFn0JtxK4Gy8EkoiWTgaSgjl_OcMoB-25C4qmTsWCbx46oRn-XQ/exec';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

// In-memory 5-minute session cache per warm Netlify function container
const sessionCache = new Map();

function json(statusCode, body, extraHeaders = {}) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...extraHeaders },
    body: JSON.stringify(body),
  };
}

async function sbRequest(path, method = 'GET', bodyObj = null, extraHeaders = {}) {
  if (!SUPABASE_SERVICE_KEY) {
    throw new Error('SUPABASE_SERVICE_KEY environment variable is not set on Netlify.');
  }
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: bodyObj ? JSON.stringify(bodyObj) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    throw new Error(`Supabase ${res.status}: ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`);
  }
  return parsed;
}

async function verifySessionToken(token) {
  const tok = String(token || '').trim();
  if (!tok) return null;
  const cached = sessionCache.get(tok);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.session;
  }
  const res = await fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ action: 'getProfile', token: tok }),
  });
  const data = await res.json();
  if (!data || !data.ok || !data.profile || !data.profile.email) {
    return null;
  }
  const session = {
    email: String(data.profile.email).trim().toLowerCase(),
    isAdmin: !!data.profile.isAdmin,
  };
  sessionCache.set(tok, { session, expiresAt: Date.now() + 5 * 60 * 1000 });
  return session;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }

  try {
    // 1. Public CDN-cached storefront reads (GET ?public=books&limit=40&offset=0)
    if (event.httpMethod === 'GET') {
      const qs = event.queryStringParameters || {};
      const kind = String(qs.public || 'books').toLowerCase();
      const limit = Math.min(100, Math.max(1, parseInt(qs.limit || '40', 10) || 40));
      const offset = Math.max(0, parseInt(qs.offset || '0', 10) || 0);

      let path = `public_books?select=*&order=created_at.desc&limit=${limit}&offset=${offset}`;
      if (kind === 'stock') {
        path = `public_book_stock?select=book_id,stock_qty&limit=${limit}&offset=${offset}`;
      } else if (kind === 'reviews') {
        path = `public_reviews?select=id,timestamp,name,rating,message&order=id.desc&limit=${limit}&offset=${offset}`;
      }

      const rows = await sbRequest(path, 'GET');
      return json(200, { ok: true, rows }, { 'Cache-Control': 'public, max-age=30, s-maxage=60' });
    }

    if (event.httpMethod !== 'POST') {
      return json(405, { ok: false, message: 'Method not allowed.' });
    }

    const body = JSON.parse(event.body || '{}');
    const action = String(body.action || '').trim();
    const session = await verifySessionToken(body.token);
    if (!session) {
      return json(401, { ok: false, code: 'auth', message: 'Session expired. Please log in again.' });
    }

    // 2. Seller actions (scoped strictly to session.email)
    if (action === 'getMyBooks') {
      const rows = await sbRequest(
        `books?select=*&email=eq.${encodeURIComponent(session.email)}&order=id.desc`,
        'GET'
      );
      return json(200, { ok: true, books: rows || [] });
    }

    if (action === 'refillStock') {
      const bookId = String(body.BookId || '').trim();
      const stockQty = Math.max(0, parseInt(body.Stock, 10) || 0);
      if (!bookId) return json(400, { ok: false, message: 'Missing BookId.' });
      const updated = await sbRequest(
        `books?id=eq.${encodeURIComponent(bookId)}&email=eq.${encodeURIComponent(session.email)}`,
        'PATCH',
        { stock_qty: stockQty },
        { Prefer: 'return=representation' }
      );
      return json(200, { ok: true, updated, message: 'Stock updated.' });
    }

    // 3. Admin actions (require isAdmin)
    if (action.startsWith('admin')) {
      if (!session.isAdmin) {
        return json(403, { ok: false, message: 'Admin access required.' });
      }
      if (action === 'adminListBooks') {
        const q = String(body.query || '').replace(/[(),*]/g, ' ').trim();
        let path =
          'books?select=id,created_at,email,book_title,author,publishers,category,new_price,old_price,condition,status,language,isbn,image,description,shop_name,seller_code,stock_qty&order=id.desc';
        if (q) {
          const enc = encodeURIComponent(`%${q}%`);
          path += `&or=(book_title.ilike.${enc},author.ilike.${enc},publishers.ilike.${enc},email.ilike.${enc},shop_name.ilike.${enc},seller_code.ilike.${enc})`;
        }
        const rows = await sbRequest(path, 'GET');
        return json(200, { success: true, books: rows || [] });
      }
      if (action === 'adminDeleteBook') {
        const id = encodeURIComponent(String(body.id || '').trim());
        await sbRequest(`books?id=eq.${id}`, 'DELETE');
        return json(200, { success: true, message: 'Book deleted.' });
      }
    }

    return json(400, { ok: false, message: `Unsupported action: ${action}` });
  } catch (err) {
    return json(500, { ok: false, message: err.message || 'Server error' });
  }
};
