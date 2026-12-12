/* Worker Rekaman & Laporan: menyajikan berkas statis + sinkron terenkripsi.
   Server hanya menyimpan ciphertext: catatan (D1) dan rekaman suara (R2).
   Kunci diturunkan dari Kode Sinkron di perangkat pengguna, sehingga server
   tidak bisa membaca isi catatan maupun rekaman. */

const MAKS_CT = 900000;          // ~900 KB ciphertext catatan
const MAKS_AUDIO = 20 * 1024 * 1024; // 20 MB per rekaman terenkripsi

let siapkan = null;

function pastikanTabel(env) {
  if (!siapkan) {
    siapkan = env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS vault (' +
      'id TEXT PRIMARY KEY, ' +
      'ct TEXT NOT NULL, ' +
      'updated_at TEXT NOT NULL, ' +
      'revision INTEGER NOT NULL DEFAULT 1)'
    ).run().catch((e) => {
      siapkan = null;
      throw e;
    });
  }
  return siapkan;
}

function balas(isi, status, tambahan) {
  return new Response(JSON.stringify(isi), {
    status: status || 200,
    headers: Object.assign(
      { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      tambahan || {}
    )
  });
}

// Cegah permintaan dari situs lain (same-origin saja)
function asalSah(request) {
  const asal = request.headers.get('Origin');
  if (!asal) return true;
  try {
    return new URL(asal).host === new URL(request.url).host;
  } catch (e) {
    return false;
  }
}

async function apiVault(request, env) {
  if (request.method !== 'POST') return balas({ error: 'metode' }, 405);
  if (!asalSah(request)) return balas({ error: 'asal' }, 403);

  let isi;
  try {
    isi = await request.json();
  } catch (e) {
    return balas({ error: 'json' }, 400);
  }

  const id = isi && isi.id;
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return balas({ error: 'id' }, 400);

  await pastikanTabel(env);
  const jalur = new URL(request.url).pathname;

  if (jalur === '/api/vault/ambil') {
    const baris = await env.DB.prepare(
      'SELECT ct, updated_at, revision FROM vault WHERE id = ?'
    ).bind(id).first();
    if (!baris) return balas({ ada: false }, 200);
    return balas({ ada: true, ct: baris.ct, updatedAt: baris.updated_at, revision: baris.revision }, 200);
  }

  if (jalur === '/api/vault/simpan') {
    const ct = isi.ct;
    if (typeof ct !== 'string' || ct.length < 20 || ct.length > MAKS_CT) {
      return balas({ error: 'ct' }, 400);
    }
    const updatedAt = typeof isi.updatedAt === 'string'
      ? isi.updatedAt.slice(0, 40)
      : new Date().toISOString();

    await env.DB.prepare(
      'INSERT INTO vault (id, ct, updated_at, revision) VALUES (?, ?, ?, 1) ' +
      'ON CONFLICT(id) DO UPDATE SET ct = excluded.ct, updated_at = excluded.updated_at, revision = vault.revision + 1'
    ).bind(id, ct, updatedAt).run();

    const baris = await env.DB.prepare('SELECT revision FROM vault WHERE id = ?').bind(id).first();
    return balas({ ok: true, revision: baris ? baris.revision : 1 }, 200);
  }

  return balas({ error: 'rute' }, 404);
}

async function apiAudio(request, env, cocok) {
  const id = cocok[1];
  const rekamanId = cocok[2];
  if (!env.FILES) return balas({ error: 'penyimpanan' }, 503);
  const kunci = 'audio/' + id + '/' + rekamanId;

  if (request.method === 'PUT') {
    if (!asalSah(request)) return balas({ error: 'asal' }, 403);
    const isi = await request.arrayBuffer();
    if (!isi || isi.byteLength < 32) return balas({ error: 'isi' }, 400);
    if (isi.byteLength > MAKS_AUDIO) return balas({ error: 'besar' }, 413);
    await env.FILES.put(kunci, isi, {
      httpMetadata: { contentType: 'application/octet-stream' }
    });
    return balas({ ok: true, ukuran: isi.byteLength }, 200);
  }

  if (request.method === 'GET') {
    const obj = await env.FILES.get(kunci);
    if (!obj) return balas({ error: 'tidak ada' }, 404);
    return new Response(obj.body, {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(obj.size),
        'cache-control': 'no-store'
      }
    });
  }

  if (request.method === 'DELETE') {
    if (!asalSah(request)) return balas({ error: 'asal' }, 403);
    await env.FILES.delete(kunci);
    return balas({ ok: true }, 200);
  }

  return balas({ error: 'metode' }, 405);
}

/* ---------------- AI: uraikan rekaman, terjemah, susun laporan ----------------
   Kunci layanan AI disimpan sebagai rahasia Worker (env.AI_API_KEY) dan tidak
   pernah dikirim ke peramban. Permintaan dari peramban diteruskan ke layanan
   AI, lalu hasilnya dikembalikan sebagai teks biasa. */

const AI_BASE = 'https://api.groq.com/openai/v1';
const AI_MODEL_SUARA = 'whisper-large-v3-turbo';
/* llama-3.3-70b-versatile sudah tidak tersedia di paket gratis Groq, jadi
   model teks memakai gpt-oss-120b yang masih ada di paket gratis. */
const AI_MODEL_TEKS = 'openai/gpt-oss-120b';
const AI_MAKS_AUDIO = 20 * 1024 * 1024;
const AI_MAKS_TEKS = 20000;

function extAudio(mime) {
  const m = String(mime || '');
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'm4a';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('wav')) return 'wav';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  return 'webm';
}

