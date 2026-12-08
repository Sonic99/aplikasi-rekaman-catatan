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
