// Google sign-in, Gmail reading and saving, all inside this browser. Nothing is sent anywhere except to Google.
{
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me/';
let token = null, address = '';

/* sign-in: go to Google and come back with a short-lived read-only pass, kept in memory only */
const here = location.origin + location.pathname;
const back = new URLSearchParams(location.hash.slice(1));
if (back.has('access_token') || back.has('error')) {
  history.replaceState(null, '', location.pathname);
  let want = null;
  try { want = sessionStorage.getItem('state'); sessionStorage.removeItem('state'); } catch {}
  if (want && back.get('state') === want) {
    if (back.has('access_token') && (back.get('scope') || '').includes(SCOPE)) token = back.get('access_token');
    else window.signInProblem = back.get('error') === 'access_denied' || !back.has('error')
      ? 'Google didn’t give permission to read your emails. Tap “Scan a Gmail” and tick the box that allows it.'
      : 'Google sign-in didn’t work. Try again.';
  } else window.signInProblem = 'That sign-in couldn’t be checked, so it wasn’t used. Try again.';
}
window.gmail = {
  get ready() { return !!token; },
  signIn() {
    if (!window.GOOGLE_CLIENT_ID) return false;
    const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    sessionStorage.setItem('state', state);
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: window.GOOGLE_CLIENT_ID, redirect_uri: here, response_type: 'token', scope: SCOPE, state, prompt: 'select_account' });
    return true;
  },
  async whoami() { address = (await get('profile')).emailAddress.toLowerCase(); return address; },
  forget() { token = null; seen.clear(); }
};

async function get(path) {
  for (let i = 0; ; i++) {
    let r;
    try { r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token } }); }
    catch { r = { ok: false, status: 503 }; }
    if (r.ok) return r.json();
    if (r.status === 401) throw { code: 'needs_reauth' };
    let why = ''; try { why = JSON.stringify(await r.json()); } catch {}
    const busy = r.status === 429 || r.status >= 500 || /rateLimit/i.test(why);
    if (!busy) throw { code: r.status === 403 ? 'blocked_by_policy' : 'tool_error', message: 'Gmail refused the request.' };
    if (i >= 4) throw { code: 'server_unavailable' };
    await new Promise(ok => setTimeout(ok, 700 * 2 ** i + Math.random() * 400));
  }
}
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const head = (m, n) => m.payload?.headers?.find(h => h.name.toLowerCase() === n)?.value || '';
const link = m => `https://mail.google.com/mail/?authuser=${encodeURIComponent(address)}#all/${m.threadId}`;
const seen = new Map();
function preview(m) {
  const from = head(m, 'from'), sender = (/<([^>]+)>/.exec(from)?.[1] || from).trim();
  return { id: m.id, date: new Date(+m.internalDate).toISOString(), sender, subject: head(m, 'subject'), snippet: m.snippet || '',
    labelIds: m.labelIds || [], viewUrl: link(m), addressDisplayNames: [{ emailAddress: sender, displayName: from.replace(/<[^>]+>/, '').replace(/"/g, '').trim() }] };
}
const parts = p => p ? [p, ...(p.parts || []).flatMap(parts)] : [];
function text(m) {
  const all = parts(m.payload).filter(p => p.body?.data && !p.filename);
  const read = p => new TextDecoder().decode(bytes(p.body.data));
  const plain = all.filter(p => p.mimeType === 'text/plain').map(read).join('\n').trim();
  if (plain.length > 80) return plain;
  const html = all.filter(p => p.mimeType === 'text/html').map(read).join('\n');
  const d = new DOMParser().parseFromString(html.replace(/<(br|\/p|\/div|\/tr|\/td|\/h\d|\/li)\b[^>]*>/gi, ' \n$&'), 'text/html');
  d.querySelectorAll('style,script,title').forEach(e => e.remove());
  return d.body.textContent || plain;
}
const full = async id => get(`messages/${encodeURIComponent(id)}?format=full`);
const mcp = { async callTool(_, tool, a) {
  if (tool === 'search_threads') {
    const r = await get('messages?' + new URLSearchParams({ q: a.query, maxResults: a.pageSize, ...(a.pageToken ? { pageToken: a.pageToken } : {}) }));
    const out = [], ids = (r.messages || []).map(m => m.id); let i = 0;
    await Promise.all([0, 1, 2, 3].map(async () => { while (i < ids.length) { const id = ids[i++];
      if (!seen.has(id)) seen.set(id, get(`messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`).then(preview));
      out.push(await seen.get(id)); } }));
    return { payload: { threads: out.map(m => ({ id: m.id, messages: [m] })), nextPageToken: r.nextPageToken } };
  }
  const m = await full(a.messageId), files = parts(m.payload).filter(p => p.filename);
  if (tool === 'get_message') return { payload: { plaintextBody: text(m), viewUrl: link(m), attachments: files.map(p => ({ filename: p.filename, mimeType: p.mimeType })) } };
  const f = files.find(p => p.filename === a.filename); if (!f) throw { code: 'tool_error' };
  const data = f.body.data || (await get(`messages/${m.id}/attachments/${f.body.attachmentId}`)).data;
  return { payload: { content: data.replace(/-/g, '+').replace(/_/g, '/') } };
} };

/* the list, saved in this browser */
const KEY = 'subscriptions-v1', subs = new Set;
let data = {}; try { data = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
const save = next => { localStorage.setItem(KEY, JSON.stringify(next)); data = next; subs.forEach(f => f()); };
const snap = p => ({ id: p.split('/').pop(), exists: p in data, data: () => structuredClone(data[p]), metadata: { fromCache: false } });
const watch = f => { subs.add(f); setTimeout(f); };
const doc = p => ({ id: p.split('/').pop(), set: async v => save({ ...data, [p]: v }), delete: async () => { const n = { ...data }; delete n[p]; save(n); }, onSnapshot: f => watch(() => f(snap(p))) });
const db = { doc, collection: p => ({ doc: id => doc(p + '/' + (id || crypto.randomUUID())), onSnapshot: f => watch(() => { const docs = Object.keys(data).filter(k => k.startsWith(p + '/')).map(snap); f({ docs, size: docs.length, metadata: { fromCache: false } }); }) }) };
window.backup = { save: () => JSON.stringify({ app: KEY, data }), load(t) {
  const b = JSON.parse(t); if (b.app !== KEY || !b.data || typeof b.data !== 'object') throw 0;
  for (const [k, v] of Object.entries(b.data)) if (!k.startsWith('data/users/me/') || !v || typeof v !== 'object') throw 0;
  save(b.data); } };
window.claude = { use: async n => ({ db, user: { id: async () => 'me' }, mcp })[n] || null };
}
