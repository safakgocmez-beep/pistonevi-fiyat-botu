// PistonEvi WhatsApp otomatik fiyat botu (Meta WhatsApp Cloud API + Vercel)
// Müşteri parça numarası (ör. 18-2092260) veya motor/araç bilgisi (ör. "1.3 cdti") yazar,
// bot sitedeki USD fiyatı ve ürün linkini otomatik gönderir.

const urunler = require('../data/urunler.json');

const VERIFY_TOKEN = process.env.VERIFY_TOKEN;        // Meta webhook doğrulama için kendi belirlediğin kelime
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;    // Meta kalıcı erişim anahtarı (System User token)
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;  // WhatsApp numarasının Phone Number ID'si
const SITE = 'https://pistonevi.com';
const TEL2 = '0553 085 70 10';

const norm = (s) => (s || '')
  .toLocaleLowerCase('tr')
  .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c')
  .replace(/ø/g, '').replace(/,/g, '.').replace(/([a-z])\.([a-z])/g, '$1$2').replace(/\s+/g, ' ').trim();

const money = (p) => p.toFixed(2).replace('.', ',') + ' $';

// Ürünler: { n: isim, s: slug, t: markalar, v: [[sku, ölçü, fiyat], ...] }
const groups = {};
const items = [];
for (const u of urunler) {
  const g = { name: u.n, slug: u.s, text: norm(u.n + ' ' + u.t), variants: [] };
  for (const [sku, variant, price] of u.v) { const it = { sku, variant, price, slug: u.s }; g.variants.push(it); items.push(it); }
  groups[u.s] = g;
}
const groupList = Object.values(groups);

function findByPartNo(text) {
  const codes = (text.match(/\d{2}\s?-\s?\d{7}(?:\s?-\s?\d{2})?/g) || []).map((c) => c.replace(/\s/g, ''));
  const found = [];
  for (const code of codes) {
    const exact = items.find((i) => i.sku === code);
    if (exact) { found.push({ group: groups[exact.slug], only: exact }); continue; }
    const base = code.slice(0, 10);
    const g = groupList.find((gr) => gr.variants.some((v) => v.sku.startsWith(base)) || gr.text.includes(norm(base)));
    if (g) found.push({ group: g });
  }
  return found;
}

function findByWords(text) {
  const stop = new Set(['fiyat', 'fiyati', 'ne', 'kadar', 'piston', 'segman', 'var', 'mi', 'mı', 'merhaba', 'selam', 'icin', 'bir', 'lazim', 'ariyorum', 'kac', 'para', 'stok', 'stokta']);
  const words = norm(text).split(/[^a-z0-9.\/]+/).filter((w) => w.length >= 2 && !stop.has(w));
  if (!words.length) return [];
  const scored = groupList
    .map((g) => ({ g, score: words.filter((w) => g.text.includes(w)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  const best = scored[0].score;
  // En az 2 kelime eşleşmeli (tek "1.6" gibi kelimeyle yüzlerce ürün gelmesin), tek kelime sorgusunda 1 yeter
  const top = scored.filter((x) => x.score === best);
  // Güçlü eşleşme: en az 2 kelime tuttu, ya da tek kelime tuttu ama az sayıda ürün çıktı
  if (best < Math.min(2, words.length) && top.length > 3) return [];
  return top.slice(0, 5).map((x) => ({ group: x.g }));
}

function formatGroup({ group, only }) {
  const vs = only ? [only] : group.variants;
  const lines = vs.map((v) => `• ${v.sku} (${v.variant}): ${v.price > 0 ? money(v.price) : 'fiyat için temsilcimiz dönecek'}`);
  return `🔧 ${group.name}\n${lines.join('\n')}\n🔗 ${SITE}/${group.slug}`;
}

function buildReply(text) {
  let hits = findByPartNo(text);
  if (!hits.length) hits = findByWords(text);
  if (!hits.length) {
    return 'Merhaba, PistonEvi\'ye hoş geldiniz 👋\n\nFiyat için *parça numarasını* (ör. 18-2092260) ya da *araç + motor* bilgisini (ör. "Fiat Doblo 1.3 Multijet") yazmanız yeterli.\n\nŞase numarası (VIN) ile sorgu ve diğer sorularınız için temsilcimiz en kısa sürede dönüş yapacak. 2. hattımız: ' + TEL2;
  }
  const body = hits.slice(0, 5).map(formatGroup).join('\n\n');
  return `${body}\n\nFiyatlar adet başı, USD'dir. Sipariş için "sipariş" yazmanız yeterli, temsilcimiz dönüş yapacak.`;
}

async function sendText(to, text) {
  const r = await fetch(`https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text.slice(0, 4000), preview_url: false } }),
  });
  if (!r.ok) console.error('WhatsApp gönderim hatası', r.status, await r.text());
}

module.exports = async (req, res) => {
  if (req.method === 'GET') {
    const q = req.query || {};
    if (q['hub.mode'] === 'subscribe' && q['hub.verify_token'] === VERIFY_TOKEN) return res.status(200).send(q['hub.challenge']);
    return res.status(403).send('forbidden');
  }
  if (req.method === 'POST') {
    try {
      const msgs = req.body?.entry?.[0]?.changes?.[0]?.value?.messages || [];
      for (const m of msgs) {
        if (m.type !== 'text') continue;
        const text = m.text.body || '';
        if (/sipari[sş]|temsilci|insan|yetkili/i.test(text)) continue; // bu mesajlara sen cevap ver
        await sendText(m.from, buildReply(text));
      }
    } catch (e) { console.error(e); }
    return res.status(200).send('ok');
  }
  res.status(405).send('method not allowed');
};

module.exports.buildReply = buildReply;
