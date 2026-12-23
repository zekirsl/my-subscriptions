// Works out subscriptions from billing emails with fixed rules. Anything doubtful is marked "check", so it stays out of the total.
{
const END = /(has been|was|is now|been) (cancel+ed|refunded)|cancel+ation (confirm|of your)|(subscription|membership|plan|trial)[^.\n]{0,40}(cancel+ed|has ended|expired)|will not renew|won.t renew|no longer (on|a member|subscribed)|refund (has been|was) (issued|processed)/i;
const PAID = /receipt|invoice|payment (received|confirm|success)|you paid|amount paid|has been charged|thanks? (you )?for your (payment|order)|total paid|order confirmation/i;
const FAIL = /(payment|charge)[^.\n]{0,30}(fail|declin|unsuccessful)|couldn.t (take|process)/i;
const RECUR = /subscri|membership|auto(matically)?[- ]?renew|renews? (on|at)|next (billing|payment)|direct debit|per (month|year|week)|\/ ?(month|mo|year|yr)\b|(monthly|yearly|annual) (plan|payment|fee|price)|every (month|year|\d+ days|\d+ weeks)|billing period/i;
const TRIAL = /free trial|trial (starts|has started|is ending|ends)/i;
const JUNK = /rejoin|% off|promo code|sale ends|newsletter|delivery|dispatched|your ride|gift card/i;
const SHARED = /stripe|paypal|apple\.com|google|paddle|gocardless/i;
const SIGN = { '£': 'GBP', '$': 'USD', '€': 'EUR' }, NUM = '(£|\\$|€|GBP ?|USD ?|EUR ?)\\s?(\\d[\\d,]*(?:\\.\\d\\d)?)(?!\\d)';
const MONTH = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function price(t) {
  const best = [/(?:renew\w*|charged|then|price|costs?)[^£$€\n]{0,40}/, /(?:total|amount paid|amount due|you paid|paid)[^£$€\n]{0,40}/, /()/];
  const per = new RegExp(NUM + '[^.\\n£$€]{0,25}(?:\\/ ?|per |every |a )(?:month|mo\\b|year|yr|week|\\d+ (?:days|weeks))', 'i').exec(t);
  const m = per || best.map(b => new RegExp(b.source + NUM, 'i').exec(t)).find(Boolean); if (!m) return null;
  const at = per ? 1 : m.length - 2, n = +m[at + 1].replace(/,/g, ''), c = m[at].trim();
  return n > 0 && n < 5000 ? { amount: n, currency: SIGN[c] || c.toUpperCase() } : null;
}
function cycle(t) {
  if (/every (28 days|4 weeks|four weeks)/i.test(t)) return 'fourweeks';
  if (/every (3|three) months|quarterly/i.test(t)) return 'quarter';
  if (/per year|\/ ?(year|yr)\b|a year|yearly|annual/i.test(t)) return 'year';
  if (/per week|\/ ?week\b|every week|weekly (plan|payment)/i.test(t)) return 'week';
  return /per month|\/ ?mo(nth)?\b|a month|monthly|every month/i.test(t) ? 'month' : null;
}
function gap(dates) {
  if (dates.length < 2) return null; const d = Math.round((new Date(dates[0]) - new Date(dates[1])) / 864e5);
  return d >= 6 && d <= 8 ? 'week' : d === 28 ? 'fourweeks' : d >= 26 && d <= 35 ? 'month' : d >= 85 && d <= 97 ? 'quarter' : d >= 350 && d <= 380 ? 'year' : null;
}
function nextDate(t) {
  const m = /(?:next (?:billing|payment)(?: date)?|renews?(?: on)?|will renew on|beginning on)[^\d\n]{0,30}?(?:(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3})[a-z]*,? (\d{4})|([a-z]{3})[a-z]* (\d{1,2}),? (\d{4})|(\d{1,2})\/(\d{1,2})\/(\d{4}))/i.exec(t);
  if (!m) return null;
  const mo = m[7] ? m[8] - 1 : MONTH.indexOf((m[2] || m[4]).toLowerCase()), d = new Date(m[3] || m[6] || m[9], mo, m[1] || m[5] || m[7]);
  return mo >= 0 && mo < 12 && d > new Date() ? iso(d) : null;
}
function service(m) {
  const mail = (/\S+@\S+$/.exec(m.from) || [''])[0], shown = m.from.slice(0, m.from.length - mail.length).trim();
  const named = /(?:receipt|invoice|payment|order) (?:from|to|for) (.+?)(?:,? (?:limited|ltd|inc|llc)\b.*| #.*| on google play.*|$)/i.exec(m.subject) || /^your (.+?) (?:subscription|membership|free trial|trial)\b/i.exec(m.subject);
  if (named && (SHARED.test(mail) || /stripe/i.test(mail))) return named[1].replace(/["“”]/g, '').split(':')[0].trim();
  const host = (mail.split('@')[1] || '').split('.'), two = /^(co|com|org)$/.test(host.at(-2)) ? 3 : 2, base = host.at(-two) || shown;
  if (SHARED.test(mail)) return named ? named[1] : null;
  const s = shown.replace(/\b(no-?reply|billing|support|team|payments?|from|receipts?|the)\b/gi, '').replace(/[^\p{L}\p{N}&+.\s-]/gu, '').replace(/\s+/g, ' ').trim();
  return s.length > 1 && s.length < 32 ? s : base[0].toUpperCase() + base.slice(1);
}
window.findSubscriptions = mails => {
  const g = {}, days = { week: 7, fourweeks: 28, month: 31, quarter: 92, year: 366 };
  for (const m of mails) {
    const t = m.subject + '\n' + (m.text || m.snippet), name = service(m);
    if (!name || (JUNK.test(t) && !PAID.test(m.subject) && !END.test(m.subject))) continue;
    (g[m.account + '|' + name.toLowerCase()] ??= { name, l: [] }).l.push({ m, t, end: END.test(m.subject) || (END.test(t) && !PAID.test(m.subject)), fail: FAIL.test(m.subject), paid: PAID.test(t) && !FAIL.test(m.subject), trial: TRIAL.test(t), recur: RECUR.test(t) });
  }
  const out = [];
  for (const { name, l } of Object.values(g)) {
    l.sort((a, b) => b.m.date.localeCompare(a.m.date));
    const paid = l.filter(x => x.paid && !x.end), steady = gap([...new Set(paid.map(x => x.m.date.slice(0, 10)))]);
    if (!l.some(x => x.recur) && !steady) continue;
    const top = l.find(x => x.end || x.paid || x.trial || x.fail); if (!top) continue;
    const priced = [...paid, ...l].find(x => price(x.t)), p = priced ? price(priced.t) : null;
    const cy = l.map(x => cycle(x.t)).find(Boolean) || steady || 'month', age = (Date.now() - new Date(top.m.date)) / 864e5;
    let status = 'check', note = '', next = nextDate(top.t);
    if (top.end) status = 'ended';
    else if (top.fail) note = 'The newest email says a payment failed.';
    else if (top.trial && !steady) note = 'This looks like a free trial.';
    else if (!top.paid) note = 'No payment email was found.';
    else if (age > days[cy] + 10) note = 'No payment email has come since this one.';
    else if (!p) note = 'The price wasn’t in the email.';
    else if (!steady && !top.recur) note = 'It isn’t clear if this one repeats.';
    else status = 'active';
    if (status === 'active' && !next) { const d = new Date(top.m.date), n = new Date(d); if (cy === 'month' || cy === 'quarter' || cy === 'year') { const k = { month: 1, quarter: 3, year: 12 }[cy], e = new Date(d.getFullYear(), d.getMonth() + k + 1, 0).getDate(); n.setDate(1); n.setMonth(d.getMonth() + k); n.setDate(Math.min(d.getDate(), e)); } else n.setDate(d.getDate() + days[cy]); next = iso(n); }
    out.push({ id: null, name, amount: p?.amount ?? null, currency: p?.currency || 'GBP', cycle: cy, status, nextDate: status === 'ended' ? null : next, endDate: status === 'ended' ? top.m.date.slice(0, 10) : null, note, email: top.m.n });
  }
  return out;
};
}
