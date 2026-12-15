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

async function layaniBerkas(request, env, kunci) {
  if (!env.FILES) return balas({ error: 'penyimpanan' }, 503);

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

async function apiAudio(request, env, cocok) {
  return layaniBerkas(request, env, 'audio/' + cocok[1] + '/' + cocok[2]);
}

/* Repositori arsip rekaman: salinan terenkripsi berformat MP3 disimpan di R2.
   Hanya pemegang Kode Arsip yang bisa membuka isinya. */
async function apiArsip(request, env, cocok) {
  return layaniBerkas(request, env, 'arsip/' + cocok[1] + '/' + cocok[2]);
}

/* ---------------- AI: uraikan rekaman, terjemah, susun laporan ----------------
   Kunci layanan AI disimpan sebagai rahasia Worker (env.AI_API_KEY) dan tidak
   pernah dikirim ke peramban. Permintaan dari peramban diteruskan ke layanan
   AI, lalu hasilnya dikembalikan sebagai teks biasa. */

const AI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
/* Model khusus transkripsi audio dan model teks ringan untuk menyusun catatan. */
const AI_MODEL_SUARA = 'gemini-3.5-transcribe';
const AI_MODEL_TEKS = 'gemini-3.5-flash-lite';
/* Batas total permintaan Gemini 20 MB; audio mentah harus lebih kecil karena
   pengkodean base64 menambah ~33%. */
const AI_MAKS_AUDIO = 15 * 1024 * 1024;
const AI_MAKS_TEKS = 20000;
/* Layanan AI memotong rekaman yang lebih panjang dari sekitar 8 menit.
   Karena itu rekaman MP3 dipotong tiap 7 menit pada batas frame, tiap bagian
   ditranskrip sendiri, lalu hasilnya disambung kembali. */
const AI_DETIK_BAGIAN = 7 * 60;
const MP3_BITRATE_1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MP3_BITRATE_2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MP3_LAJU = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/* Potong isi MP3 menjadi beberapa bagian utuh per frame.
   Balikan null bila berkas bukan MP3 yang jelas atau tidak perlu dipotong. */
function potongMp3(buffer) {
  const b = new Uint8Array(buffer);
  let pos = 0;
  if (b.length > 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
    pos = 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f));
  }
  const awal = [];
  const akhir = [];
  const detik = [];
  let i = pos;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) { i++; continue; }
    const versi = (b[i + 1] >> 3) & 0x03;   /* 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5 */
    const lapis = (b[i + 1] >> 1) & 0x03;   /* 1 = Layer III */
    const idxBitrate = (b[i + 2] >> 4) & 0x0f;
    const idxLaju = (b[i + 2] >> 2) & 0x03;
    if (versi === 1 || lapis !== 1 || idxBitrate === 0 || idxBitrate === 15 || idxLaju === 3) { i++; continue; }
    const mpeg1 = versi === 3;
    const bitrate = (mpeg1 ? MP3_BITRATE_1 : MP3_BITRATE_2)[idxBitrate] * 1000;
    const laju = MP3_LAJU[versi][idxLaju];
    const padding = (b[i + 2] >> 1) & 0x01;
    const panjang = Math.floor((mpeg1 ? 144 : 72) * bitrate / laju) + padding;
    if (panjang < 24 || i + panjang > b.length) { i++; continue; }
    awal.push(i);
    akhir.push(i + panjang);
    detik.push((mpeg1 ? 1152 : 576) / laju);
    i += panjang;
  }
  if (awal.length < 100) return null;

  const potong = [];
  let mulai = awal[0];
  let jumlah = 0;
  for (let k = 0; k < detik.length; k++) {
    jumlah += detik[k];
    if (jumlah >= AI_DETIK_BAGIAN) {
      potong.push([mulai, akhir[k]]);
      mulai = akhir[k];
      jumlah = 0;
    }
  }
  if (mulai < akhir[akhir.length - 1]) potong.push([mulai, akhir[akhir.length - 1]]);
  if (potong.length < 2) return null;
  return potong.map((k) => buffer.slice(k[0], k[1]));
}

async function transkripBagian(isi, mime, petunjuk, kunci) {
  const res = await panggilGemini(AI_MODEL_SUARA, kunci, JSON.stringify({
    contents: [{
      parts: [
        { text: petunjuk },
        { inlineData: { mimeType: mimeGemini(mime), data: arrayBufferKeBase64(isi) } }
      ]
    }],
    generationConfig: { temperature: 0, maxOutputTokens: 8192 }
  }));
  if (!res.ok) {
    const pesan = (await res.text()).slice(0, 300);
    return { ok: false, status: res.status, pesan };
  }
  const data = await res.json();
  const kandidat = data && data.candidates && data.candidates[0];
  const bagian = kandidat && kandidat.content && kandidat.content.parts;
  const teks = Array.isArray(bagian)
    ? bagian.map((p) => (p && p.text) || '').join('').trim()
    : '';
  return { ok: true, teks };
}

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

function arrayBufferKeBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const potong = 0x8000;
  let biner = '';
  for (let i = 0; i < bytes.length; i += potong) {
    biner += String.fromCharCode.apply(null, bytes.subarray(i, i + potong));
  }
  return btoa(biner);
}