function perintahTeks(mode, bahasa) {
  if (mode === 'laporan') {
    return 'Susun teks berikut menjadi laporan yang rapi dengan urutan bagian: '
      + '"Ringkasan", "Poin-poin penting", "Keputusan", "Tindak lanjut". '
      + 'Tulis dengan kalimat pendek dan bahasa Indonesia sederhana yang mudah dipahami orang awam. '
      + 'Jangan menambah fakta, angka, atau nama yang tidak ada di teks. '
      + 'Bila suatu bagian tidak ada isinya, tulis "Belum ada". Balas hanya teks laporannya, tanpa penjelasan tambahan.';
  }
  if (mode === 'terjemah') {
    return 'Terjemahkan teks berikut ke bahasa ' + (bahasa || 'Indonesia') + '. '
      + 'Pertahankan makna, nama orang, nama tempat, dan angka persis seperti aslinya. '
      + 'Gunakan kalimat yang wajar dan mudah dipahami. Balas hanya hasil terjemahannya.';
  }
  return 'Rapikan teks berikut menjadi catatan yang runtut dan mudah dipahami. '
    + 'Pisahkan poin penting menjadi kalimat pendek atau daftar. '
    + 'Jangan menambah fakta baru dan jangan menghilangkan angka, nama, atau keputusan. '
    + 'Gunakan bahasa Indonesia sederhana. Balas hanya teks hasil rapikannya.';
}

async function apiAi(request, env, jalur) {
  if (request.method !== 'POST') return balas({ error: 'metode' }, 405);
  if (!asalSah(request)) return balas({ error: 'asal' }, 403);
  const kunci = env.AI_API_KEY;
  if (!kunci) return balas({ error: 'belum-diatur' }, 503);

  if (jalur === '/api/ai/transkrip') {
    const isi = await request.arrayBuffer();
    if (!isi || isi.byteLength < 200) return balas({ error: 'isi' }, 400);
    if (isi.byteLength > AI_MAKS_AUDIO) return balas({ error: 'besar' }, 413);

    const mime = request.headers.get('x-audio-mime') || 'audio/webm';
    const bahasa = request.headers.get('x-audio-bahasa') || '';
    const form = new FormData();
    form.append('file', new Blob([isi], { type: mime }), 'rekaman.' + extAudio(mime));
    form.append('model', AI_MODEL_SUARA);
    form.append('response_format', 'json');
    form.append('temperature', '0');
    if (bahasa && bahasa !== 'otomatis') form.append('language', bahasa);

    let res;
    try {
      res = await fetch(AI_BASE + '/audio/transcriptions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + kunci },
        body: form
      });
    } catch (e) {
      return balas({ error: 'jaringan' }, 502);
    }
    if (!res.ok) {
      console.error('ai-transkrip', res.status, (await res.text()).slice(0, 300));
      return balas({ error: 'ai', status: res.status }, 502);
    }
    const data = await res.json();
    return balas({ teks: String((data && data.text) || '').trim() }, 200);
  }

  if (jalur === '/api/ai/tulis') {
    let isi;
    try {
      isi = await request.json();
    } catch (e) {
      return balas({ error: 'json' }, 400);
    }
    const teks = typeof isi.teks === 'string' ? isi.teks.trim() : '';
    if (teks.length < 3) return balas({ error: 'teks' }, 400);
    if (teks.length > AI_MAKS_TEKS) return balas({ error: 'panjang' }, 413);
    const mode = ['rapi', 'laporan', 'terjemah'].indexOf(isi.mode) >= 0 ? isi.mode : 'rapi';
    const bahasa = typeof isi.bahasa === 'string' ? isi.bahasa.slice(0, 30) : 'Indonesia';

    let res;
    try {
      res = await fetch(AI_BASE + '/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + kunci, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: AI_MODEL_TEKS,
          temperature: 0.2,
          max_tokens: 2000,
          messages: [
            { role: 'system', content: 'Anda asisten notulis berbahasa Indonesia yang menulis dengan jelas dan sederhana.' },
            { role: 'user', content: perintahTeks(mode, bahasa) + '\n\n---\n' + teks }
          ]
        })
      });
    } catch (e) {
      return balas({ error: 'jaringan' }, 502);
    }
    if (!res.ok) {
      console.error('ai-tulis', res.status, (await res.text()).slice(0, 300));
      return balas({ error: 'ai', status: res.status }, 502);
    }
    const data = await res.json();
    const pilihan = data && data.choices && data.choices[0];
    const hasil = String((pilihan && pilihan.message && pilihan.message.content) || '').trim();
    if (!hasil) return balas({ error: 'kosong' }, 502);
    return balas({ hasil }, 200);
  }

  return balas({ error: 'rute' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.indexOf('/api/vault/') === 0) {
      try {
        return await apiVault(request, env);
      } catch (e) {
        return balas({ error: 'server' }, 500);
      }
    }

    if (url.pathname.indexOf('/api/ai/') === 0) {
      try {
        return await apiAi(request, env, url.pathname);
      } catch (e) {
        console.error('ai', e);
        return balas({ error: 'server' }, 500);
      }
    }

    if (url.pathname.indexOf('/api/audio/') === 0) {
      const cocok = url.pathname.match(/^\/api\/audio\/([a-f0-9]{64})\/([A-Za-z0-9-]{1,64})$/);
      if (!cocok) return balas({ error: 'rute' }, 404);
      try {
        return await apiAudio(request, env, cocok);
      } catch (e) {
        return balas({ error: 'server' }, 500);
      }
    }

    return env.ASSETS.fetch(request);
  }
};
