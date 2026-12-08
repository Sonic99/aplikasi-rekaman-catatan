/* Worker Rekaman & Laporan: hanya menyajikan berkas statis.
   Semua rekaman dan catatan disimpan di perangkat pengguna (IndexedDB),
   jadi server tidak menyimpan data apa pun. */

export default {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  }
};