function mimeGemini(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'audio/mp4';
  if (m.includes('ogg')) return 'audio/ogg';
  if (m.includes('wav')) return 'audio/wav';
  if (m.includes('mpeg') || m.includes('mp3')) return 'audio/mpeg';
  if (m.includes('webm')) return 'audio/webm';
  return 'audio/webm';
}

/* Kirim permintaan ke Gemini dengan percobaan ulang.
   503 (layanan sibuk) ditunggu sebentar; 429 (kuota per menit habis)
   ditunggu lebih lama karena batasnya pulih dalam hitungan detik. */
async function panggilGemini(model, kunci, isi) {
  let res = null;
  const jeda = [0, 1200, 2400, 15000, 30000, 45000];
  for (let coba = 0; coba < jeda.length; coba++) {
    res = await fetch(AI_BASE + '/models/' + model + ':generateContent', {
      method: 'POST',
      headers: { 'x-goog-api-key': kunci, 'content-type': 'application/json' },
      body: isi
    });
    if (res.status !== 503 && res.status !== 429) return res;
    const tunggu = res.status === 429 ? jeda[Math.max(coba, 3)] : jeda[Math.min(coba + 1, 2)];
    if (coba < jeda.length - 1) await new Promise((r) => setTimeout(r, tunggu));
  }
  return res;
}

async function apiAi(request, env, jalur) {
  if (!asalSah(request)) return balas({ error: 'asal' }, 403);
  const kunci = env.AI_API_KEY;
  if (!kunci) return balas({ error: 'belum-diatur' }, 503);

  if (request.method !== 'POST') return balas({ error: 'metode' }, 405);

  if (jalur === '/api/ai/transkrip') {
    const isi = await request.arrayBuffer();
    if (!isi || isi.byteLength < 200) return balas({ error: 'isi' }, 400);
    if (isi.byteLength > AI_MAKS_AUDIO) return balas({ error: 'besar' }, 413);

    const mime = request.headers.get('x-audio-mime') || 'audio/webm';
    const bahasa = request.headers.get('x-audio-bahasa') || '';
    const petunjuk = bahasa && bahasa !== 'otomatis'
      ? 'Transkrip audio ini ke teks. Bahasa audio adalah ' + bahasa + '. Kembalikan hanya teks transkripnya, tanpa penjelasan tambahan.'
      : 'Transkrip audio ini ke teks. Kembalikan hanya teks transkripnya, tanpa penjelasan tambahan.';

    const potongan = extAudio(mime) === 'mp3' ? potongMp3(isi) : null;
    const daftar = potongan || [isi];
    const kumpulan = [];
    for (let k = 0; k < daftar.length; k++) {
      let hasil;
      try {
        hasil = await transkripBagian(daftar[k], mime, petunjuk, kunci);
      } catch (e) {
        return balas({ error: 'jaringan', bagian: k + 1, dari: daftar.length }, 502);
      }
      if (!hasil.ok) {
        console.error('ai-transkrip', hasil.status, hasil.pesan);
        return balas({ error: 'ai', status: hasil.status, pesan: hasil.pesan, bagian: k + 1, dari: daftar.length }, 502);
      }
      if (hasil.teks) kumpulan.push(hasil.teks);
      /* Beri jeda antar bagian supaya kuota per menit tidak terlanggar. */
      if (k < daftar.length - 1) await new Promise((r) => setTimeout(r, 1500));
    }
    const teks = kumpulan.join(' ').replace(/\s+/g, ' ').trim();
    return balas({ teks, bagian: daftar.length }, 200);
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
      res = await panggilGemini(AI_MODEL_TEKS, kunci, JSON.stringify({
        systemInstruction: { parts: [{ text: 'Anda asisten notulis berbahasa Indonesia yang menulis dengan jelas dan sederhana.' }] },
        contents: [{ parts: [{ text: perintahTeks(mode, bahasa) + '\n\n---\n' + teks }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 2000 }
      }));
    } catch (e) {
      return balas({ error: 'jaringan' }, 502);
    }
    if (!res.ok) {
      const pesan = (await res.text()).slice(0, 300);
      console.error('ai-tulis', res.status, pesan);
      return balas({ error: 'ai', status: res.status, pesan }, 502);
    }
    const data = await res.json();
    const kandidat = data && data.candidates && data.candidates[0];
    const bagian = kandidat && kandidat.content && kandidat.content.parts;
    const hasil = Array.isArray(bagian)
      ? bagian.map((p) => (p && p.text) || '').join('').trim()
      : '';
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

    if (url.pathname.indexOf('/api/arsip/') === 0) {
      const cocok = url.pathname.match(/^\/api\/arsip\/([a-f0-9]{64})\/([A-Za-z0-9-]{1,64})$/);
      if (!cocok) return balas({ error: 'rute' }, 404);
      try {
        return await apiArsip(request, env, cocok);
      } catch (e) {
        return balas({ error: 'server' }, 500);
      }
    }

    return env.ASSETS.fetch(request);
  }
};
