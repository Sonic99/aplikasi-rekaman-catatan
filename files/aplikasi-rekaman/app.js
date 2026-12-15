'use strict';

/* =========================================================
   Rekaman & Laporan
   - Merekam suara lewat mikrofon (MediaRecorder)
   - Menyimpan rekaman + catatan di perangkat (IndexedDB)
   - Menyusun catatan menjadi laporan siap cetak / PDF
   ========================================================= */

const JENIS = ['Rapat', 'Kantor', 'Warga', 'Pribadi', 'Lainnya'];
const DB_NAMA = 'rekaman-notes';
const DB_VERSI = 1;
const TOKO = 'rekaman';
const VERSI_APLIKASI = '1.7.0';   // ditampilkan di halaman Pengaturan

const $ = (s, akar = document) => akar.querySelector(s);
const $$ = (s, akar = document) => Array.from(akar.querySelectorAll(s));

let db = null;
let semua = [];
let jenisAktif = 'semua';
let kunciCari = '';
let idDetail = null;
let urlDetail = null;
let logoData = '';

/* Keadaan sinkron antar HP */
let sinkron = null;          // { kode, terakhir }
let kodeTersembunyi = true;
let timerSinkron = null;
let sedangSinkron = false;
let upayaSinkronTerakhir = 0;

/* ---------------- Pembantu ---------------- */
function esc(teks) {
  return String(teks == null ? '' : teks)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function hariIniISO() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function keTanggal(iso) {
  const bagian = String(iso || '').split('-');
  if (bagian.length !== 3) return null;
  const d = new Date(Number(bagian[0]), Number(bagian[1]) - 1, Number(bagian[2]));
  return isNaN(d.getTime()) ? null : d;
}
const NAMA_BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

function tanggalIndo(iso, panjang = false) {
  const d = keTanggal(iso);
  if (!d) return '—';
  if (!panjang) return `${d.getDate()} ${NAMA_BULAN[d.getMonth()].slice(0, 3)} ${d.getFullYear()}`;
  return `${d.getDate()} ${NAMA_BULAN[d.getMonth()]} ${d.getFullYear()}`;
}
function mmss(detik) {
  const d = Math.max(0, Math.round(Number(detik) || 0));
  return `${String(Math.floor(d / 60)).padStart(2, '0')}:${String(d % 60).padStart(2, '0')}`;
}
function durasiManusia(detik) {
  const d = Math.max(0, Math.round(Number(detik) || 0));
  if (d < 60) return `${d} detik`;
  const menit = Math.floor(d / 60);
  const sisa = d % 60;
  if (menit < 60) return sisa ? `${menit} menit ${sisa} detik` : `${menit} menit`;
  const jam = Math.floor(menit / 60);
  const lebih = menit % 60;
  return lebih ? `${jam} jam ${lebih} menit` : `${jam} jam`;
}
function slug(teks) {
  return String(teks || 'rekaman').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'rekaman';
}
function ekstensiAudio(mime) {
  const m = String(mime || '');
  if (m.includes('mp4') || m.includes('aac')) return 'm4a';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('wav')) return 'wav';
  return 'webm';
}
let jamToast = null;
function toast(teks) {
  const t = $('#toast');
  t.textContent = teks;
  t.hidden = false;
  clearTimeout(jamToast);
  jamToast = setTimeout(() => { t.hidden = true; }, 3200);
}

/* ---------------- Khusus iPhone / Safari ---------------- */
function perangkatIOS() {
  const ua = navigator.userAgent || '';
  const ipad = /Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1;
  return /iP(hone|ad|od)/.test(ua) || ipad;
}

/* Aplikasi yang dibuka dari ikon Home Screen berjalan tanpa antarmuka Safari. */
function modeMandiri() {
  try {
    return navigator.standalone === true
      || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  } catch (e) { return false; }
}

/* Safari lama belum punya <dialog>.showModal(); sediakan jalan mundur. */
function bukaDialog(el) {
  if (!el) return;
  if (typeof el.showModal === 'function') { el.showModal(); return; }
  el.setAttribute('open', '');
  el.classList.add('dialog-terbuka');
  document.body.style.overflow = 'hidden';
}

function tutupDialog(el) {
  if (!el) return;
  if (typeof el.close === 'function' && el.open) { el.close(); return; }
  el.removeAttribute('open');
  el.classList.remove('dialog-terbuka');
  document.body.style.overflow = '';
}

/* Di sebagian versi Safari, audio dari IndexedDB kembali sebagai ArrayBuffer. */
function blobAudio(item) {
  const isi = item && item.audio;
  if (!isi) return null;
  if (typeof Blob !== 'undefined' && isi instanceof Blob) return isi;
  if (isi instanceof ArrayBuffer || ArrayBuffer.isView(isi)) {
    return new Blob([isi], { type: item.mime || 'audio/mp4' });
  }
  return null;
}

/* ---------------- Lokasi rekaman ---------------- */
function formatLokasi(lok) {
  if (!lok || typeof lok.lat !== 'number' || typeof lok.lon !== 'number') return '';
  return `${Number(lok.lat).toFixed(5)}, ${Number(lok.lon).toFixed(5)}`;
}

function petaURL(lok) {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(formatLokasi(lok).replace(' ', ''))}`;
}

/* Nama tempat yang enak dibaca; koordinat tetap disimpan sebagai cadangan. */
function teksLokasi(lok) {
  if (!lok) return '';
  if (lok.nama) return String(lok.nama);
  return formatLokasi(lok);
}

async function namaLokasi(lok) {
  if (!lok || typeof lok.lat !== 'number') return '';
  const alamat = 'https://api.bigdatacloud.net/data/reverse-geocode-client'
    + `?latitude=${encodeURIComponent(lok.lat)}&longitude=${encodeURIComponent(lok.lon)}&localityLanguage=id`;
  try {
    const res = await fetch(alamat, { headers: { accept: 'application/json' } });
    if (!res.ok) return '';
    const d = await res.json();
    const calon = [d.localityName || d.locality, d.city || d.principalSubdivision, d.countryName]
      .filter((s) => typeof s === 'string' && s.trim())
      .map((s) => s.trim());
    const unik = [];
    for (const c of calon) {
      if (!unik.some((u) => u.toLowerCase() === c.toLowerCase())) unik.push(c);
    }
    return unik.slice(0, 3).join(', ');
  } catch (e) {
    return '';
  }
}

/* Mengambil titik lokasi saat ini; null bila tidak diizinkan atau gagal. */
function posisiSekarang() {
  return new Promise((selesai) => {
    if (!navigator.geolocation) { selesai(null); return; }
    let beres = false;
    const akhiri = (nilai) => { if (!beres) { beres = true; selesai(nilai); } };
    setTimeout(() => akhiri(null), 12000);
    navigator.geolocation.getCurrentPosition(
      (pos) => akhiri({
        lat: Number(pos.coords.latitude.toFixed(6)),
        lon: Number(pos.coords.longitude.toFixed(6)),
        akurasi: Math.round(pos.coords.accuracy || 0),
        waktu: new Date().toISOString()
      }),
      () => akhiri(null),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  });
}

async function mintaLokasi() {
  const lok = await posisiSekarang();
  if (!lok) return null;
  const nama = await namaLokasi(lok);
  if (nama) lok.nama = nama;
  return lok;
}

function perbaruiLokasiDetail(item) {
  const lok = item && item.lokasi;
  const teks = $('#teksLokasi');
  const peta = $('#tautanPeta');
  const hapus = $('#btnHapusLokasi');
  const tandai = $('#btnTandaiLokasi');
  if (!teks) return;
  if (lok && typeof lok.lat === 'number') {
    const akurasi = lok.akurasi ? ` · akurasi ±${Number(lok.akurasi)} m` : '';
    const kapan = lok.waktu
      ? ` · ${new Date(lok.waktu).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
      : '';
    teks.textContent = `${teksLokasi(lok)} · ${formatLokasi(lok)}${akurasi}${kapan}`;
    peta.href = petaURL(lok);
    peta.hidden = false;
    hapus.hidden = false;
    tandai.textContent = '📍 Perbarui lokasi';
  } else {
    teks.textContent = 'Belum ada lokasi. Tandai agar jelas di mana rekaman dibuat.';
    peta.hidden = true;
    hapus.hidden = true;
    tandai.textContent = '📍 Tandai lokasi';
  }
}

/* ---------------- Penyimpanan ---------------- */
function bukaDB() {
  return new Promise((selesai, gagal) => {
    const permintaan = indexedDB.open(DB_NAMA, DB_VERSI);
    permintaan.onupgradeneeded = () => {
      const d = permintaan.result;
      if (!d.objectStoreNames.contains(TOKO)) {
        const toko = d.createObjectStore(TOKO, { keyPath: 'id' });
        toko.createIndex('tanggal', 'tanggal', { unique: false });
      }
    };
    permintaan.onsuccess = () => selesai(permintaan.result);
    permintaan.onerror = () => gagal(permintaan.error);
  });
}
function tokoStore(tipe) { return db.transaction(TOKO, tipe).objectStore(TOKO); }

function ambilSemua() {
  return new Promise((selesai, gagal) => {
    const p = tokoStore('readonly').getAll();
    p.onsuccess = () => selesai(p.result || []);
    p.onerror = () => gagal(p.error);
  });
}
function tulisItem(item) {
  return new Promise((selesai, gagal) => {
    const p = tokoStore('readwrite').put(item);
    p.onsuccess = () => selesai(true);
    p.onerror = () => gagal(p.error);
  });
}
function hapusItem(id) {
  return new Promise((selesai, gagal) => {
    const p = tokoStore('readwrite').delete(id);
    p.onsuccess = () => selesai(true);
    p.onerror = () => gagal(p.error);
  });
}

async function muatData() {
  try {
    semua = await ambilSemua();
  } catch (e) {
    semua = [];
    toast('Data tidak bisa dibaca di browser ini.');
  }
  semua.sort((a, b) => String(b.tanggal).localeCompare(String(a.tanggal)) || String(b.dibuat).localeCompare(String(a.dibuat)));
  renderSemua();
}

/* ---------------- Render ---------------- */
function aktif() {
  return semua.filter((r) => !r.dihapus);
}

function renderSemua() {
  renderStatistik();
  renderDaftar();
  renderTerakhir();
  $('#cntCatatan').textContent = String(semua.length);
}

function renderStatistik() {
  const daftar = aktif();
  const total = daftar.length;
  const audio = daftar.filter((x) => x.audio || x.audioServer).length;
  const totalDetik = daftar.reduce((n, x) => n + (Number(x.durasi) || 0), 0);
  const bulan = hariIniISO().slice(0, 7);
  const bulanIni = daftar.filter((x) => String(x.tanggal || '').startsWith(bulan)).length;
  $('#statTotal').textContent = String(total);
  $('#statAudio').textContent = String(audio);
  $('#statDurasi').textContent = totalDetik ? `total ${durasiManusia(totalDetik)}` : 'belum ada rekaman';
  $('#statBulan').textContent = String(bulanIni);
}

function chipRekaman(item) {
  if (item.audio) return `<span class="chip-kat chip-audio">🎧 ${esc(mmss(item.durasi))}</span>`;
  if (item.audioServer) return `<span class="chip-kat chip-audio">☁️ ${esc(mmss(item.durasi))} · di HP lain</span>`;
  return '<span class="chip-kat chip-audio">✍️ tanpa rekaman</span>';
}

function kartuHTML(item) {
  const ket = (item.catatan || '').trim();
  return `<button type="button" class="kartu" data-id="${esc(item.id)}">
    <div class="kartu-atas">
      <span class="kartu-judul">${esc(item.judul || '(tanpa judul)')}</span>
      <span class="kartu-tgl">${esc(tanggalIndo(item.tanggal))}</span>
    </div>
    <div class="kartu-meta">
      <span class="chip-kat">${esc(item.jenis || 'Lainnya')}</span>
      ${chipRekaman(item)}
      ${item.tempat ? `<span class="kartu-tempat">${esc(item.tempat)}</span>` : ''}
      ${formatLokasi(item.lokasi) ? `<span class="chip-kat chip-lokasi">📍 ${esc(ringkas(teksLokasi(item.lokasi), 40))}</span>` : ''}
    </div>
    ${ket ? `<p class="kartu-ket">${esc(ket)}</p>` : ''}
  </button>`;
}

function daftarTampil() {
  let hasil = aktif();
  if (jenisAktif !== 'semua') hasil = hasil.filter((x) => x.jenis === jenisAktif);
  if (kunciCari) {
    const q = kunciCari.toLowerCase();
    hasil = hasil.filter((x) =>
      `${x.judul || ''} ${x.tempat || ''} ${x.catatan || ''}`.toLowerCase().includes(q));
  }
  return hasil;
}

function renderDaftar() {
  const hasil = daftarTampil();
  $('#daftar').innerHTML = hasil.map(kartuHTML).join('');
  const kosong = hasil.length === 0;
  $('#kosong').hidden = !kosong;
  $('#daftar').hidden = kosong;
  if (kosong) {
    $('#kosongTeks').textContent = semua.length === 0
      ? 'Belum ada catatan. Rekam suara dulu, lalu simpan sebagai catatan.'
      : 'Tidak ada catatan yang cocok dengan pencarian.';
  }
}

function renderTerakhir() {
  const lima = aktif().slice(0, 3);
  $('#kotakTerakhir').hidden = lima.length === 0;
  $('#daftarTerakhir').innerHTML = lima.map(kartuHTML).join('');
}

function renderChips() {
  const daftar = aktif();
  const jumlah = (j) => daftar.filter((x) => x.jenis === j).length;
  const tombol = ['semua', ...JENIS].map((j) => {
    const label = j === 'semua' ? 'Semua' : j;
    const n = j === 'semua' ? daftar.length : jumlah(j);
    return `<button type="button" class="chip${j === jenisAktif ? ' is-active' : ''}" data-jenis="${esc(j)}">${esc(label)} ${n}</button>`;
  });
  $('#chips').innerHTML = tombol.join('');
}

function isiPilihanJenis(sel, denganSemua) {
  if (!sel) return;
  const opsi = (denganSemua ? ['semua', ...JENIS] : JENIS)
    .map((j) => `<option value="${esc(j)}">${j === 'semua' ? 'Semua jenis' : esc(j)}</option>`);
  sel.innerHTML = opsi.join('');
}

/* ---------------- Perekam ---------------- */
let mediaRecorder = null;
let potongan = [];
let aliran = null;
let merekam = false;
let dijeda = false;
let waktuMulai = 0;
let totalJeda = 0;
let mulaiJeda = 0;
let detik = 0;
let pewaktu = null;
let blobBaru = null;
let urlBaru = null;
let lokasiRekaman = null;
const sudahCariNama = new Set();
let konteksAudio = null;
let penganalisis = null;
let sumber = null;
let animasi = null;
let pengenal = null;
let teksOtomatis = '';
let mauTulisOtomatis = false;

const PengenalSuara = window.SpeechRecognition || window.webkitSpeechRecognition;

function siapkanGelombang() {
  const wadah = $('#gelombang');
  wadah.innerHTML = '<span></span>'.repeat(26);
}

function aturStatus(teks) { $('#rekamStatus').textContent = teks; }

function hitungDetik() {
  const kini = Date.now();
  const jalan = merekam ? kini - waktuMulai - totalJeda - (dijeda ? kini - mulaiJeda : 0) : detik;
  return Math.floor(jalan / 1000);
}

function jalanPewaktu() {
  clearInterval(pewaktu);
  pewaktu = setInterval(() => {
    detik = hitungDetik();
    $('#timer').textContent = mmss(detik);
  }, 250);
}

function gambarGelombang() {
  const batang = $$('#gelombang span');
  if (!batang.length) return;
  if (!penganalisis || dijeda) {
    batang.forEach((b) => { b.style.height = '6px'; });
    return;
  }
  const data = new Uint8Array(penganalisis.frequencyBinCount);
  penganalisis.getByteFrequencyData(data);
  const langkah = Math.max(1, Math.floor(data.length / batang.length));
  batang.forEach((b, i) => {
    let jumlah = 0;
    for (let j = i * langkah; j < (i + 1) * langkah; j++) jumlah += data[j] || 0;
    const nilai = Math.min(1, (jumlah / langkah) / 170);
    b.style.height = `${6 + Math.round(nilai * 38)}px`;
  });
  animasi = requestAnimationFrame(gambarGelombang);
}

function mulaiAnalisis(stream) {
  try {
    konteksAudio = new (window.AudioContext || window.webkitAudioContext)();
    if (konteksAudio.state === 'suspended') konteksAudio.resume().catch(() => {});
    sumber = konteksAudio.createMediaStreamSource(stream);
    penganalisis = konteksAudio.createAnalyser();
    penganalisis.fftSize = 256;
    penganalisis.smoothingTimeConstant = 0.75;
    sumber.connect(penganalisis);
    $('#gelombang').classList.add('hidup');
    cancelAnimationFrame(animasi);
    gambarGelombang();
  } catch (e) { /* abaikan, gelombang hanya hiasan */ }
}

function hentikanAnalisis() {
  cancelAnimationFrame(animasi);
  animasi = null;
  $('#gelombang').classList.remove('hidup');
  $$('#gelombang span').forEach((b) => { b.style.height = '6px'; });
  try { if (konteksAudio && konteksAudio.state !== 'closed') konteksAudio.close(); } catch (e) {}
  konteksAudio = null; penganalisis = null; sumber = null;
}

async function mulaiRekam() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
    toast('Browser ini belum mendukung perekaman suara. Coba Chrome di HP.');
    return;
  }
  try {
    aliran = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    toast('Mikrofon belum diizinkan. Buka izin mikrofon di pengaturan browser, lalu coba lagi.');
    aturStatus('Mikrofon belum diizinkan.');
    return;
  }

  const pilihan = ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus']
    .find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch (e) { return false; } });

  try {
    mediaRecorder = pilihan ? new MediaRecorder(aliran, { mimeType: pilihan }) : new MediaRecorder(aliran);
  } catch (e) {
    toast('Rekaman tidak bisa dimulai di perangkat ini.');
    aliran.getTracks().forEach((t) => t.stop());
    return;
  }

  potongan = [];
  blobBaru = null;
  teksOtomatis = '';
  lokasiRekaman = null;
  mintaLokasi().then((lok) => { lokasiRekaman = lok; });
  mediaRecorder.ondataavailable = (ev) => { if (ev.data && ev.data.size) potongan.push(ev.data); };
  mediaRecorder.onstop = semuaRekamanBerhenti;
  mediaRecorder.start(1000);

  merekam = true;
  dijeda = false;
  waktuMulai = Date.now();
  totalJeda = 0;
  detik = 0;
  $('#timer').textContent = '00:00';
  $('#btnRekam').classList.add('merekam');
  $('#btnRekam').setAttribute('aria-label', 'Rekaman sedang berjalan');
  $('#btnJeda').hidden = false;
  $('#btnStop').hidden = false;
  $('#formSimpan').hidden = true;
  aturStatus('Sedang merekam… tekan ⏹ bila selesai.');
  mulaiAnalisis(aliran);
  jalanPewaktu();

  mauTulisOtomatis = $('#chkTulis').checked;
  if (mauTulisOtomatis) mulaiTulisOtomatis();
}

function jedaRekam() {
  if (!mediaRecorder || !merekam) return;
  if (!dijeda) {
    mediaRecorder.pause();
    dijeda = true;
    mulaiJeda = Date.now();
    hentikanTulisOtomatis();
    $('#btnJeda').textContent = '▶';
    aturStatus('Rekaman dijeda.');
  } else {
    mediaRecorder.resume();
    totalJeda += Date.now() - mulaiJeda;
    dijeda = false;
    $('#btnJeda').textContent = '⏸';
    aturStatus('Sedang merekam…');
    if ($('#chkTulis').checked) mulaiTulisOtomatis();
  }
}

function hentikanRekam() {
  if (!mediaRecorder || !merekam) return;
  detik = hitungDetik();
  $('#timer').textContent = mmss(detik);
  clearInterval(pewaktu);
  hentikanTulisOtomatis();
  try { mediaRecorder.stop(); } catch (e) {}
  merekam = false;
  dijeda = false;
  if (aliran) { aliran.getTracks().forEach((t) => t.stop()); aliran = null; }
  hentikanAnalisis();
  $('#btnRekam').classList.remove('merekam');
  $('#btnRekam').setAttribute('aria-label', 'Mulai merekam');
  $('#btnJeda').hidden = true;
  $('#btnStop').hidden = true;
  $('#btnJeda').textContent = '⏸';
  aturStatus('Rekaman selesai. Simpan sebagai catatan di bawah.');
}

function semuaRekamanBerhenti() {
  const tipe = (mediaRecorder && mediaRecorder.mimeType) || 'audio/webm';
  blobBaru = new Blob(potongan, { type: tipe.split(';')[0] });
  if (urlBaru) URL.revokeObjectURL(urlBaru);
  urlBaru = URL.createObjectURL(blobBaru);
  $('#audioHasil').src = urlBaru;
  $('#infoAudio').textContent = `Durasi rekaman ${durasiManusia(detik)} · ${Math.max(1, Math.round(blobBaru.size / 1024))} KB`;
  $('#kotakAudio').hidden = false;
  bukaFormSimpan();
}

/* ----- Tulis otomatis (Web Speech API) ----- */
function tulisOtomatisTersedia() { return !!PengenalSuara; }

function mulaiTulisOtomatis() {
  if (!PengenalSuara) {
    aturStatus('Tulis otomatis tidak tersedia di browser ini. Catatan bisa ditulis manual.');
    return;
  }
  try {
    pengenal = new PengenalSuara();
    pengenal.lang = 'id-ID';
    pengenal.continuous = true;
    pengenal.interimResults = true;
    pengenal.onresult = (ev) => {
      let tambahan = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        if (ev.results[i].isFinal) {
          teksOtomatis += ev.results[i][0].transcript.trim() + '\n';
        } else {
          tambahan += ev.results[i][0].transcript;
        }
      }
      const pratinjau = (teksOtomatis + tambahan).replace(/\s+/g, ' ').trim();
      if (pratinjau) aturStatus(`Merekam… “${pratinjau.slice(-70)}”`);
      $('#fCatatan').value = teksOtomatis + tambahan;
    };
    pengenal.onerror = (ev) => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        mauTulisOtomatis = false;
        $('#chkTulis').checked = false;
        toast('Tulis otomatis butuh izin mikrofon dan koneksi internet.');
      }
    };
    pengenal.onend = () => {
      if (merekam && !dijeda && mauTulisOtomatis && $('#chkTulis').checked) {
        try { pengenal.start(); } catch (e) {}
      }
    };
    pengenal.start();
  } catch (e) { /* diabaikan */ }
}

function hentikanTulisOtomatis() {
  if (!pengenal) return;
  try { pengenal.stop(); } catch (e) {}
  pengenal = null;
  const isi = teksOtomatis.trim();
  if (isi) $('#fCatatan').value = isi;
}

/* ----- Form simpan ----- */
let modeForm = 'rekaman'; // 'rekaman' | 'manual'

function bukaFormSimpan() {
  modeForm = 'rekaman';
  $('#judulFormSimpan').textContent = 'Simpan rekaman sebagai catatan';
  $('#fJudul').value = '';
  $('#fJenis').value = 'Rapat';
  $('#fTanggal').value = hariIniISO();
  $('#fTempat').value = '';
  $('#fCatatan').value = teksOtomatis.trim();
  $('#errSimpan').textContent = '';
  $('#formSimpan').hidden = false;
  $('#formSimpan').scrollIntoView({ behavior: 'smooth', block: 'start' });
  setTimeout(() => $('#fJudul').focus(), 250);
}

function bukaFormManual() {
  modeForm = 'manual';
  if (urlBaru) { URL.revokeObjectURL(urlBaru); urlBaru = null; }
  blobBaru = null;
  detik = 0;
  $('#audioHasil').removeAttribute('src');
  $('#audioHasil').load();
  $('#kotakAudio').hidden = true;
  $('#judulFormSimpan').textContent = 'Catatan baru (tanpa rekaman)';
  $('#fJudul').value = '';
  $('#fJenis').value = 'Kantor';
  $('#fTanggal').value = hariIniISO();
  $('#fTempat').value = '';
  $('#fCatatan').value = '';
  $('#errSimpan').textContent = '';
  $('#formSimpan').hidden = false;
  $('#formSimpan').scrollIntoView({ behavior: 'smooth', block: 'start' });
  setTimeout(() => $('#fJudul').focus(), 250);
}

function tutupFormSimpan() {
  $('#formSimpan').hidden = true;
  $('#errSimpan').textContent = '';
  $('#kotakAudio').hidden = true;
  $('#audioHasil').pause?.();
  $('#audioHasil').removeAttribute('src');
  $('#audioHasil').load();
  if (urlBaru) { URL.revokeObjectURL(urlBaru); urlBaru = null; }
  blobBaru = null;
  lokasiRekaman = null;
  detik = 0;
  teksOtomatis = '';
  aturStatus('Tekan tombol mikrofon untuk mulai merekam');
  $('#timer').textContent = '00:00';
}

async function simpanCatatan(ev) {
  ev.preventDefault();
  const judul = $('#fJudul').value.trim();
  if (!judul) {
    $('#errSimpan').textContent = 'Judul catatan belum diisi.';
    $('#fJudul').focus();
    return;
  }
  const item = {
    id: (crypto.randomUUID ? crypto.randomUUID() : `r-${Date.now()}-${Math.random().toString(16).slice(2)}`),
    judul,
    jenis: $('#fJenis').value || 'Lainnya',
    tanggal: $('#fTanggal').value || hariIniISO(),
    tempat: $('#fTempat').value.trim(),
    catatan: $('#fCatatan').value.trim(),
    durasi: modeForm === 'rekaman' ? detik : 0,
    audio: blobBaru || null,
    mime: blobBaru ? blobBaru.type : '',
    lokasi: modeForm === 'rekaman' ? (lokasiRekaman || null) : null,
    dibuat: new Date().toISOString(),
    diubah: new Date().toISOString()
  };
  try {
    await tulisItem(item);
  } catch (e) {
    $('#errSimpan').textContent = 'Gagal menyimpan. Coba lagi.';
    return;
  }
  // Rekaman sudah jadi catatan, bersihkan pemutar sementara.
  $('#kotakAudio').hidden = true;
  $('#audioHasil').pause?.();
  $('#audioHasil').removeAttribute('src');
  $('#audioHasil').load();
  if (urlBaru) { URL.revokeObjectURL(urlBaru); urlBaru = null; }
  blobBaru = null;
  teksOtomatis = '';
  lokasiRekaman = null;
  $('#formSimpan').hidden = true;
  $('#timer').textContent = '00:00';
  aturStatus('Tekan tombol mikrofon untuk mulai merekam');
  await muatData();
  pindahTab('catatan');
  jadwalSinkron(800);
  toast('Catatan tersimpan. Buka tab Laporan untuk mengubahnya jadi laporan.');
}

/* ---------------- Unggah rekaman dari perangkat ---------------- */

const MAKS_UNGGAH = 20 * 1024 * 1024;

/* Baca panjang rekaman dari berkasnya. Kembalikan detik, atau 0 bila tidak terbaca. */
function durasiBerkasAudio(berkas) {
  return new Promise((selesai) => {
    const alamat = URL.createObjectURL(berkas);
    const uji = new Audio();
    let beres = false;
    const akhiri = (nilai) => {
      if (beres) return;
      beres = true;
      try { uji.removeAttribute('src'); uji.load(); } catch (e) { /* diabaikan */ }
      URL.revokeObjectURL(alamat);
      selesai(nilai);
    };
    const hasil = () => akhiri(Number.isFinite(uji.duration) && uji.duration > 0 ? Math.round(uji.duration) : 0);
    uji.preload = 'metadata';
    uji.onloadedmetadata = hasil;
    uji.onerror = () => akhiri(0);
    setTimeout(hasil, 8000);
    uji.src = alamat;
  });
}

function judulDariNamaBerkas(nama) {
  const bersih = String(nama || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (bersih || 'Rekaman').slice(0, 120);
}

function namaRekaman(nama) {
  return /\.(m4a|mp3|wav|ogg|oga|opus|webm|aac|amr|3gp|flac|mp4)$/i.test(String(nama || ''));
}

async function unggahRekaman(berkas) {
  const err = $('#errUnggah');
  const tombol = $('#btnUnggahRekaman');
  if (!err || !tombol) return;
  err.textContent = '';
  if (!berkas) return;
  const tipeBerkas = String(berkas.type || '').toLowerCase();
  if (!tipeBerkas.startsWith('audio') && !namaRekaman(berkas.name)) {
    err.textContent = 'Berkas ini bukan rekaman suara. Pilih berkas MP3, M4A, WAV, OGG, atau WEBM.';
    return;
  }
  if (berkas.size > MAKS_UNGGAH) {
    err.textContent = 'Rekaman lebih dari 20 MB. Potong dulu rekamannya, lalu unggah lagi.';
    return;
  }

  const label = tombol.textContent;
  tombol.disabled = true;
  tombol.textContent = 'Membaca rekaman…';
  try {
    const tipe = tipeTanpaCodec(berkas.type, 'audio/mpeg');
    const isi = new Blob([await berkas.arrayBuffer()], { type: tipe });
    const durasi = await durasiBerkasAudio(isi);
    const kini = new Date().toISOString();
    const item = {
      id: (crypto.randomUUID ? crypto.randomUUID() : `r-${Date.now()}-${Math.random().toString(16).slice(2)}`),
      judul: judulDariNamaBerkas(berkas.name),
      jenis: 'Lainnya',
      tanggal: hariIniISO(),
      tempat: '',
      catatan: '',
      durasi,
      audio: isi,
      mime: tipe,
      lokasi: null,
      dibuat: kini,
      diubah: kini
    };
    await tulisItem(item);
    await muatData();
    renderChips();
    pindahTab('catatan');
    jadwalSinkron(800);
    toast(durasi
      ? `Rekaman ${durasiManusia(durasi)} sudah masuk sebagai catatan.`
      : 'Rekaman sudah masuk sebagai catatan.');
    bukaDetail(item.id);
  } catch (e) {
    console.error('unggah', e);
    err.textContent = 'Rekaman gagal dibaca. Coba pilih berkas lain.';
  } finally {
    tombol.disabled = false;
    tombol.textContent = label;
  }
}

/* ---------------- Detail / edit ---------------- */
function bukaDetail(id) {
  const item = semua.find((x) => x.id === id);
  if (!item) return;
  idDetail = id;
  $('#dJudul').textContent = item.judul || 'Detail catatan';
  $('#dMeta').textContent = `${tanggalIndo(item.tanggal, true)} · ${item.jenis || 'Lainnya'}`;
  $('#eJudul').value = item.judul || '';
  $('#eJenis').value = item.jenis || 'Lainnya';
  $('#eTanggal').value = item.tanggal || hariIniISO();
  $('#eTempat').value = item.tempat || '';
  $('#eCatatan').value = item.catatan || '';
  $('#errDetail').textContent = '';
  perbaruiLokasiDetail(item);
  perbaruiUIArsipDetail(item);

  /* Catatan lama yang baru punya koordinat: lengkapi nama tempatnya sekali. */
  if (item.lokasi && !item.lokasi.nama && !sudahCariNama.has(item.id)) {
    sudahCariNama.add(item.id);
    namaLokasi(item.lokasi).then(async (nama) => {
      if (!nama) return;
      const kini = semua.find((x) => x.id === item.id);
      if (!kini || !kini.lokasi || kini.lokasi.nama) return;
      kini.lokasi = Object.assign({}, kini.lokasi, { nama });
      kini.diubah = new Date().toISOString();
      try { await tulisItem(kini); } catch (e) { return; }
      await muatData();
      if (idDetail === item.id) perbaruiLokasiDetail(semua.find((x) => x.id === item.id));
    });
  }

  siapkanAi(item);

  if (urlDetail) { URL.revokeObjectURL(urlDetail); urlDetail = null; }
  const isiAudio = blobAudio(item);
  if (isiAudio) {
    urlDetail = URL.createObjectURL(isiAudio);
    $('#audioDetail').src = urlDetail;
    $('#kotakAudioDetail').hidden = false;
    $('#kotakAudioLain').hidden = true;
  } else {
    $('#audioDetail').removeAttribute('src');
    $('#audioDetail').load();
    $('#kotakAudioDetail').hidden = true;
    $('#kotakAudioLain').hidden = !item.audioServer;
    $('#infoAudioLain').textContent = item.audioServer
      ? 'Rekaman suara catatan ini tersimpan di perangkat lain. Ambil salinannya agar bisa diputar di sini.'
      : '';
  }
  if (!$('#dlgDetail').open) bukaDialog($('#dlgDetail'));
}

async function simpanDetail(ev) {
  ev.preventDefault();
  const item = semua.find((x) => x.id === idDetail);
  if (!item) return;
  const judul = $('#eJudul').value.trim();
  if (!judul) { $('#errDetail').textContent = 'Judul belum diisi.'; return; }
  item.judul = judul;
  item.jenis = $('#eJenis').value;
  item.tanggal = $('#eTanggal').value || item.tanggal;
  item.tempat = $('#eTempat').value.trim();
  item.catatan = $('#eCatatan').value.trim();
  item.diubah = new Date().toISOString();
  await tulisItem(item);
  tutupDetail();
  await muatData();
  jadwalSinkron(800);
  toast('Perubahan tersimpan.');
}

function tutupDetail() {
  $('#audioDetail').pause?.();
  if (urlDetail) { URL.revokeObjectURL(urlDetail); urlDetail = null; }
  idDetail = null;
  if ($('#dlgDetail').open) tutupDialog($('#dlgDetail'));
}

async function hapusCatatan(id) {
  const item = semua.find((x) => x.id === id);
  if (!item) return;
  if (!confirm(`Hapus catatan “${item.judul}”${item.audio || item.audioServer ? ' beserta rekamannya' : ''}? Tindakan ini tidak bisa dibatalkan.`)) return;
  const sekarang = new Date().toISOString();
  const sisa = Object.assign({}, item, { dihapus: sekarang, diubah: sekarang, audio: null });
  await tulisItem(sisa);
  tutupDetail();
  await muatData();
  jadwalSinkron(600);
  toast('Catatan dihapus.');
}

async function unduhAudio() {
  const item = semua.find((x) => x.id === idDetail);
  const isi = blobAudio(item);
  if (!item || !isi) return;
  const nama = `${slug(item.judul)}-${item.tanggal || 'rekaman'}.${ekstensiAudio(item.mime || isi.type)}`;

  /* iPhone tidak mengunduh lewat tautan biasa; pakai menu bagikan supaya
     rekaman bisa disimpan ke aplikasi File. */
  try {
    const berkas = new File([isi], nama, { type: isi.type || 'audio/mp4' });
    if (navigator.canShare && navigator.canShare({ files: [berkas] })) {
      await navigator.share({ files: [berkas], title: item.judul || 'Rekaman' });
      toast('Pilih “Simpan ke File” untuk menyimpan rekaman.');
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }

  const tautan = document.createElement('a');
  tautan.href = URL.createObjectURL(isi);
  tautan.download = nama;
  document.body.appendChild(tautan);
  tautan.click();
  tautan.remove();
  setTimeout(() => URL.revokeObjectURL(tautan.href), 4000);
  toast(perangkatIOS()
    ? 'Rekaman dibuka di tab baru. Tekan tombol bagikan lalu “Simpan ke File”.'
    : 'Rekaman diunduh ke folder unduhan.');
}

/* == OGG-MULAI ==
   WhatsApp hanya bisa memutar audio berformat M4A/AAC, OGG (Opus), MP3, atau AMR.
   Rekaman dari Chrome di Android berbentuk WebM — WhatsApp menolaknya. Bagian ini
   mengubah rekaman WebM menjadi OGG/Opus (mono) langsung di HP, tanpa server. */

const TABEL_CRC_OGG = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = (i << 24) >>> 0;
    for (let j = 0; j < 8; j++) {
      r = (r & 0x80000000) ? (((r << 1) >>> 0) ^ 0x04c11db7) : ((r << 1) >>> 0);
    }
    t[i] = r >>> 0;
  }
  return t;
})();

function crcOgg(data) {
  let crc = 0;
  for (let i = 0; i < data.length; i++) {
    crc = ((crc << 8) >>> 0) ^ TABEL_CRC_OGG[((crc >>> 24) ^ data[i]) & 0xff];
  }
  return crc >>> 0;
}

function halamanOgg(paketList, opsi) {
  const o = opsi || {};
  const potong = [];
  let panjangIsi = 0;
  paketList.forEach((p) => {
    let sisa = p.length;
    while (sisa >= 255) { potong.push(255); sisa -= 255; }
    potong.push(sisa);
    panjangIsi += p.length;
  });

  const kepala = new Uint8Array(27 + potong.length);
  kepala.set([0x4f, 0x67, 0x67, 0x53, 0]);          // "OggS", versi 0
  kepala[5] = (o.awal ? 0x02 : 0) | (o.akhir ? 0x04 : 0);
  const dv = new DataView(kepala.buffer);
  dv.setUint32(6, (o.granule || 0) >>> 0, true);
  dv.setUint32(10, Math.floor((o.granule || 0) / 4294967296) >>> 0, true);
  dv.setUint32(14, o.seri >>> 0, true);
  dv.setUint32(18, o.nomor >>> 0, true);
  dv.setUint32(22, 0, true);                          // checksum diisi di bawah
  kepala[26] = potong.length;
  kepala.set(potong, 27);

  const hal = new Uint8Array(kepala.length + panjangIsi);
  hal.set(kepala, 0);
  let pos = kepala.length;
  paketList.forEach((p) => { hal.set(p, pos); pos += p.length; });
  new DataView(hal.buffer).setUint32(22, crcOgg(hal), true);
  return hal;
}

function paketOpusHead() {
  const b = new Uint8Array(19);
  b.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]); // "OpusHead"
  const dv = new DataView(b.buffer);
  b[8] = 1;                          // versi
  b[9] = 1;                          // mono
  dv.setUint16(10, 312, true);       // pre-skip
  dv.setUint32(12, 48000, true);     // sample rate masukan
  dv.setInt16(16, 0, true);          // gain
  b[18] = 0;                         // pemetaan kanal
  return b;
}

function paketOpusTags() {
  const vendor = new TextEncoder().encode('Rekaman & Laporan');
  const b = new Uint8Array(8 + 4 + vendor.length + 4);
  b.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73]); // "OpusTags"
  const dv = new DataView(b.buffer);
  dv.setUint32(8, vendor.length, true);
  b.set(vendor, 12);
  dv.setUint32(12 + vendor.length, 0, true);
  return b;
}

/* --- Pembaca berkas WebM (EBML) sederhana: cukup untuk mengambil paket Opus. --- */

function bacaIdEbml(buf, pos) {
  if (pos >= buf.length) return null;
  const b0 = buf[pos];
  if (!b0) return null;
  let panjang = 1;
  let mask = 0x80;
  while (panjang <= 4 && !(b0 & mask)) { mask >>= 1; panjang++; }
  if (panjang > 4 || pos + panjang > buf.length) return null;
  let id = b0;
  for (let i = 1; i < panjang; i++) id = id * 256 + buf[pos + i];
  return { id, panjang };
}

function bacaUkuranEbml(buf, pos) {
  if (pos >= buf.length) return null;
  const b0 = buf[pos];
  if (!b0) return null;
  let panjang = 1;
  let mask = 0x80;
  while (panjang <= 8 && !(b0 & mask)) { mask >>= 1; panjang++; }
  if (panjang > 8 || pos + panjang > buf.length) return null;
  let nilai = b0 & (mask - 1);
  let takTentu = nilai === (mask - 1);
  for (let i = 1; i < panjang; i++) {
    const b = buf[pos + i];
    nilai = nilai * 256 + b;
    if (b !== 0xff) takTentu = false;
  }
  return { nilai, panjang, takTentu };
}

/* Lama satu paket Opus dalam contoh 48 kHz, dibaca dari byte TOC. */
function contohPaketOpus(p) {
  if (!p || !p.length) return 960;
  const konfigurasi = p[0] >> 3;
  let ms;
  if (konfigurasi < 12) ms = [10, 20, 40, 60][konfigurasi & 3];
  else if (konfigurasi < 16) ms = (konfigurasi & 1) ? 20 : 10;
  else ms = [2.5, 5, 10, 20][konfigurasi & 3];
  const kode = p[0] & 3;
  const jumlah = kode === 0 ? 1 : kode === 3 ? (p.length > 1 ? (p[1] & 0x3f) : 1) : 2;
  return Math.round((ms * 48) * Math.max(1, jumlah));
}

function isiEbml(buf, mulai, akhir, kunjungi) {
  let pos = mulai;
  while (pos < akhir) {
    const id = bacaIdEbml(buf, pos);
    if (!id) return;
    const ukuran = bacaUkuranEbml(buf, pos + id.panjang);
    if (!ukuran) return;
    const awalIsi = pos + id.panjang + ukuran.panjang;
    const akhirIsi = ukuran.takTentu ? akhir : Math.min(akhir, awalIsi + ukuran.nilai);
    const lanjut = kunjungi(id.id, awalIsi, akhirIsi);
    if (lanjut === false) return;
    pos = akhirIsi;
    if (ukuran.takTentu) return;
  }
}

/* Kembalikan { opusHead, paket: [Uint8Array], contoh: [n] } dari berkas WebM Opus. */
function bacaWebmOpus(buf) {
  let opusHead = null;
  const paket = [];

  const bacaTrack = (awal, akhir) => {
    let codec = '';
    let privat = null;
    isiEbml(buf, awal, akhir, (id, a, b) => {
      if (id === 0x86) codec = String.fromCharCode.apply(null, buf.subarray(a, b));
      else if (id === 0x63a2) privat = buf.slice(a, b);
      return true;
    });
    if (codec === 'A_OPUS' && privat && privat.length >= 19) opusHead = privat;
  };

  /* Satu blok (SimpleBlock atau Block) bisa berisi satu atau beberapa paket. */
  const bacaBlok = (a, b) => {
    const track = bacaUkuranEbml(buf, a);
    if (!track) return;
    let pos = a + track.panjang;
    if (pos + 3 > b) return;
    const bendera = buf[pos + 2];
    pos += 3;
    const lacing = (bendera & 0x06) >> 1;
    const ukuran = [];

    if (lacing === 0) {
      if (b < pos) return;
      ukuran.push(b - pos);
    } else {
      if (pos >= b) return;
      const jumlah = buf[pos] + 1;
      pos += 1;
      if (lacing === 1) {                       // Xiph
        for (let i = 0; i < jumlah - 1; i++) {
          let n = 0, x;
          do { if (pos >= b) return; x = buf[pos++]; n += x; } while (x === 255);
          ukuran.push(n);
        }
      } else if (lacing === 2) {                // ukuran sama
        const sisa = b - pos;
        const dasar = Math.floor(sisa / jumlah);
        for (let i = 0; i < jumlah; i++) {
          ukuran.push(i === jumlah - 1 ? sisa - dasar * (jumlah - 1) : dasar);
        }
      } else {                                  // EBML
        let sebelum = 0;
        for (let i = 0; i < jumlah - 1; i++) {
          const v = bacaUkuranEbml(buf, pos);
          if (!v) return;
          pos += v.panjang;
          const n = i === 0 ? v.nilai : sebelum + v.nilai - (Math.pow(2, 7 * v.panjang - 1) - 1);
          ukuran.push(n);
          sebelum = n;
        }
      }
      if (lacing !== 2) {
        const terpakai = ukuran.reduce((s, n) => s + n, 0);
        ukuran.push(b - pos - terpakai);
      }
    }

    let q = pos;
    ukuran.forEach((n) => {
      if (n < 0 || q + n > b) return;
      const data = buf.slice(q, q + n);
      if (data.length) paket.push(data);
      q += n;
    });
  };

  /* Telusuri isi satu klaster. Klaster berikutnya (0x1F43B675) menandakan akhir
     klaster ini; posisinya dikembalikan. Klaster dari Chrome berukuran "tak
     tentu", jadi batasnya adalah akhir berkas. */
  const telusuriKlaster = (awal, batas) => {
    let pos = awal;
    while (pos < batas) {
      const id = bacaIdEbml(buf, pos);
      if (!id) return batas;
      const uk = bacaUkuranEbml(buf, pos + id.panjang);
      if (!uk) return batas;
      const isiAwal = pos + id.panjang + uk.panjang;
      if (id.id === 0x1f43b675) return pos;
      const isiAkhir = uk.takTentu ? batas : Math.min(batas, isiAwal + uk.nilai);
      if (id.id === 0xa3) bacaBlok(isiAwal, isiAkhir);
      else if (id.id === 0xa0) {
        isiEbml(buf, isiAwal, isiAkhir, (id2, a2, b2) => {
          if (id2 === 0xa1) bacaBlok(a2, b2);
          return true;
        });
      }
      if (uk.takTentu) return isiAkhir;
      pos = isiAkhir;
    }
    return batas;
  };

  /* Telusuri isi Segment: ambil Tracks, lalu semua klaster sampai habis. */
  const isiSegment = (awal, akhir) => {
    let pos = awal;
    while (pos < akhir) {
      const id = bacaIdEbml(buf, pos);
      if (!id) return;
      const uk = bacaUkuranEbml(buf, pos + id.panjang);
      if (!uk) return;
      const isiAwal = pos + id.panjang + uk.panjang;
      const isiAkhir = uk.takTentu ? akhir : Math.min(akhir, isiAwal + uk.nilai);
      if (id.id === 0x1654ae6b) {
        isiEbml(buf, isiAwal, isiAkhir, (id3, a3, b3) => {
          if (id3 === 0xae) bacaTrack(a3, b3);
          return true;
        });
      } else if (id.id === 0x1f43b675) {
        pos = telusuriKlaster(isiAwal, isiAkhir);
        continue;
      }
      pos = isiAkhir;
      if (uk.takTentu) return;
    }
  };

  isiEbml(buf, 0, buf.length, (id, a, b) => {
    if (id === 0x18538067) { isiSegment(a, b); return false; }
    return true;
  });

  if (!opusHead && paket.length) opusHead = paketOpusHead();
  if (!opusHead || !paket.length) return null;
  return { opusHead, paket, contoh: paket.map(contohPaketOpus) };
}

/* Ubah rekaman WebM (Chrome/Android) menjadi OGG/Opus tanpa mengubah suaranya,
   supaya WhatsApp bisa mengirim dan memutarnya. Kembalikan Blob atau null. */
async function ubahKeOggOpus(blob) {
  let buf;
  try { buf = new Uint8Array(await blob.arrayBuffer()); } catch (e) { return null; }
  let isi;
  try { isi = bacaWebmOpus(buf); } catch (e) { return null; }
  if (!isi) return null;

  const preskip = (isi.opusHead[10] | (isi.opusHead[11] << 8)) || 0;
  const seri = (Math.random() * 0xffffffff) >>> 0;
  const bagian = [];
  bagian.push(halamanOgg([isi.opusHead], { awal: true, seri, nomor: 0, granule: 0 }));
  bagian.push(halamanOgg([paketOpusTags()], { seri, nomor: 1, granule: 0 }));

  let nomor = 2;
  let contoh = preskip;
  let tumpuk = [];
  let ukuranTumpuk = 0;

  const keluarkan = (akhir) => {
    if (!tumpuk.length) return;
    bagian.push(halamanOgg(tumpuk, { seri, nomor: nomor++, granule: contoh, akhir }));
    tumpuk = [];
    ukuranTumpuk = 0;
  };

  isi.paket.forEach((p, i) => {
    contoh += isi.contoh[i];
    tumpuk.push(p);
    ukuranTumpuk += p.length;
    const paketTerakhir = i === isi.paket.length - 1;
    if (paketTerakhir || ukuranTumpuk >= 4000) keluarkan(paketTerakhir);
  });

  return new Blob(bagian, { type: 'audio/ogg' });
}
/* == OGG-SELESAI == */

/* Ubah rekaman apa pun menjadi MP3 mono. MP3 adalah format yang paling
   diterima WhatsApp saat berkas dibagikan dari HP. Kembalikan Blob atau null. */
async function ubahKeMp3(blob, kbps = 32, laju = 0) {
  if (typeof lamejs === 'undefined' || !lamejs.Mp3Encoder) return null;
  const Konteks = window.AudioContext || window.webkitAudioContext;
  if (!Konteks) return null;

  let konteks = null;
  try {
    /* Rekaman panjang diubah pada laju lebih kecil (16 kHz) supaya hemat memori
       dan cepat, tanpa mengurangi kejelasan suara untuk diubah jadi teks. */
    try {
      konteks = laju ? new Konteks({ sampleRate: laju }) : new Konteks();
    } catch (e) {
      konteks = new Konteks();
    }
    const buf = await konteks.decodeAudioData(await blob.arrayBuffer());
    const jumlah = buf.length;
    const kanal = buf.numberOfChannels;
    const campur = new Float32Array(jumlah);
    for (let c = 0; c < kanal; c++) {
      const isi = buf.getChannelData(c);
      for (let i = 0; i < jumlah; i++) campur[i] += isi[i] / kanal;
    }
    const pcm = new Int16Array(jumlah);
    for (let i = 0; i < jumlah; i++) {
      const s = Math.max(-1, Math.min(1, campur[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }

    const bitrate = kbps <= 24 && buf.sampleRate > 24000 ? 32 : kbps;
    const pengenal = new lamejs.Mp3Encoder(1, buf.sampleRate, bitrate);
    const potong = [];
    for (let i = 0; i < pcm.length; i += 1152) {
      const b = pengenal.encodeBuffer(pcm.subarray(i, Math.min(i + 1152, pcm.length)));
      if (b.length) potong.push(new Uint8Array(b));
    }
    const akhir = pengenal.flush();
    if (akhir.length) potong.push(new Uint8Array(akhir));
    if (!potong.length) return null;
    return new Blob(potong, { type: 'audio/mpeg' });
  } catch (e) {
    return null;
  } finally {
    if (konteks) { try { konteks.close(); } catch (e) { /* diabaikan */ } }
  }
}

/* Format yang bisa diputar WhatsApp. */
function formatWaSiap(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return true;
  if (m.includes('mpeg') || m.includes('mp3')) return true;
  if (m.includes('amr')) return true;
  return m.includes('ogg');
}

function tipeTanpaCodec(mime, cadangan) {
  const dasar = String(mime || '').split(';')[0].trim().toLowerCase();
  return dasar || cadangan;
}

/* Ubah rekaman menjadi MP3. Berkas yang sudah MP3 dipakai apa adanya, kecuali
   diminta dikecilkan (untuk transkrip dan arsip rekaman panjang). */
async function buatMp3Rekaman(berkas, durasi, kecilkan) {
  const asli = tipeTanpaCodec((berkas && berkas.type) || '', '');
  const sudahMp3 = asli.includes('mpeg') || asli.includes('mp3');
  if (!kecilkan) return sudahMp3 ? berkas : ubahKeMp3(berkas, 64);
  const panjang = Number(durasi) > BATAS_REKAMAN_PANJANG || (!durasi && berkas.size > 4 * 1024 * 1024);
  if (sudahMp3 && !panjang) return berkas;
  const sangatPanjang = Number(durasi) > 50 * 60 || (!durasi && berkas.size > 12 * 1024 * 1024);
  return ubahKeMp3(berkas, sangatPanjang ? 16 : 32, 16000);
}

/* Simpan berkas ke folder unduhan, atau buka menu bagikan di HP. */
async function simpanAtauBagikanBerkas(berkas, nama, judul, pesanUnduh) {
  try {
    const file = new File([berkas], nama, { type: berkas.type || 'audio/mpeg' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: judul || 'Rekaman' });
      toast('Pilih “Simpan ke File” untuk menyimpan berkas.');
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }
  const tautan = document.createElement('a');
  tautan.href = URL.createObjectURL(berkas);
  tautan.download = nama;
  document.body.appendChild(tautan);
  tautan.click();
  tautan.remove();
  setTimeout(() => URL.revokeObjectURL(tautan.href), 4000);
  toast(pesanUnduh || 'Berkas disimpan di folder unduhan.');
}

/* Simpan berkas ke folder unduhan HP/laptop. */
function simpanBerkas(berkas, nama) {
  const tautan = document.createElement('a');
  tautan.href = URL.createObjectURL(berkas);
  tautan.download = nama;
  document.body.appendChild(tautan);
  tautan.click();
  tautan.remove();
  setTimeout(() => URL.revokeObjectURL(tautan.href), 4000);
}

/* Keterangan satu catatan dalam bentuk laporan, sama seperti ringkasan dari
   tab Laporan: judul laporan, periode, ringkasan, daftar catatan, lalu isi
   catatan yang utuh. Teks ini disalin agar bisa ditempel ke WhatsApp. */
function teksLaporanRekamanWA(item) {
  const adaRekaman = !!(item.audio || item.audioServer);
  const totalDetik = adaRekaman ? (Number(item.durasi) || 0) : 0;
  const baris = [];

  baris.push('*Laporan Rekaman dan Catatan*');
  baris.push(`Periode ${tanggalIndo(item.tanggal, true)}`);
  baris.push('');
  baris.push('*Ringkasan*');
  baris.push(`• 1 catatan${adaRekaman ? ', 1 rekaman suara' : ''}`);
  if (totalDetik) baris.push(`• Total durasi ${durasiManusia(totalDetik)}`);
  baris.push(`• ${item.jenis || 'Lainnya'}: 1`);
  baris.push('');
  baris.push('*Daftar catatan*');
  baris.push(`1. ${item.judul || '(tanpa judul)'} — ${tanggalIndo(item.tanggal)}`);
  if (item.tempat) baris.push(`   Tempat: ${item.tempat}`);
  if (formatLokasi(item.lokasi)) {
    baris.push(`   Lokasi: ${teksLokasi(item.lokasi)}`);
    baris.push(`   Peta: ${petaURL(item.lokasi)}`);
  }
  if (totalDetik) baris.push(`   Durasi: ${mmss(totalDetik)}`);

  const isi = String(item.catatan || '').trim();
  if (isi) {
    baris.push('');
    baris.push('*Isi catatan*');
    baris.push(isi);
  }

  baris.push('');
  baris.push(`Laporan lengkap: ${location.origin}${location.pathname}`);
  return baris.join('\n');
}

/* Kirim berkas rekaman lewat menu bagikan HP: penerima bisa langsung
   memutarnya dari WhatsApp. Bila menu bagikan tidak tersedia, berkas yang
   SUDAH siap WhatsApp (.mp3, .ogg, atau .m4a) disimpan dulu, bukan WebM. */
async function kirimAudioWA() {
  const item = semua.find((x) => x.id === idDetail);
  const isi = blobAudio(item);
  if (!item || !isi) { toast('Catatan ini tidak punya rekaman.'); return; }

  const keterangan = teksLaporanRekamanWA(item);

  const mimeAsli = tipeTanpaCodec(item.mime || isi.type, 'audio/webm');
  const dasar = `${slug(item.judul)}-${item.tanggal || 'rekaman'}`;
  let berkas = null;

  if (formatWaSiap(mimeAsli) && !mimeAsli.includes('ogg')) {
    /* Rekaman HP yang sudah berbentuk M4A/AAC/MP3/AMR: kirim apa adanya. */
    try { berkas = new File([isi], `${dasar}.${ekstensiAudio(mimeAsli)}`, { type: mimeAsli }); } catch (e) { berkas = null; }
  } else {
    /* Rekaman WebM dari Chrome, atau OGG: ubah dulu. MP3 dipilih lebih dahulu
       karena WhatsApp paling sering menolak berkas OGG yang dibagikan dari HP. */
    toast('Menyiapkan rekaman untuk WhatsApp…');
    const mp3 = await ubahKeMp3(isi);
    if (mp3) {
      try { berkas = new File([mp3], `${dasar}.mp3`, { type: 'audio/mpeg' }); } catch (e) { berkas = null; }
    }
    if (!berkas) {
      const ogg = await ubahKeOggOpus(isi);
      if (ogg) {
        try { berkas = new File([ogg], `${dasar}.ogg`, { type: 'audio/ogg' }); } catch (e) { berkas = null; }
      }
    }
  }

  if (!berkas) {
    await unduhAudio();
    toast('Rekaman belum bisa diubah ke format WhatsApp. Berkas asli diunduh.');
    return;
  }

  let bisaBagikan = false;
  try {
    bisaBagikan = !!(navigator.share && navigator.canShare && navigator.canShare({ files: [berkas] }));
  } catch (e) { bisaBagikan = false; }

  if (!bisaBagikan) {
    simpanBerkas(berkas, berkas.name);
    try { await navigator.clipboard.writeText(keterangan); } catch (e) { /* diabaikan */ }
    toast(`Berkas ${berkas.name} tersimpan di folder Unduhan. Di WhatsApp buka Lampiran → Audio, lalu pilih berkas itu.`);
    return;
  }

  try {
    /* Berkas saja: WhatsApp menolak berkas bila ada teks yang ikut dikirim. */
    await navigator.share({ files: [berkas] });
    try { await navigator.clipboard.writeText(keterangan); } catch (e) { /* diabaikan */ }
    toast('Pilih WhatsApp, lalu kirim rekamannya. Teks laporan catatan sudah disalin; tempel sebagai pesan berikutnya.');
  } catch (e) {
    if (e && e.name === 'AbortError') { toast('Pengiriman dibatalkan.'); return; }
    simpanBerkas(berkas, berkas.name);
    try { await navigator.clipboard.writeText(keterangan); } catch (e2) { /* diabaikan */ }
    toast(`Menu bagikan gagal. Berkas ${berkas.name} tersimpan; kirim lewat Lampiran → Audio.`);
  }
}

/* ---------------- Laporan ---------------- */
let htmlLaporan = '';
let ringkasanTerakhir = null;

function awalBulanISO() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-01`;
}

function buatLaporan() {
  const dari = $('#lapDari').value;
  const sampai = $('#lapSampai').value;
  const jenis = $('#lapJenis').value;
  const judul = $('#lapJudul').value.trim() || 'Laporan Rekaman dan Catatan';
  const penyusun = $('#lapPenyusun').value.trim();
  const err = $('#errLaporan');
  err.textContent = '';

  if (!dari || !sampai) { err.textContent = 'Tanggal awal dan akhir belum diisi.'; return; }
  if (dari > sampai) { err.textContent = 'Tanggal awal tidak boleh melewati tanggal akhir.'; return; }

  const dipilih = semua.filter((x) => {
    const t = x.tanggal || '';
    if (t < dari || t > sampai) return false;
    if (jenis !== 'semua' && x.jenis !== jenis) return false;
    return true;
  }).sort((a, b) => String(a.tanggal).localeCompare(String(b.tanggal)) || String(a.dibuat).localeCompare(String(b.dibuat)));

  if (!dipilih.length) {
    err.textContent = 'Belum ada catatan pada periode dan jenis itu. Rekam dulu, lalu simpan sebagai catatan.';
    $('#laporanKertas').hidden = true;
    $('#aksiLaporan').hidden = true;
    ringkasanTerakhir = null;
    return;
  }

  htmlLaporan = kertasHTML(dipilih, { dari, sampai, jenis, judul, penyusun });
  ringkasanTerakhir = { daftar: dipilih, meta: { dari, sampai, jenis, judul, penyusun } };
  $('#laporanKertas').innerHTML = htmlLaporan;
  $('#laporanKertas').hidden = false;
  $('#aksiLaporan').hidden = false;
  $('#laporanKertas').scrollIntoView({ behavior: 'smooth', block: 'start' });
  toast(`Laporan berisi ${dipilih.length} catatan sudah disusun.`);
}

function kertasHTML(daftar, meta) {
  const totalDetik = daftar.reduce((n, x) => n + (Number(x.durasi) || 0), 0);
  const jumlahAudio = daftar.filter((x) => x.audio || x.audioServer).length;
  const perJenis = JENIS
    .map((j) => ({ j, n: daftar.filter((x) => (x.jenis || 'Lainnya') === j).length }))
    .filter((o) => o.n > 0);
  const periode = meta.dari === meta.sampai
    ? tanggalIndo(meta.dari, true)
    : `${tanggalIndo(meta.dari, true)} s.d. ${tanggalIndo(meta.sampai, true)}`;
  const jenisTeks = meta.jenis === 'semua' ? 'Semua jenis' : meta.jenis;

  const baris = daftar.map((x, i) => `<tr>
      <td data-label="No">${i + 1}</td>
      <td data-label="Tanggal">${esc(tanggalIndo(x.tanggal))}</td>
      <td data-label="Judul">${esc(x.judul || '-')}</td>
      <td data-label="Jenis">${esc(x.jenis || 'Lainnya')}</td>
      <td data-label="Tempat">${esc(x.tempat || '-')}</td>
      <td data-label="Durasi">${x.audio || x.audioServer ? esc(mmss(x.durasi)) : '-'}</td>
      <td data-label="Ringkasan">${esc(ringkas(x.catatan, 150)) || '-'}</td>
    </tr>`).join('');

  const lampiran = daftar.map((x, i) => `<div class="lap-lampiran">
      <h4>${i + 1}. ${esc(x.judul || '(tanpa judul)')} — ${esc(tanggalIndo(x.tanggal, true))}</h4>
      <p>${esc((x.catatan || '').trim()) || '<em>Belum ada isi catatan.</em>'}</p>
      ${formatLokasi(x.lokasi)
        ? `<p class="lap-lokasi">📍 Lokasi rekaman: ${esc(teksLokasi(x.lokasi))}`
          + `${x.lokasi.nama ? ` (${esc(formatLokasi(x.lokasi))})` : ''}`
          + `${x.lokasi.akurasi ? ` (±${Number(x.lokasi.akurasi)} m)` : ''} · maps.google.com/?q=${esc(String(x.lokasi.lat))},${esc(String(x.lokasi.lon))}</p>`
        : ''}
    </div>`).join('');

  return `<div class="kertas">
    <div class="lap-kop">
      ${logoData ? `<img src="${logoData}" alt="">` : ''}
      <div>
        <strong>Rekaman &amp; Laporan</strong>
        <span>Arsip catatan suara · ${esc(tanggalIndo(hariIniISO(), true))}</span>
      </div>
    </div>
    <h3 class="lap-judul">${esc(meta.judul)}</h3>
    <p class="lap-sub">Periode ${esc(periode)} · ${esc(jenisTeks)}</p>

    <div class="lap-ringkas">
      <div><span>Jumlah catatan</span><strong>${daftar.length}</strong></div>
      <div><span>Rekaman suara</span><strong>${jumlahAudio}</strong></div>
      <div><span>Total durasi</span><strong>${esc(durasiManusia(totalDetik))}</strong></div>
    </div>

    <h4 class="lap-h3">Komposisi per jenis</h4>
    <p>${perJenis.map((o) => `${esc(o.j)}: <strong>${o.n}</strong>`).join(' · ')}</p>

    <h4 class="lap-h3">Daftar catatan</h4>
    <table class="lap-tabel">
      <thead>
        <tr><th style="width:3%">No</th><th style="width:9%">Tanggal</th><th style="width:20%">Judul</th><th style="width:8%">Jenis</th><th style="width:12%">Tempat</th><th style="width:7%">Durasi</th><th style="width:41%">Ringkasan</th></tr>
      </thead>
      <tbody>${baris}</tbody>
    </table>

    <h4 class="lap-h3">Lampiran: isi catatan</h4>
    ${lampiran}

    <div class="lap-ttd">
      <div>
        <p>Disusun oleh</p>
        <div class="garis"></div>
        <p class="nama">${meta.penyusun ? esc(meta.penyusun) : 'Nama &amp; tanda tangan'}</p>
      </div>
    </div>
  </div>`;
}

function ringkas(teks, batas) {
  const t = String(teks || '').replace(/\s+/g, ' ').trim();
  return t.length > batas ? `${t.slice(0, batas - 1)}…` : t;
}

/* Menyusun isi laporan menjadi lembar-lembar A4 berukuran tetap, supaya tiap
   halaman punya kaki halaman sendiri (keterangan kecil + nomor halaman). */
function paginasiLembar(lapisan, kakiKiri) {
  const kertas = lapisan.querySelector('.kertas');
  const bagian = Array.from(kertas ? kertas.children : []);
  lapisan.innerHTML = '';

  let isi = null;
  const lembarBaru = () => {
    const lembar = document.createElement('div');
    lembar.className = 'lembar';
    const badan = document.createElement('div');
    badan.className = 'lembar-isi';
    const kaki = document.createElement('div');
    kaki.className = 'lembar-kaki';
    const kiri = document.createElement('span');
    kiri.textContent = kakiKiri;
    const kanan = document.createElement('span');
    kaki.appendChild(kiri);
    kaki.appendChild(kanan);
    lembar.appendChild(badan);
    lembar.appendChild(kaki);
    lapisan.appendChild(lembar);
    isi = badan;
  };
  lembarBaru();

  const penuh = () => isi.scrollHeight > isi.clientHeight + 1;
  const jumlahLembar = () => lapisan.children.length;

  const badanTabelBaru = (asli, kepala) => {
    const tabel = asli.cloneNode(false);
    if (kepala) tabel.appendChild(kepala.cloneNode(true));
    const badan = document.createElement('tbody');
    tabel.appendChild(badan);
    isi.appendChild(tabel);
    return badan;
  };

  /* Satu lampiran yang lebih tinggi dari satu halaman dipecah per kata,
     supaya isinya tidak terpotong. */
  const pecahLampiran = (blok) => {
    if (!penuh()) return;
    const par = blok.querySelector('p');
    if (!par) return;
    const kepala = blok.querySelector('h4');
    let sisa = (par.textContent || '').split(/\s+/).filter(Boolean);
    let pertama = true;
    while (sisa.length) {
      let potong = blok;
      if (!pertama) {
        potong = document.createElement('div');
        potong.className = 'lap-lampiran';
        if (kepala) {
          const h = document.createElement('h4');
          h.textContent = `${kepala.textContent} (lanjutan)`;
          potong.appendChild(h);
        }
        potong.appendChild(document.createElement('p'));
        isi.appendChild(potong);
      }
      const p = potong.querySelector('p');
      let rendah = 1;
      let tinggi = sisa.length;
      let muat = 0;
      while (rendah <= tinggi) {
        const tengah = (rendah + tinggi) >> 1;
        p.textContent = sisa.slice(0, tengah).join(' ');
        if (penuh()) tinggi = tengah - 1;
        else { muat = tengah; rendah = tengah + 1; }
      }
      if (!muat) {
        if (pertama) { p.textContent = sisa.join(' '); return; }
        if (isi.children.length <= 1) muat = 1;
        else { potong.remove(); lembarBaru(); continue; }
      }
      p.textContent = sisa.slice(0, muat).join(' ');
      sisa = sisa.slice(muat);
      pertama = false;
      if (sisa.length) lembarBaru();
    }
  };

  for (const blok of bagian) {
    if (blok.tagName === 'TABLE') {
      const kepala = blok.querySelector('thead');
      let badan = badanTabelBaru(blok, kepala);
      if (penuh() && jumlahLembar() > 1) {
        isi.removeChild(badan.parentNode);
        lembarBaru();
        badan = badanTabelBaru(blok, kepala);
      }
      for (const tr of Array.from(blok.querySelectorAll('tbody tr'))) {
        badan.appendChild(tr);
        if (!penuh()) continue;
        badan.removeChild(tr);
        lembarBaru();
        badan = badanTabelBaru(blok, kepala);
        badan.appendChild(tr);
      }
      continue;
    }
    isi.appendChild(blok);
    if (!penuh()) continue;
    if (isi.children.length > 1) {
      isi.removeChild(blok);
      lembarBaru();
      isi.appendChild(blok);
    }
    pecahLampiran(blok);
  }

  const semua = Array.from(lapisan.querySelectorAll('.lembar'));
  semua.forEach((lembar, i) => {
    lembar.querySelector('.lembar-kaki span:last-child').textContent = `Halaman ${i + 1} dari ${semua.length}`;
  });
}

function cetakLaporan() {
  if (!htmlLaporan) { toast('Buat laporan dulu.'); return; }
  const ios = perangkatIOS();

  /* Aplikasi yang dibuka dari ikon Home Screen di iPhone tidak bisa
     memunculkan jendela cetak; laporan dibuka di tab Safari sebagai gantinya. */
  if (ios && modeMandiri()) {
    toast('Cetak dari ikon Home Screen belum didukung. Laporan dibuka di tab baru — tekan Bagikan → Cetak.');
    unduhHTML({ buka: true });
    return;
  }

  const lapisan = $('#lapisanCetak');
  lapisan.innerHTML = htmlLaporan;
  document.documentElement.classList.toggle('cetak-ios', ios);
  const judulKaki = ($('#lapJudul').value.trim() || 'Laporan').slice(0, 60);
  paginasiLembar(lapisan, `Rekaman & Laporan · ${judulKaki} · dicetak ${tanggalIndo(hariIniISO(), true)}`);
  const bereskan = () => { lapisan.innerHTML = ''; window.removeEventListener('afterprint', bereskan); };
  window.addEventListener('afterprint', bereskan);
  setTimeout(bereskan, 120000);
  setTimeout(() => window.print(), 120);
}

function unduhHTML(opsi) {
  if (!htmlLaporan) { toast('Buat laporan dulu.'); return; }
  const gaya = `
    body{font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#eef2f8;margin:0;padding:24px;color:#26324a}
    .kertas{background:#fff;max-width:800px;margin:0 auto;padding:32px;border-radius:12px;box-shadow:0 8px 24px rgba(15,44,92,.08);font-size:12.5px;line-height:1.6}
    .lap-kop{display:flex;align-items:center;gap:12px;border-bottom:2px solid #0f2c5c;padding-bottom:12px}
    .lap-kop img{width:44px;height:44px;border-radius:10px}
    .lap-kop strong{display:block;font-size:14px;color:#0f2c5c}
    .lap-kop span{display:block;font-size:11px;color:#6b7a92}
    .lap-judul{text-align:center;margin:18px 0 4px;font-size:16px;color:#0f2c5c;text-transform:uppercase}
    .lap-sub{text-align:center;font-size:11.5px;color:#6b7a92;margin:0 0 16px}
    .lap-ringkas{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:16px}
    .lap-ringkas div{background:#f4f7fc;border:1px solid #e6edf7;border-radius:10px;padding:9px 10px}
    .lap-ringkas span{display:block;font-size:9.5px;text-transform:uppercase;letter-spacing:.5px;color:#6b7a92;font-weight:700}
    .lap-ringkas strong{font-size:16px;color:#0f2c5c}
    .lap-h3{font-size:12px;text-transform:uppercase;letter-spacing:.4px;color:#0f2c5c;margin:18px 0 8px;border-left:3px solid #e8b33c;padding-left:8px}
    table.lap-tabel{width:100%;border-collapse:collapse;font-size:11px}
    table.lap-tabel th,table.lap-tabel td{border:1px solid #dbe4f0;padding:6px 7px;text-align:left;vertical-align:top}
    table.lap-tabel th{background:#eef3fb;color:#0f2c5c;font-size:10px;text-transform:uppercase}
    .lap-lampiran{border:1px solid #e6edf7;border-radius:10px;padding:10px 12px;margin-bottom:8px;background:#fbfcfe}
    .lap-lampiran h4{margin:0 0 4px;font-size:11.5px;color:#0f2c5c}
    .lap-lampiran p{margin:0;white-space:pre-wrap;font-size:11px;line-height:1.6}
    .lap-lokasi{white-space:normal !important;font-size:10.5px;color:#6b7a92;margin-top:4px !important}
    .lap-ttd{display:flex;justify-content:flex-end;margin-top:26px}
    .lap-ttd div{text-align:center;font-size:11.5px;min-width:210px}
    .lap-ttd .garis{height:64px}
    .lap-ttd .nama{border-top:1px solid #9fb0c8;padding-top:4px;font-weight:700}
    /* Di layar HP tabel disusun sebagai kartu agar tidak terpotong */
    @media screen and (max-width:560px){
      .kertas{padding:16px;border-radius:14px}
      .lap-judul{font-size:13.5px;line-height:1.4}
      .lap-ringkas{grid-template-columns:1fr}
      .lap-ringkas div{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px}
      .lap-ringkas span{font-size:9.5px;margin:0}
      .lap-ringkas strong{font-size:14px}
      table.lap-tabel{display:block;width:100%}
      table.lap-tabel thead{display:none}
      table.lap-tabel tbody{display:flex;flex-direction:column;gap:8px}
      table.lap-tabel tr{display:block;border:1px solid #dbe4f0;border-radius:10px;padding:8px 10px;background:#fbfcfe}
      table.lap-tabel td{display:flex;gap:10px;border:none;padding:3px 0;font-size:11.5px;line-height:1.45}
      table.lap-tabel td::before{content:attr(data-label);flex:0 0 78px;font-size:9.5px;font-weight:700;letter-spacing:.3px;text-transform:uppercase;color:#6b7a92;padding-top:2px}
      table.lap-tabel td[data-label="No"]{display:none}
      .lap-lampiran{padding:10px}
    }
    /* Lembar bercetak: tiap halaman punya kaki sendiri (keterangan + nomor) */
    #lapisanCetak{position:fixed;left:-20000px;top:0;width:182mm;visibility:hidden}
    #lapisanCetak .lembar{height:266.5mm;display:flex;flex-direction:column;overflow:hidden}
    #lapisanCetak .lembar-isi{flex:1 1 auto;overflow:hidden;font-size:11px;line-height:1.55}
    #lapisanCetak .lembar-kaki{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-top:3mm;padding-top:2mm;border-top:1px solid #c3ccd9;font-size:8.6px;line-height:1.35;color:#5c6b84}
    #lapisanCetak .lembar-kaki span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #lapisanCetak .lembar-kaki span:last-child{flex:0 0 auto;font-weight:700;color:#0f2c5c}
    #lapisanCetak .lap-judul{font-size:14px}
    #lapisanCetak table.lap-tabel{display:table;width:100%;table-layout:fixed;border-collapse:collapse;font-size:9.8px}
    #lapisanCetak table.lap-tabel thead{display:table-header-group}
    #lapisanCetak table.lap-tabel tbody{display:table-row-group}
    #lapisanCetak table.lap-tabel tr{display:table-row}
    #lapisanCetak table.lap-tabel th,#lapisanCetak table.lap-tabel td{display:table-cell;border:1px solid #9aa7b8;padding:5px 6px;font-size:9.8px;line-height:1.45;text-align:left;vertical-align:top}
    #lapisanCetak table.lap-tabel th{background:#eef1f5;color:#0f2c5c}
    #lapisanCetak .lap-ringkas{grid-template-columns:repeat(3,1fr)}
    #lapisanCetak .lap-ringkas div{display:block;background:#f7f9fc;border-color:#b9c3d1}
    #lapisanCetak .lap-lampiran{background:#fff}
    #lapisanCetak .lap-kop img{width:38px;height:38px}
    html.cetak-ios #lapisanCetak{width:178mm}
    html.cetak-ios #lapisanCetak .lembar{height:252mm}
    @media print{
      @page{size:A4;margin:15mm 14mm}
      @supports (-webkit-touch-callout:none){@page{size:A4;margin:10mm}}
      body{background:#fff;padding:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      body > .kertas{display:none !important}
      #lapisanCetak{display:block !important;position:static;left:auto;top:auto;visibility:visible;width:auto}
      #lapisanCetak .lembar{break-after:page;page-break-after:always}
      #lapisanCetak .lembar:last-child{break-after:auto;page-break-after:auto}
      html.cetak-gagal body > .kertas{display:block !important}
      html.cetak-gagal #lapisanCetak{display:none !important}
    }
  `;

  /* Nomor halaman disusun saat file HTML dibuka, memakai fungsi paginasi yang
     sama dengan cetak langsung. Bila gagal, laporan tetap tercetak utuh. */
  const kaki = `Rekaman & Laporan · ${($('#lapJudul').value.trim() || 'Laporan').slice(0, 60)} · dicetak ${tanggalIndo(hariIniISO(), true)}`;
  const skrip = '(function(){'
    + 'var paginasi=' + paginasiLembar.toString() + ';'
    + 'var ua=navigator.userAgent||"";'
    + 'var ios=/iP(hone|ad|od)/.test(ua)||(/Macintosh/.test(ua)&&navigator.maxTouchPoints>1);'
    + 'if(ios)document.documentElement.className="cetak-ios";'
    + 'function siapkan(){'
    + 'var lapisan=document.getElementById("lapisanCetak");'
    + 'var asli=document.querySelector("body > .kertas");'
    + 'if(!lapisan||!asli)return;'
    + 'lapisan.appendChild(asli.cloneNode(true));'
    + 'try{paginasi(lapisan,' + JSON.stringify(kaki) + ');}'
    + 'catch(e){lapisan.innerHTML="";document.documentElement.className+=" cetak-gagal";}'
    + '}'
    + 'if(document.readyState==="complete")setTimeout(siapkan,80);'
    + 'else window.addEventListener("load",function(){setTimeout(siapkan,80);});'
    + '})();';

  const dokumen = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc($('#lapJudul').value.trim() || 'Laporan')}</title><style>${gaya}</style></head><body>${htmlLaporan}<div id="lapisanCetak" aria-hidden="true"></div><script>${skrip}<\/script></body></html>`;
  const alamat = URL.createObjectURL(new Blob([dokumen], { type: 'text/html;charset=utf-8' }));
  if (opsi && opsi.buka === true) {
    const jendela = window.open(alamat, '_blank');
    setTimeout(() => URL.revokeObjectURL(alamat), 60000);
    if (!jendela) toast('Laporan tidak bisa dibuka otomatis. Pakai tombol “Unduh laporan (.html)” lalu cetak dari situ.');
    return;
  }
  const tautan = document.createElement('a');
  tautan.href = alamat;
  tautan.download = `laporan-${slug($('#lapJudul').value.trim() || 'catatan')}-${$('#lapDari').value || ''}.html`;
  document.body.appendChild(tautan);
  tautan.click();
  tautan.remove();
  setTimeout(() => URL.revokeObjectURL(alamat), 4000);
  toast('Laporan diunduh. Bisa dibuka di browser lalu dicetak.');
}

/* ---------------- Ringkasan lewat WhatsApp ---------------- */

/* Ringkasan singkat untuk dikirim lewat pesan: judul, angka utama, lalu
   daftar catatan yang dipangkas agar muat dalam satu pesan. */
function teksRingkasanWA() {
  if (!ringkasanTerakhir) return '';
  const { daftar, meta } = ringkasanTerakhir;
  const totalDetik = daftar.reduce((n, x) => n + (Number(x.durasi) || 0), 0);
  const jumlahAudio = daftar.filter((x) => x.audio || x.audioServer).length;
  const periode = meta.dari === meta.sampai
    ? tanggalIndo(meta.dari, true)
    : `${tanggalIndo(meta.dari, true)} – ${tanggalIndo(meta.sampai, true)}`;
  const perJenis = JENIS
    .map((j) => ({ j, n: daftar.filter((x) => (x.jenis || 'Lainnya') === j).length }))
    .filter((o) => o.n > 0);

  const baris = [];
  baris.push(`*${meta.judul || 'Laporan Rekaman'}*`);
  baris.push(`Periode ${periode}`);
  if (meta.jenis && meta.jenis !== 'semua') baris.push(`Jenis: ${meta.jenis}`);
  baris.push('');
  baris.push('*Ringkasan*');
  baris.push(`• ${daftar.length} catatan${jumlahAudio ? `, ${jumlahAudio} rekaman suara` : ''}`);
  if (totalDetik) baris.push(`• Total durasi ${durasiManusia(totalDetik)}`);
  if (perJenis.length) baris.push(`• ${perJenis.map((o) => `${o.j}: ${o.n}`).join(' · ')}`);
  baris.push('');
  baris.push('*Daftar catatan*');

  /* Satu baris per catatan, seperti bentuk laporan yang biasa dipakai.
     Semua catatan ikut, tidak dibatasi sepuluh seperti sebelumnya. */
  const batas = 60000;
  let dipakai = 0;
  for (const x of daftar) {
    const satu = `${dipakai + 1}. ${x.judul || '(tanpa judul)'} — ${tanggalIndo(x.tanggal)}`;
    if (baris.join('\n').length + satu.length > batas) break;
    baris.push(satu);
    dipakai++;
  }
  const sisa = daftar.length - dipakai;
  if (sisa > 0) baris.push(`…dan ${sisa} catatan lain. Pesannya terlalu panjang untuk satu kali kirim; buka laporan lengkap di aplikasi.`);

  if (meta.penyusun) {
    baris.push('');
    baris.push(`Disusun oleh: ${meta.penyusun}`);
  }
  baris.push('');
  baris.push(`Laporan lengkap: ${location.origin}${location.pathname}`);
  return baris.join('\n');
}

async function kirimRingkasanWA() {
  if (!ringkasanTerakhir) { toast('Buat laporan dulu.'); return; }
  const teks = teksRingkasanWA();

  /* Di HP, menu bagikan paling aman: tidak diblokir dan langsung menuju WhatsApp. */
  if (navigator.share) {
    try {
      await navigator.share({ text: teks });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') { toast('Pengiriman dibatalkan.'); return; }
    }
  }

  let jendela = null;
  try { jendela = window.open('https://wa.me/?text=' + encodeURIComponent(teks), '_blank'); } catch (e) { jendela = null; }
  if (jendela) {
    toast('WhatsApp dibuka. Pilih tujuan, lalu kirim ringkasannya.');
    return;
  }
  try {
    await navigator.clipboard.writeText(teks);
    toast('Ringkasan disalin. Tempel di WhatsApp.');
  } catch (e) {
    toast('WhatsApp tidak bisa dibuka. Coba dari HP.');
  }
}

/* ---------------- Navigasi tab ---------------- */
function pindahTab(nama) {
  $$('.ruang-btn').forEach((b) => {
    const aktif = b.dataset.tab === nama;
    b.classList.toggle('is-active', aktif);
    b.setAttribute('aria-selected', aktif ? 'true' : 'false');
  });
  ['rekam', 'catatan', 'laporan'].forEach((n) => { $(`#pane-${n}`).hidden = n !== nama; });
  if (nama === 'catatan') renderChips();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------------- Pembaruan aplikasi ---------------- */

/* Versi terbaru dibaca dari app.js di server, jadi tidak ada berkas tambahan
   yang bisa lupa diperbarui. */
let waktuCekVersi = 0;

function versiAngka(nilai) {
  return String(nilai || '').split('.').map((n) => parseInt(n, 10) || 0);
}

function versiLebihBaru(baru, dipakai) {
  const a = versiAngka(baru);
  const b = versiAngka(dipakai);
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const kiri = a[i] || 0;
    const kanan = b[i] || 0;
    if (kiri !== kanan) return kiri > kanan;
  }
  return false;
}

async function versiTerbaruServer() {
  try {
    const res = await fetch(`app.js?cek=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return '';
    const teks = await res.text();
    const cocok = teks.match(/VERSI_APLIKASI\s*=\s*'([0-9]+(?:\.[0-9]+)*)'/);
    return cocok ? cocok[1] : '';
  } catch (e) {
    return '';
  }
}

function tampilkanTombolUpdate(ada) {
  const atas = $('#btnUpdate');
  if (atas) atas.hidden = !ada;
  const setelan = $('#btnPerbaruiAplikasi');
  if (setelan) setelan.hidden = !ada;
}

async function periksaPembaruan(diam) {
  waktuCekVersi = Date.now();
  const info = $('#infoPembaruan');
  const tombol = $('#btnPeriksaPembaruan');
  const label = tombol ? tombol.textContent : '';
  if (!diam && tombol) {
    tombol.disabled = true;
    tombol.textContent = 'Memeriksa…';
    if (info) info.textContent = 'Menghubungi server…';
  }
  const baru = await versiTerbaruServer();
  if (!diam && tombol) {
    tombol.disabled = false;
    tombol.textContent = label;
  }
  if (!baru) {
    if (info && !diam) info.textContent = 'Tidak bisa memeriksa. Sambungkan internet lalu coba lagi.';
    return;
  }
  if (versiLebihBaru(baru, VERSI_APLIKASI)) {
    tampilkanTombolUpdate(true);
    if (info) info.textContent = `Versi baru tersedia: v${baru}. Yang terpasang v${VERSI_APLIKASI}. Tekan Perbarui sekarang — tidak perlu memasang ulang.`;
    if (diam) toast(`Versi baru v${baru} tersedia. Ketuk tombol ⬆️ di atas untuk memperbarui.`);
  } else {
    tampilkanTombolUpdate(false);
    if (info) info.textContent = `Aplikasi sudah versi terbaru (v${VERSI_APLIKASI}).`;
  }
}

async function perbaruiAplikasi() {
  const tombol = $('#btnPerbaruiAplikasi');
  const label = tombol ? tombol.textContent : '';
  const info = $('#infoPembaruan');
  if (tombol) { tombol.disabled = true; tombol.textContent = 'Memperbarui…'; }
  if (info) info.textContent = 'Mengambil versi baru…';
  try {
    if ('serviceWorker' in navigator) {
      const daftar = await navigator.serviceWorker.getRegistrations();
      for (const reg of daftar) {
        try { await reg.update(); } catch (e) { /* diabaikan */ }
        if (reg.waiting) {
          try { reg.waiting.postMessage({ tipe: 'pakai-baru' }); } catch (e) { /* diabaikan */ }
        }
      }
    }
    if (window.caches) {
      const kunci = await caches.keys();
      await Promise.all(kunci.map((k) => caches.delete(k)));
    }
  } catch (e) {
    /* tetap muat ulang */
  }
  if (tombol) { tombol.disabled = false; tombol.textContent = label; }
  location.reload();
}

/* ---------------- Awal ---------------- */
async function mulai() {
  const d = new Date();
  $('#tglHariIni').textContent = `${d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
  const infoVersi = $('#infoVersi');
  if (infoVersi) infoVersi.textContent = 'v' + VERSI_APLIKASI;

  siapkanGelombang();
  isiPilihanJenis($('#fJenis'), false);
  isiPilihanJenis($('#eJenis'), false);
  isiPilihanJenis($('#lapJenis'), true);
  $('#lapDari').value = awalBulanISO();
  $('#lapSampai').value = hariIniISO();
  $('#fTanggal').value = hariIniISO();

  if (!tulisOtomatisTersedia()) {
    $('#chkTulis').disabled = true;
    $('#infoTulis').textContent = 'Browser ini tidak mendukung tulis otomatis. Isi catatan tetap bisa ditulis manual setelah rekaman selesai.';
  }

  try {
    db = await bukaDB();
  } catch (e) {
    toast('Penyimpanan browser tidak bisa dibuka. Rekaman mungkin tidak tersimpan.');
  }

  /* Minta izin penyimpanan permanen supaya Safari tidak menghapus catatan. */
  try {
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
  } catch (e) { /* diabaikan */ }
  await muatData();
  renderChips();
  muatSinkronLokal();
  if (sinkron) jadwalSinkron(1500);
  await siapkanArsipLokal();

  // Logo untuk kop laporan (disematkan agar file laporan tetap utuh).
  try {
    const res = await fetch('icons/icon-192.png');
    const blob = await res.blob();
    logoData = await new Promise((selesai) => {
      const r = new FileReader();
      r.onload = () => selesai(String(r.result));
      r.onerror = () => selesai('');
      r.readAsDataURL(blob);
    });
  } catch (e) { logoData = ''; }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  /* Periksa versi baru tanpa mengganggu: saat aplikasi dibuka,
     dan saat kembali dari latar belakang (paling sering 5 menit sekali). */
  setTimeout(() => periksaPembaruan(true), 4000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (Date.now() - waktuCekVersi < 5 * 60 * 1000) return;
    periksaPembaruan(true);
  });
}

/* ---------------- Pendengar peristiwa ---------------- */
$('#btnRekam').addEventListener('click', () => {
  if (merekam) { hentikanRekam(); } else { mulaiRekam(); }
});
$('#btnJeda').addEventListener('click', jedaRekam);
$('#btnStop').addEventListener('click', hentikanRekam);
$('#formSimpan').addEventListener('submit', simpanCatatan);
$('#btnBatalSimpan').addEventListener('click', tutupFormSimpan);
$('#btnTambahTanpaRekaman').addEventListener('click', bukaFormManual);
$('#btnUnggahRekaman').addEventListener('click', () => {
  $('#fUnggahRekaman').value = '';
  $('#fUnggahRekaman').click();
});
$('#fUnggahRekaman').addEventListener('change', (ev) => {
  const berkas = ev.target.files && ev.target.files[0];
  unggahRekaman(berkas);
});
$('#chkTulis').addEventListener('change', (ev) => {
  mauTulisOtomatis = ev.target.checked;
  if (merekam && !dijeda) {
    if (mauTulisOtomatis) mulaiTulisOtomatis(); else hentikanTulisOtomatis();
  }
});

$$('.ruang-btn').forEach((b) => b.addEventListener('click', () => pindahTab(b.dataset.tab)));
$('#btnKeRekam').addEventListener('click', () => pindahTab('rekam'));

$('#cari').addEventListener('input', (ev) => { kunciCari = ev.target.value.trim(); renderDaftar(); });
$('#chips').addEventListener('click', (ev) => {
  const chip = ev.target.closest('.chip');
  if (!chip) return;
  jenisAktif = chip.dataset.jenis;
  renderChips();
  renderDaftar();
});
$('#daftar').addEventListener('click', (ev) => {
  const kartu = ev.target.closest('.kartu');
  if (kartu) bukaDetail(kartu.dataset.id);
});
$('#daftarTerakhir').addEventListener('click', (ev) => {
  const kartu = ev.target.closest('.kartu');
  if (kartu) bukaDetail(kartu.dataset.id);
});

$('#formDetail').addEventListener('submit', simpanDetail);
$('#btnTutupDetail').addEventListener('click', tutupDetail);
$('#btnBatalDetail').addEventListener('click', tutupDetail);
$('#btnHapus').addEventListener('click', () => { if (idDetail) hapusCatatan(idDetail); });
$('#btnUnduhAudio').addEventListener('click', unduhAudio);
$('#btnBuatMp3').addEventListener('click', buatMp3Detail);
$('#btnKirimAudioWA').addEventListener('click', kirimAudioWA);
$('#btnKirimArsip').addEventListener('click', kirimKeArsip);
$('#btnUnduhArsip').addEventListener('click', unduhDariArsipDetail);
$('#btnArsipTampil').addEventListener('click', () => {
  arsipTersembunyi = !arsipTersembunyi;
  perbaruiUIArsip();
});
$('#btnArsipSalin').addEventListener('click', salinKodeArsip);
$('#btnArsipBuka').addEventListener('click', bukaArsipDenganKode);
$('#daftarArsip').addEventListener('click', aksiDaftarArsip);

$('#btnTandaiLokasi').addEventListener('click', async () => {
  const item = semua.find((x) => x.id === idDetail);
  if (!item) return;
  const tombol = $('#btnTandaiLokasi');
  const labelAsli = tombol.textContent;
  tombol.disabled = true;
  tombol.textContent = 'Mencari lokasi…';
  const lok = await mintaLokasi();
  tombol.disabled = false;
  tombol.textContent = labelAsli;
  if (!lok) {
    toast('Lokasi tidak didapat. Izinkan akses lokasi untuk aplikasi ini, lalu coba lagi.');
    return;
  }
  item.lokasi = lok;
  item.diubah = new Date().toISOString();
  await tulisItem(item);
  await muatData();
  perbaruiLokasiDetail(semua.find((x) => x.id === idDetail));
  jadwalSinkron(700);
  toast('Lokasi catatan ditandai.');
});

$('#btnHapusLokasi').addEventListener('click', async () => {
  const item = semua.find((x) => x.id === idDetail);
  if (!item || !item.lokasi) return;
  if (!confirm('Hapus tanda lokasi pada catatan ini?')) return;
  delete item.lokasi;
  item.diubah = new Date().toISOString();
  await tulisItem(item);
  await muatData();
  perbaruiLokasiDetail(semua.find((x) => x.id === idDetail));
  jadwalSinkron(700);
  toast('Tanda lokasi dihapus.');
});

$('#btnBuatLaporan').addEventListener('click', buatLaporan);
$('#btnCetak').addEventListener('click', cetakLaporan);
$('#btnKirimWA').addEventListener('click', kirimRingkasanWA);
$('#btnUnduhHtml').addEventListener('click', unduhHTML);

$('#btnBantuan').addEventListener('click', () => bukaDialog($('#dlgBantuan')));
$('#btnTutupBantuan').addEventListener('click', () => tutupDialog($('#dlgBantuan')));
$('#btnSetelan').addEventListener('click', () => {
  perbaruiInfoCadangan();
  perbaruiUIArsip();
  muatDaftarArsip();
  bukaDialog($('#dlgSetelan'));
});
$('#btnAiBuka').addEventListener('click', () => bukaBagianAi($('#aiIsi').hidden));
$('#btnAiTranskrip').addEventListener('click', aiTranskrip);
$('#btnAiJalan').addEventListener('click', aiJalankan);
$('#btnAiGanti').addEventListener('click', aiGantiCatatan);
$('#btnAiSimpan').addEventListener('click', aiSimpanCatatan);
$('#btnAiSalin').addEventListener('click', aiSalin);
$('#aiMode').addEventListener('change', () => {
  $('#aiBahasaWrap').hidden = $('#aiMode').value !== 'terjemah';
});
$('#btnPeriksaPembaruan').addEventListener('click', () => periksaPembaruan(false));
$('#btnPerbaruiAplikasi').addEventListener('click', perbaruiAplikasi);
$('#btnUpdate').addEventListener('click', () => {
  bukaDialog($('#dlgSetelan'));
  perbaruiAplikasi();
});
$('#btnCadangkan').addEventListener('click', cadangkanSemua);
$('#fPulihkan').addEventListener('change', (ev) => {
  const berkas = ev.target.files && ev.target.files[0];
  pulihkanCadangan(berkas);
});
$('#btnTutupSetelan').addEventListener('click', () => tutupDialog($('#dlgSetelan')));
$('#btnBuatKode').addEventListener('click', buatKodeSinkronBaru);
$('#btnHubungkan').addEventListener('click', hubungkanSinkron);
$('#btnLihatKode').addEventListener('click', () => {
  kodeTersembunyi = !kodeTersembunyi;
  perbaruiUISinkron();
});
$('#btnSalinKode').addEventListener('click', salinKodeSinkron);
$('#btnSinkronSekarang').addEventListener('click', () => sinkronkan({ diam: false }));
$('#btnSinkron').addEventListener('click', () => sinkronkan({ diam: false }));
$('#btnMatikanSinkron').addEventListener('click', matikanSinkron);
$('#btnAmbilAudio').addEventListener('click', ambilAudioKeSini);
window.addEventListener('online', () => { if (sinkron) jadwalSinkron(500); });

/* ---------------- Sinkron antar HP (enkripsi ujung ke ujung) ---------------- */

const ALFABET_KODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const KUNCI_LOKAL = 'rekaman-sinkron-v1';
const MAKS_AUDIO = 20 * 1024 * 1024;

function normalKode(nilai) {
  return String(nilai || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function rapikanKode(nilai) {
  return normalKode(nilai).replace(/(.{4})(?=.)/g, '$1-');
}

function buatKodeBaru() {
  const acak = new Uint8Array(24);
  crypto.getRandomValues(acak);
  let hasil = '';
  for (let i = 0; i < acak.length; i++) hasil += ALFABET_KODE[acak[i] % 32];
  return rapikanKode(hasil);
}

function hexDari(penyangga) {
  return Array.from(new Uint8Array(penyangga))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function b64(penyangga) {
  const byte = new Uint8Array(penyangga);
  let teks = '';
  for (let i = 0; i < byte.length; i += 0x8000) {
    teks += String.fromCharCode.apply(null, byte.subarray(i, i + 0x8000));
  }
  return btoa(teks);
}

function unb64(teks) {
  const biner = atob(teks);
  const byte = new Uint8Array(biner.length);
  for (let i = 0; i < biner.length; i++) byte[i] = biner.charCodeAt(i);
  return byte;
}

async function kunciSinkron(kode) {
  const bersih = normalKode(kode);
  const enc = new TextEncoder();
  const idPenyangga = await crypto.subtle.digest('SHA-256', enc.encode('rekaman-id|' + bersih));
  const kunciPenyangga = await crypto.subtle.digest('SHA-256', enc.encode('rekaman-kunci|' + bersih));
  const kunci = await crypto.subtle.importKey('raw', kunciPenyangga, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { id: hexDari(idPenyangga), kunci };
}

async function enkripsiSinkron(kunci, rekaman) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    kunci,
    new TextEncoder().encode(JSON.stringify({ v: 1, rekaman }))
  );
  return b64(iv) + '.' + b64(ct);
}

async function dekripsiSinkron(kunci, blob) {
  const bagian = String(blob).split('.');
  if (bagian.length !== 2) throw new Error('format sinkron');
  const teks = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(bagian[0]) }, kunci, unb64(bagian[1]));
  const isi = JSON.parse(new TextDecoder().decode(teks));
  return Array.isArray(isi && isi.rekaman) ? isi.rekaman : [];
}

function keCatatanJauh(r) {
  const salinan = {};
  ['id', 'judul', 'jenis', 'tanggal', 'tempat', 'catatan', 'durasi', 'mime',
    'dibuat', 'diubah', 'dihapus', 'audioServer', 'lokasi'].forEach((k) => {
    if (r[k] !== undefined) salinan[k] = r[k];
  });
  return salinan;
}

function gabungRekaman(a, b) {
  const peta = new Map();
  for (const r of a.concat(b)) {
    const ada = peta.get(r.id);
    if (!ada) { peta.set(r.id, r); continue; }
    const waktuAda = ada.dihapus || ada.diubah || '';
    const waktuBaru = r.dihapus || r.diubah || '';
    if (waktuBaru > waktuAda) peta.set(r.id, r);
  }
  return Array.from(peta.values());
}

async function panggilApi(jalur, isi) {
  const res = await fetch(jalur, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(isi)
  });
  if (!res.ok) throw new Error('server ' + res.status);
  return res.json();
}

async function unggahAudio(id, kunci, item) {
  const berkas = blobAudio(item);
  if (!berkas) throw new Error('audio kosong');
  const data = await berkas.arrayBuffer();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, kunci, data);
  const gabung = new Uint8Array(12 + ct.byteLength);
  gabung.set(iv, 0);
  gabung.set(new Uint8Array(ct), 12);
  const res = await fetch(`/api/audio/${id}/${item.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: gabung
  });
  if (!res.ok) throw new Error('unggah ' + res.status);
}

async function hapusAudioServer(id, item) {
  const res = await fetch(`/api/audio/${id}/${item.id}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error('hapus ' + res.status);
}

async function ambilAudioServer(kode, item) {
  const { id, kunci } = await kunciSinkron(kode);
  const res = await fetch(`/api/audio/${id}/${item.id}`);
  if (!res.ok) throw new Error('unduh ' + res.status);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length < 32) throw new Error('isi');
  const iv = buf.slice(0, 12);
  const ct = buf.slice(12);
  const isi = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, kunci, ct);
  return new Blob([isi], { type: item.mime || 'audio/webm' });
}

function simpanSinkronLokal() {
  try {
    if (sinkron) localStorage.setItem(KUNCI_LOKAL, JSON.stringify(sinkron));
    else localStorage.removeItem(KUNCI_LOKAL);
  } catch (e) { /* mode privat: abaikan */ }
}

function muatSinkronLokal() {
  try {
    const isi = JSON.parse(localStorage.getItem(KUNCI_LOKAL) || 'null');
    sinkron = isi && typeof isi.kode === 'string'
      ? { kode: isi.kode, terakhir: isi.terakhir || null }
      : null;
  } catch (e) {
    sinkron = null;
  }
  perbaruiUISinkron();
}

function perbaruiUISinkron() {
  const aktifSinkron = !!(sinkron && sinkron.kode);
  $('#sinkronMati').hidden = aktifSinkron;
  $('#sinkronHidup').hidden = !aktifSinkron;
  $('#btnSinkron').hidden = !aktifSinkron;
  if (!aktifSinkron) return;

  $('#kodeTampil').textContent = kodeTersembunyi
    ? '••••-••••-••••-••••-••••-••••'
    : rapikanKode(sinkron.kode);
  $('#btnLihatKode').textContent = kodeTersembunyi ? 'Tampilkan' : 'Sembunyikan';

  $('#statusSinkron').textContent = sinkron.terakhir
    ? 'Terakhir tersinkron: ' + new Date(sinkron.terakhir).toLocaleString('id-ID', {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    })
    : 'Belum pernah tersinkron.';
}

async function sinkronkan(opsi) {
  const diam = !opsi || opsi.diam !== false;
  if (!sinkron || !sinkron.kode || !db) {
    if (!diam) toast('Sinkron belum diaktifkan.');
    return { ok: false, alasan: 'nonaktif' };
  }
  if (sedangSinkron) return { ok: false, alasan: 'sibuk' };
  sedangSinkron = true;
  const statusAwal = $('#statusSinkron').textContent;
  try {
    const { id, kunci } = await kunciSinkron(sinkron.kode);
    if (!diam) $('#statusSinkron').textContent = 'Menghubungi server…';

    let jauh = [];
    const dariServer = await panggilApi('/api/vault/ambil', { id });
    if (dariServer.ada && dariServer.ct) jauh = await dekripsiSinkron(kunci, dariServer.ct);

    const gabung = gabungRekaman(semua.map(keCatatanJauh), jauh);
    const petaLokal = new Map(semua.map((r) => [r.id, r]));
    let berubah = false;

    for (const r of gabung) {
      const lama = petaLokal.get(r.id);
      const item = Object.assign({}, r, { audio: r.dihapus ? null : (lama && lama.audio) || null });
      const sebelum = lama ? JSON.stringify(keCatatanJauh(lama)) : '';
      if (JSON.stringify(r) !== sebelum) berubah = true;
      await tulisItem(item);
    }
    if (berubah) await muatData();

    // Rekaman yang belum ada di server diunggah (terenkripsi).
    const perlu = semua.filter((r) => {
    const berkas = blobAudio(r);
    return berkas && !r.audioServer && berkas.size <= MAKS_AUDIO;
  });
    let nomor = 0;
    for (const r of perlu) {
      nomor++;
      if (!diam) $('#statusSinkron').textContent = `Mengunggah rekaman ${nomor} dari ${perlu.length}…`;
      await unggahAudio(id, kunci, r);
      r.audioServer = true;
      r.diubah = new Date().toISOString();
      await tulisItem(r);
    }

    // Rekaman milik catatan yang sudah dihapus dibersihkan dari server.
    const bersihkan = semua.filter((r) => r.dihapus && r.audioServer);
    for (const r of bersihkan) {
      await hapusAudioServer(id, r);
      r.audioServer = false;
      await tulisItem(r);
    }
    if (perlu.length || bersihkan.length) await muatData();

    const ct = await enkripsiSinkron(kunci, semua.map(keCatatanJauh));
    await panggilApi('/api/vault/simpan', { id, ct, updatedAt: new Date().toISOString() });

    sinkron.terakhir = new Date().toISOString();
    simpanSinkronLokal();
    perbaruiUISinkron();

    if (!diam) toast(berubah ? 'Catatan dari HP lain sudah digabungkan.' : 'Sudah tersinkron.');
    return { ok: true, berubah };
  } catch (e) {
    console.error('sinkron', e);
    if (!diam) {
      toast('Gagal sinkron. Periksa koneksi internet lalu coba lagi.');
      $('#statusSinkron').textContent = statusAwal;
    }
    return { ok: false, alasan: 'galat' };
  } finally {
    sedangSinkron = false;
  }
}

/* ---------------- AI: rekaman jadi teks, terjemah, susun laporan ---------------- */

let aiId = null;
/* Rekaman lebih panjang dari ini (detik) dikirim sebagai MP3 agar dipecah
   menjadi beberapa bagian yang utuh. */
const BATAS_REKAMAN_PANJANG = 8 * 60;
let aiSementara = null;   /* teks bagian yang sudah jadi, untuk melanjutkan bila terputus */

/* Pemecah MP3 di HP: memotong tepat di batas frame agar suara di sambungan
   tidak hilang. Sama dengan pemecah di server. */
const MP3_DETIK_BAGIAN = 7 * 60;
const MP3_BITRATE_1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MP3_BITRATE_2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MP3_LAJU = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

async function potongMp3Blob(blob) {
  try {
    const buffer = await blob.arrayBuffer();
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
      const versi = (b[i + 1] >> 3) & 0x03;
      const lapis = (b[i + 1] >> 1) & 0x03;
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
      if (jumlah >= MP3_DETIK_BAGIAN) {
        potong.push([mulai, akhir[k]]);
        mulai = akhir[k];
        jumlah = 0;
      }
    }
    if (mulai < akhir[akhir.length - 1]) potong.push([mulai, akhir[akhir.length - 1]]);
    if (potong.length < 2) return null;
    return potong.map((k) => new Blob([b.subarray(k[0], k[1])], { type: 'audio/mpeg' }));
  } catch (e) {
    return null;
  }
}

function pesanGalatTranskrip(data, status) {
  if (status === 503) return 'Fitur AI belum diaktifkan di server. Minta admin memasang kunci layanan AI.';
  if (status === 413) return 'Rekaman terlalu besar untuk diolah AI (maksimal 15 MB).';
  if (data && data.error === 'ai') {
    if (data.status === 429) return 'Layanan AI sedang sibuk (kuota habis sementara). Tunggu 1 menit lalu coba lagi.';
    if (data.status === 404) return 'Layanan AI untuk suara sedang tidak tersedia. Minta admin memeriksa pengaturan AI.';
  }
  if (data && data.error === 'jaringan') return 'Koneksi ke layanan AI terputus. Periksa internet lalu coba lagi.';
  return 'AI gagal memproses. Periksa koneksi internet lalu coba lagi.';
}

function bukaBagianAi(buka) {
  const isi = $('#aiIsi');
  const tombol = $('#btnAiBuka');
  if (!isi || !tombol) return;
  isi.hidden = !buka;
  tombol.textContent = buka ? 'Tutup' : 'Buka';
  tombol.setAttribute('aria-expanded', buka ? 'true' : 'false');
}

function siapkanAi(item) {
  if (!$('#aiBagian')) return;
  aiId = item ? item.id : null;
  const adaSuara = !!(item && blobAudio(item));
  const diHpLain = !!(item && item.audioServer);
  $('#aiRekaman').hidden = !adaSuara && !diHpLain;
  $('#btnAiTranskrip').hidden = !adaSuara;
  $('#aiBahasaRekaman').hidden = !adaSuara;
  $('#aiInfoRekaman').textContent = adaSuara
    ? 'Rekaman dikirim ke layanan AI untuk diubah menjadi teks. Rekaman lebih dari 8 menit dipecah otomatis dan diproses bertahap, jadi hasilnya tetap utuh. Bila terputus di tengah jalan, tekan tombol lagi untuk melanjutkan. Butuh koneksi internet.'
    : 'Rekaman catatan ini ada di perangkat lain. Ambil dulu dengan tombol “Ambil rekaman ke HP ini”.';
  $('#aiTeks').value = (item && item.catatan) || '';
  $('#aiHasil').value = '';
  $('#aiHasilWrap').hidden = true;
  $('#aiErr').textContent = '';
  bukaBagianAi(false);
}

function pesanGalatAi(status) {
  if (status === 503) return 'Fitur AI belum diaktifkan di server. Minta admin memasang kunci layanan AI.';
  if (status === 413) return 'Rekaman terlalu besar untuk diolah AI (maksimal 15 MB).';
  return 'AI gagal memproses. Periksa koneksi internet lalu coba lagi.';
}

async function aiTranskrip() {
  const item = semua.find((x) => x.id === aiId);
  const berkas = blobAudio(item);
  const err = $('#aiErr');
  err.textContent = '';
  if (!berkas) { err.textContent = 'Rekaman catatan ini tidak ada di HP ini.'; return; }

  const tombol = $('#btnAiTranskrip');
  const label = tombol.textContent;
  tombol.disabled = true;
  tombol.textContent = 'Mengubah rekaman jadi teks…';
  try {
    /* Semua rekaman diubah dulu ke MP3 supaya pasti bisa ditranskrip.
       Rekaman panjang ikut dipecah menjadi beberapa bagian utuh. */
    tombol.textContent = 'Menyiapkan MP3…';
    const mp3 = await buatMp3Rekaman(berkas, item.durasi, true);
    if (!mp3 || !mp3.size) {
      err.textContent = 'Rekaman tidak bisa diubah ke MP3 di HP ini. Tutup aplikasi lain agar memori cukup, lalu tekan tombol ini lagi.';
      return;
    }
    const tipe = 'audio/mpeg';
    const potong = await potongMp3Blob(mp3);
    const bagian = potong || [mp3];
    const total = bagian.length;
    const kunci = `${item.id}|${item.durasi || 0}|${berkas.size}|${berkas.lastModified || 0}`;
    if (!aiSementara || aiSementara.kunci !== kunci || aiSementara.bagian > total) {
      aiSementara = { kunci, teks: [], bagian: 0 };
    }
    for (let k = aiSementara.bagian; k < total; k++) {
      tombol.textContent = total > 1
        ? `Mengubah rekaman jadi teks… bagian ${k + 1} dari ${total}`
        : 'Mengubah rekaman jadi teks…';
      const res = await fetch('/api/ai/transkrip', {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'x-audio-mime': tipe,
          'x-audio-bahasa': $('#aiBahasaRekaman').value
        },
        body: bagian[k]
      });
      let data = null;
      try { data = await res.json(); } catch (e) { data = null; }
      if (!res.ok) {
        let pesan = pesanGalatTranskrip(data, res.status);
        if (total > 1) {
          pesan = `Bagian ${k + 1} dari ${total} gagal. ` + pesan;
          if (k > 0) pesan += ` Bagian ${k > 1 ? '1–' + k : '1'} sudah jadi teks dan disimpan sementara. Tekan tombol ini lagi untuk melanjutkan.`;
        }
        err.textContent = pesan;
        return;
      }
      const teksBagian = String((data && data.teks) || '').trim();
      if (teksBagian) aiSementara.teks.push(teksBagian);
      aiSementara.bagian = k + 1;
    }
    const teks = aiSementara.teks.join(' ').replace(/\s+/g, ' ').trim();
    aiSementara = null;
    if (!teks) {
      err.textContent = 'Tidak ada suara yang bisa dikenali. Coba rekaman yang lebih jelas.';
      return;
    }
    $('#aiTeks').value = teks;
    toast(total > 1
      ? `Rekaman panjang sudah jadi teks (${total} bagian). Periksa dulu, lalu tekan Jalankan AI.`
      : 'Rekaman sudah jadi teks. Periksa dulu, lalu tekan Jalankan AI.');
  } catch (e) {
    const pesan = aiSementara && aiSementara.bagian > 0
      ? 'Koneksi terputus. Bagian yang sudah jadi teks disimpan sementara. Periksa internet lalu tekan tombol ini lagi untuk melanjutkan.'
      : pesanGalatAi(0);
    err.textContent = pesan;
  } finally {
    tombol.disabled = false;
    tombol.textContent = label;
  }
}

async function aiJalankan() {
  const err = $('#aiErr');
  err.textContent = '';
  const teks = $('#aiTeks').value.trim();
  if (teks.length < 3) {
    err.textContent = 'Belum ada teks untuk diolah. Ubah rekaman jadi teks dulu atau tulis isi catatannya.';
    return;
  }
  const mode = $('#aiMode').value;
  const tombol = $('#btnAiJalan');
  const label = tombol.textContent;
  tombol.disabled = true;
  tombol.textContent = 'AI sedang bekerja…';
  try {
    const res = await fetch('/api/ai/tulis', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ teks, mode, bahasa: $('#aiBahasa').value })
    });
    if (!res.ok) { err.textContent = pesanGalatAi(res.status); return; }
    const data = await res.json();
    const hasil = String(data.hasil || '').trim();
    if (!hasil) { err.textContent = pesanGalatAi(0); return; }
    $('#aiHasil').value = hasil;
    $('#aiHasilWrap').hidden = false;
    $('#aiHasil').scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast(mode === 'terjemah' ? 'Terjemahan selesai.' : mode === 'laporan' ? 'Laporan sudah disusun.' : 'Teks sudah dirapikan.');
  } catch (e) {
    err.textContent = pesanGalatAi(0);
  } finally {
    tombol.disabled = false;
    tombol.textContent = label;
  }
}

function aiGantiCatatan() {
  const hasil = $('#aiHasil').value.trim();
  if (!hasil) return;
  $('#eCatatan').value = hasil.slice(0, 8000);
  bukaBagianAi(false);
  toast('Hasil AI sudah mengisi isi catatan. Tekan Simpan untuk menyimpannya.');
}

async function aiSimpanCatatan() {
  const item = semua.find((x) => x.id === aiId);
  const hasil = $('#aiHasil').value.trim();
  if (!item || !hasil) return;
  const dasar = $('#eJudul').value.trim() || item.judul || 'Catatan';
  const akhiran = $('#aiMode').value === 'laporan' ? ' — laporan AI' : ' (AI)';
  const kini = new Date().toISOString();
  const baru = {
    id: (crypto.randomUUID ? crypto.randomUUID() : `r-${Date.now()}-${Math.random().toString(16).slice(2)}`),
    judul: `${dasar}${akhiran}`.slice(0, 120),
    jenis: $('#eJenis').value || item.jenis || 'Lainnya',
    tanggal: hariIniISO(),
    tempat: $('#eTempat').value.trim(),
    catatan: hasil.slice(0, 8000),
    durasi: 0,
    audio: null,
    mime: '',
    lokasi: item.lokasi || null,
    dibuat: kini,
    diubah: kini
  };
  try {
    await tulisItem(baru);
  } catch (e) {
    $('#aiErr').textContent = 'Gagal menyimpan catatan baru. Coba lagi.';
    return;
  }
  await muatData();
  renderChips();
  jadwalSinkron(800);
  toast('Hasil AI disimpan sebagai catatan baru. Buka tab Catatan untuk melihatnya.');
}

async function aiSalin() {
  const hasil = $('#aiHasil').value;
  if (!hasil) return;
  try {
    await navigator.clipboard.writeText(hasil);
    toast('Hasil AI disalin.');
  } catch (e) {
    $('#aiHasil').select();
    toast('Tekan lama pada hasil lalu pilih Salin.');
  }
}

/* ---------------- Cadangan semua catatan ke satu berkas ---------------- */

/* Seluruh catatan (termasuk yang sudah dihapus, agar pemulihan tidak
   memunculkannya kembali) disusun jadi satu berkas .json. Rekaman suara
   ikut di dalamnya dalam bentuk teks base64. */
async function susunCadangan() {
  const daftar = await ambilSemua();
  const catatan = [];
  let byteAudio = 0;
  let jumlahRekaman = 0;
  for (const item of daftar) {
    const salinan = keCatatanJauh(item);
    const berkas = blobAudio(item);
    if (berkas) {
      const isi = await berkas.arrayBuffer();
      salinan.audioB64 = b64(isi);
      salinan.audioMime = berkas.type || item.mime || 'audio/webm';
      salinan.audioByte = berkas.size;
      byteAudio += berkas.size;
      jumlahRekaman++;
    }
    catatan.push(salinan);
  }
  return {
    aplikasi: 'rekaman-laporan',
    jenisBerkas: 'cadangan',
    format: 1,
    versiAplikasi: VERSI_APLIKASI,
    dibuat: new Date().toISOString(),
    jumlah: {
      catatan: catatan.filter((x) => !x.dihapus).length,
      rekaman: jumlahRekaman,
      byteAudio
    },
    catatan
  };
}

function namaBerkasCadangan() {
  return `cadangan-rekaman-${hariIniISO()}.json`;
}

async function perbaruiInfoCadangan() {
  const info = $('#infoCadangan');
  if (!info) return;
  const daftar = aktif();
  const jumlahRekaman = daftar.filter((x) => blobAudio(x)).length;
  let byte = 0;
  daftar.forEach((x) => {
    const isi = blobAudio(x);
    if (isi) byte += isi.size;
  });
  const ukuran = byte ? `± ${Math.max(1, Math.round(byte / 1024))} KB` : 'tanpa rekaman suara';
  info.textContent = daftar.length
    ? `${daftar.length} catatan · ${jumlahRekaman} rekaman · ${ukuran}`
    : 'Belum ada catatan untuk dicadangkan.';
}

async function cadangkanSemua() {
  const err = $('#errCadangan');
  err.textContent = '';
  const tombol = $('#btnCadangkan');
  const labelAsli = tombol.textContent;
  tombol.disabled = true;
  tombol.textContent = 'Menyiapkan berkas…';
  try {
    const isi = await susunCadangan();
    if (!isi.jumlah.catatan) {
      err.textContent = 'Belum ada catatan yang bisa dicadangkan.';
      return;
    }
    const teks = JSON.stringify(isi);
    const blob = new Blob([teks], { type: 'application/json' });
    const nama = namaBerkasCadangan();

    /* Di HP, menu bagikan lebih aman: berkas bisa disimpan ke File/Drive. */
    let berkas = null;
    try { berkas = new File([blob], nama, { type: 'application/json' }); } catch (e) { berkas = null; }
    if (berkas && navigator.canShare && navigator.canShare({ files: [berkas] })) {
      try {
        await navigator.share({ files: [berkas], title: 'Cadangan Rekaman & Laporan' });
        toast('Pilih “Simpan ke File” atau Drive untuk menyimpan cadangannya.');
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }

    const alamat = URL.createObjectURL(blob);
    const tautan = document.createElement('a');
    tautan.href = alamat;
    tautan.download = nama;
    document.body.appendChild(tautan);
    tautan.click();
    tautan.remove();
    setTimeout(() => URL.revokeObjectURL(alamat), 8000);
    const mb = Math.max(1, Math.round(teks.length / 1024 / 1024 * 10) / 10);
    toast(`Cadangan ${isi.jumlah.catatan} catatan diunduh (${mb} MB). Simpan berkasnya di tempat aman.`);
  } catch (e) {
    console.error('cadangan', e);
    err.textContent = 'Cadangan gagal dibuat. Coba lagi, atau kurangi rekaman yang sangat panjang.';
  } finally {
    tombol.disabled = false;
    tombol.textContent = labelAsli;
  }
}

async function pulihkanCadangan(berkas) {
  const err = $('#errCadangan');
  err.textContent = '';
  if (!berkas) return;
  let data = null;
  try {
    data = JSON.parse(await berkas.text());
  } catch (e) {
    err.textContent = 'Berkas ini tidak bisa dibaca. Pastikan memilih berkas cadangan .json dari aplikasi ini.';
    return;
  }
  if (!data || data.jenisBerkas !== 'cadangan' || !Array.isArray(data.catatan)) {
    err.textContent = 'Berkas ini bukan berkas cadangan Rekaman & Laporan.';
    return;
  }

  const daftarIsi = data.catatan.filter((r) => r && r.id);
  const jumlahRekaman = daftarIsi.filter((r) => r.audioB64).length;
  const kapan = data.dibuat
    ? new Date(data.dibuat).toLocaleString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })
    : 'tanggal tidak diketahui';
  const ya = confirm(`Pulihkan cadangan dari ${kapan}?\n\nIsinya ${daftarIsi.filter((r) => !r.dihapus).length} catatan dan ${jumlahRekaman} rekaman. Catatan yang sudah ada di HP ini akan digabung, bukan dihapus.`);
  if (!ya) { $('#fPulihkan').value = ''; return; }

  const tombolInfo = $('#infoCadangan');
  const infoAsli = tombolInfo.textContent;
  tombolInfo.textContent = 'Memulihkan…';
  let baru = 0;
  let diperbarui = 0;
  let dilewati = 0;
  try {
    const lokal = new Map(semua.map((r) => [r.id, r]));
    for (const r of daftarIsi) {
      const salinan = {};
      ['id', 'judul', 'jenis', 'tanggal', 'tempat', 'catatan', 'durasi', 'mime',
        'dibuat', 'diubah', 'dihapus', 'lokasi'].forEach((k) => {
        if (r[k] !== undefined) salinan[k] = r[k];
      });
      if (r.audioB64) {
        try {
          salinan.audio = new Blob([unb64(r.audioB64)], { type: r.audioMime || 'audio/webm' });
          salinan.mime = salinan.audio.type;
        } catch (e) { salinan.audio = null; }
      }
      const ada = lokal.get(salinan.id);
      if (ada) {
        const waktuAda = ada.dihapus || ada.diubah || '';
        const waktuBaru = salinan.dihapus || salinan.diubah || '';
        if (waktuBaru <= waktuAda) { dilewati++; continue; }
        if (!salinan.audio && ada.audio) salinan.audio = ada.audio;
        if (ada.audioServer) salinan.audioServer = ada.audioServer;
        diperbarui++;
      } else {
        baru++;
      }
      await tulisItem(salinan);
    }
    await muatData();
    renderChips();
    await perbaruiInfoCadangan();
    jadwalSinkron(800);
    toast(`Pemulihan selesai: ${baru} catatan baru, ${diperbarui} diperbarui${dilewati ? `, ${dilewati} sudah ada` : ''}.`);
  } catch (e) {
    console.error('pulihkan', e);
    tombolInfo.textContent = infoAsli;
    err.textContent = 'Pemulihan terhenti karena galat. Sebagian catatan mungkin sudah masuk — coba lagi.';
  } finally {
    $('#fPulihkan').value = '';
  }
}

/* ---------------- Arsip rekaman di server (MP3 terenkripsi) ---------------- */

const KUNCI_ARSIP = 'rekaman-arsip-v1';
let arsipKode = '';
let arsipId = '';
let arsipTersembunyi = true;
let arsipDaftar = [];

function simpanArsipLokal() {
  try { localStorage.setItem(KUNCI_ARSIP, arsipKode); } catch (e) { /* mode privat: abaikan */ }
}

async function siapkanArsipLokal() {
  try { arsipKode = localStorage.getItem(KUNCI_ARSIP) || ''; } catch (e) { arsipKode = ''; }
  if (!arsipKode) {
    arsipKode = buatKodeBaru();
    simpanArsipLokal();
  }
  try { arsipId = (await kunciSinkron(arsipKode)).id; } catch (e) { arsipId = ''; }
  perbaruiUIArsip();
}

function perbaruiUIArsip() {
  const tampil = $('#kodeArsipTampil');
  if (!tampil) return;
  tampil.textContent = arsipTersembunyi ? '••••-••••-••••-••••-••••-••••' : rapikanKode(arsipKode);
  $('#btnArsipTampil').textContent = arsipTersembunyi ? 'Tampilkan' : 'Sembunyikan';
}

async function salinKodeArsip() {
  try {
    await navigator.clipboard.writeText(rapikanKode(arsipKode));
    toast('Kode Arsip disalin. Simpan di tempat aman.');
  } catch (e) {
    arsipTersembunyi = false;
    perbaruiUIArsip();
    toast('Kode ditampilkan. Salin secara manual.');
  }
}

async function ambilIndeksArsip() {
  const { id, kunci } = await kunciSinkron(arsipKode);
  const res = await fetch(`/api/arsip/${id}/index`, { cache: 'no-store' });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error('indeks ' + res.status);
  const teks = await res.text();
  if (!teks) return [];
  const daftar = await dekripsiSinkron(kunci, teks);
  return daftar.filter((x) => x && typeof x.id === 'string');
}

async function simpanIndeksArsip(daftar) {
  const { id, kunci } = await kunciSinkron(arsipKode);
  const ct = await enkripsiSinkron(kunci, daftar);
  const res = await fetch(`/api/arsip/${id}/index`, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: ct
  });
  if (!res.ok) throw new Error('indeks ' + res.status);
}

/* Enkripsi isi MP3 dengan kunci dari Kode Arsip, lalu simpan di server. */
async function unggahArsip(item, mp3) {
  const { id, kunci } = await kunciSinkron(arsipKode);
  const data = await mp3.arrayBuffer();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, kunci, data);
  const gabung = new Uint8Array(12 + ct.byteLength);
  gabung.set(iv, 0);
  gabung.set(new Uint8Array(ct), 12);
  const res = await fetch(`/api/arsip/${id}/${item.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: gabung
  });
  if (!res.ok) throw new Error('arsip ' + res.status);
  return id;
}

async function ambilArsip(noteId) {
  const { id, kunci } = await kunciSinkron(arsipKode);
  const res = await fetch(`/api/arsip/${id}/${noteId}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('arsip ' + res.status);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length < 32) throw new Error('isi');
  const isi = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, kunci, buf.slice(12));
  return new Blob([isi], { type: 'audio/mpeg' });
}

async function hapusArsipServer(noteId) {
  const { id } = await kunciSinkron(arsipKode);
  const res = await fetch(`/api/arsip/${id}/${noteId}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error('hapus ' + res.status);
}

function perbaruiUIArsipDetail(item) {
  const kotak = $('#kotakArsipCatatan');
  if (!kotak) return;
  const adaAudio = !!(item && blobAudio(item));
  kotak.hidden = !adaAudio;
  $('#errArsip').textContent = '';
  if (!adaAudio) return;
  const status = $('#statusArsipCatatan');
  const unduh = $('#btnUnduhArsip');
  const cocok = !!(item.arsip && item.arsip.idArsip && arsipId && item.arsip.idArsip === arsipId);
  if (cocok) {
    const ukuran = item.arsip.ukuran ? ` · ± ${Math.max(1, Math.round(item.arsip.ukuran / 1024))} KB` : '';
    const kapan = item.arsip.waktu
      ? new Date(item.arsip.waktu).toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '—';
    status.textContent = `Sudah di arsip (${kapan})${ukuran}. Tekan Kirim ke arsip untuk mengirim ulang.`;
    unduh.hidden = false;
  } else {
    status.textContent = 'Belum dikirim ke arsip. Tekan Kirim ke arsip untuk menyimpan MP3 di server.';
    unduh.hidden = true;
  }
}

async function buatMp3Detail() {
  const item = semua.find((x) => x.id === idDetail);
  const isi = blobAudio(item);
  if (!item || !isi) { toast('Catatan ini tidak punya rekaman.'); return; }
  const tombol = $('#btnBuatMp3');
  const label = tombol.textContent;
  tombol.disabled = true;
  tombol.textContent = 'Membuat MP3…';
  try {
    const mp3 = await buatMp3Rekaman(isi, item.durasi, false);
    if (!mp3 || !mp3.size) { toast('MP3 tidak bisa dibuat di HP ini. Coba lagi.'); return; }
    const nama = `${slug(item.judul)}-${item.tanggal || 'rekaman'}.mp3`;
    const kb = Math.max(1, Math.round(mp3.size / 1024));
    await simpanAtauBagikanBerkas(mp3, nama, item.judul, `MP3 siap (± ${kb} KB) dan disimpan di folder unduhan. Siap diunggah untuk ditranskrip.`);
  } catch (e) {
    console.error('mp3', e);
    toast('MP3 tidak bisa dibuat. Coba lagi.');
  } finally {
    tombol.disabled = false;
    tombol.textContent = label;
  }
}

async function kirimKeArsip() {
  const item = semua.find((x) => x.id === idDetail);
  const isi = blobAudio(item);
  const err = $('#errArsip');
  err.textContent = '';
  if (!item || !isi) { err.textContent = 'Rekaman catatan ini tidak ada di HP ini.'; return; }
  const tombol = $('#btnKirimArsip');
  const label = tombol.textContent;
  tombol.disabled = true;
  tombol.textContent = 'Menyiapkan MP3…';
  try {
    const mp3 = await buatMp3Rekaman(isi, item.durasi, true);
    if (!mp3 || !mp3.size) {
      err.textContent = 'Rekaman tidak bisa diubah ke MP3 di HP ini. Tutup aplikasi lain agar memori cukup, lalu coba lagi.';
      return;
    }
    if (mp3.size > MAKS_AUDIO) {
      err.textContent = 'Rekaman terlalu besar untuk arsip (maksimal 20 MB).';
      return;
    }
    tombol.textContent = 'Mengirim ke arsip…';
    const idArsip = await unggahArsip(item, mp3);
    const entri = {
      id: item.id,
      judul: item.judul || '(tanpa judul)',
      tanggal: item.tanggal || '',
      jenis: item.jenis || 'Lainnya',
      durasi: Number(item.durasi) || 0,
      ukuran: mp3.size,
      waktu: new Date().toISOString()
    };
    let daftar = [];
    try { daftar = await ambilIndeksArsip(); } catch (e) { daftar = []; }
    const posisi = daftar.findIndex((x) => x.id === item.id);
    if (posisi >= 0) daftar[posisi] = entri; else daftar.unshift(entri);
    try { await simpanIndeksArsip(daftar); } catch (e) { /* daftar arsip bisa diperbarui lagi lain kali */ }
    item.arsip = { idArsip, waktu: entri.waktu, ukuran: entri.ukuran };
    await tulisItem(item);
    await muatData();
    arsipDaftar = daftar;
    perbaruiUIArsipDetail(semua.find((x) => x.id === idDetail));
    renderDaftarArsip();
    toast('Rekaman sudah dikirim ke arsip.');
  } catch (e) {
    console.error('arsip', e);
    err.textContent = 'Gagal mengirim ke arsip. Periksa koneksi internet lalu coba lagi.';
  } finally {
    tombol.disabled = false;
    tombol.textContent = label;
  }
}

async function unduhDariArsipDetail() {
  const item = semua.find((x) => x.id === idDetail);
  if (!item) return;
  const tombol = $('#btnUnduhArsip');
  const label = tombol.textContent;
  tombol.disabled = true;
  tombol.textContent = 'Mengunduh…';
  try {
    const mp3 = await ambilArsip(item.id);
    const nama = `${slug(item.judul)}-${item.tanggal || 'rekaman'}.mp3`;
    await simpanAtauBagikanBerkas(mp3, nama, item.judul, 'MP3 dari arsip sudah diunduh.');
  } catch (e) {
    toast('MP3 dari arsip gagal diunduh. Periksa koneksi lalu coba lagi.');
  } finally {
    tombol.disabled = false;
    tombol.textContent = label;
  }
}

function renderDaftarArsip() {
  const wadah = $('#daftarArsip');
  const status = $('#statusArsip');
  if (!wadah || !status) return;
  if (!arsipDaftar.length) {
    status.textContent = 'Belum ada rekaman di arsip ini. Buka catatan yang punya rekaman, lalu tekan 📤 Kirim ke arsip.';
    wadah.innerHTML = '';
    return;
  }
  const total = arsipDaftar.reduce((n, x) => n + (Number(x.ukuran) || 0), 0);
  status.textContent = `${arsipDaftar.length} rekaman di arsip${total ? ` · ± ${Math.max(1, Math.round(total / 1024))} KB` : ''}.`;
  wadah.innerHTML = arsipDaftar.map((a) => `<div class="arsip-baris" data-id="${esc(a.id)}">
    <div class="arsip-info">
      <strong>${esc(a.judul || '(tanpa judul)')}</strong>
      <span>${esc(tanggalIndo(a.tanggal))}${a.jenis ? ' · ' + esc(a.jenis) : ''}${a.durasi ? ' · ' + esc(mmss(a.durasi)) : ''}${a.ukuran ? ' · ± ' + Math.max(1, Math.round(a.ukuran / 1024)) + ' KB' : ''}</span>
    </div>
    <div class="kode-aksi">
      <button type="button" class="btn btn-ghost" data-aksi="unduh">⬇️ Unduh MP3</button>
      <button type="button" class="btn btn-danger-ghost" data-aksi="hapus">Hapus</button>
    </div>
  </div>`).join('');
}

async function muatDaftarArsip() {
  const status = $('#statusArsip');
  if (status) status.textContent = 'Memuat isi arsip…';
  try {
    arsipDaftar = await ambilIndeksArsip();
  } catch (e) {
    arsipDaftar = [];
    if (status) status.textContent = 'Isi arsip belum bisa dimuat. Periksa koneksi internet lalu buka Pengaturan lagi.';
    const wadah = $('#daftarArsip');
    if (wadah) wadah.innerHTML = '';
    return;
  }
  renderDaftarArsip();
}

async function bukaArsipDenganKode() {
  const err = $('#errArsipKode');
  err.textContent = '';
  const kode = normalKode($('#fKodeArsip').value);
  if (kode.length !== 24) {
    err.textContent = 'Kode Arsip terdiri dari 24 huruf/angka (6 kelompok).';
    return;
  }
  const tombol = $('#btnArsipBuka');
  tombol.disabled = true;
  tombol.textContent = 'Membuka arsip…';
  const kodeLama = arsipKode;
  const idLama = arsipId;
  try {
    arsipKode = rapikanKode(kode);
    const { id, kunci } = await kunciSinkron(arsipKode);
    let daftar = [];
    const res = await fetch(`/api/arsip/${id}/index`, { cache: 'no-store' });
    if (res.status !== 404) {
      if (!res.ok) throw new Error('indeks ' + res.status);
      const teks = await res.text();
      if (teks) daftar = await dekripsiSinkron(kunci, teks);
    }
    arsipId = id;
    arsipDaftar = daftar.filter((x) => x && typeof x.id === 'string');
    simpanArsipLokal();
    arsipTersembunyi = true;
    perbaruiUIArsip();
    renderDaftarArsip();
    $('#fKodeArsip').value = '';
    if (idDetail) perbaruiUIArsipDetail(semua.find((x) => x.id === idDetail));
    toast(arsipDaftar.length
      ? `Arsip dibuka: ${arsipDaftar.length} rekaman.`
      : 'Arsip dibuka. Saat ini belum ada rekaman di dalamnya.');
  } catch (e) {
    arsipKode = kodeLama;
    arsipId = idLama;
    err.textContent = 'Gagal membuka arsip. Periksa kode dan koneksi internet, lalu coba lagi.';
  } finally {
    tombol.disabled = false;
    tombol.textContent = 'Buka arsip dengan kode ini';
  }
}

async function aksiDaftarArsip(ev) {
  const tombol = ev.target.closest('button[data-aksi]');
  if (!tombol) return;
  const baris = tombol.closest('.arsip-baris');
  const id = baris && baris.dataset.id;
  const entri = arsipDaftar.find((x) => x.id === id);
  if (!entri) return;
  if (tombol.dataset.aksi === 'unduh') {
    const label = tombol.textContent;
    tombol.disabled = true;
    tombol.textContent = 'Mengunduh…';
    try {
      const mp3 = await ambilArsip(entri.id);
      const nama = `${slug(entri.judul)}-${entri.tanggal || 'rekaman'}.mp3`;
      await simpanAtauBagikanBerkas(mp3, nama, entri.judul, 'MP3 dari arsip sudah diunduh.');
    } catch (e) {
      toast('MP3 dari arsip gagal diunduh. Periksa koneksi lalu coba lagi.');
    } finally {
      tombol.disabled = false;
      tombol.textContent = label;
    }
    return;
  }
  if (tombol.dataset.aksi === 'hapus') {
    if (!confirm(`Hapus rekaman “${entri.judul || '(tanpa judul)'}” dari arsip? Rekaman di HP tidak ikut terhapus.`)) return;
    tombol.disabled = true;
    try {
      await hapusArsipServer(entri.id);
      arsipDaftar = arsipDaftar.filter((x) => x.id !== entri.id);
      await simpanIndeksArsip(arsipDaftar);
      const lokal = semua.find((x) => x.id === entri.id);
      if (lokal && lokal.arsip && lokal.arsip.idArsip === arsipId) {
        delete lokal.arsip;
        await tulisItem(lokal);
        await muatData();
        if (idDetail === lokal.id) perbaruiUIArsipDetail(semua.find((x) => x.id === lokal.id));
      }
      renderDaftarArsip();
      toast('Rekaman dihapus dari arsip.');
    } catch (e) {
      tombol.disabled = false;
      toast('Gagal menghapus dari arsip. Periksa koneksi lalu coba lagi.');
    }
  }
}

function jadwalSinkron(jeda) {
  if (!sinkron || !sinkron.kode || !db) return;
  if (Date.now() - upayaSinkronTerakhir < 15000) return;
  upayaSinkronTerakhir = Date.now();
  clearTimeout(timerSinkron);
  timerSinkron = setTimeout(() => { sinkronkan({ diam: true }); }, typeof jeda === 'number' ? jeda : 1200);
}

async function buatKodeSinkronBaru() {
  if (sinkron) return;
  const ya = confirm('Aktifkan sinkron? Saya akan membuat Kode Sinkron. Rekaman dan catatan di perangkat ini akan diunggah dalam bentuk terenkripsi. Simpan kodenya baik-baik: kode itu dipakai untuk membuka di perangkat lain.');
  if (!ya) return;
  sinkron = { kode: buatKodeBaru(), terakhir: null };
  kodeTersembunyi = false;
  simpanSinkronLokal();
  perbaruiUISinkron();
  const hasil = await sinkronkan({ diam: true });
  toast(hasil.ok
    ? 'Sinkron aktif. Salin Kode Sinkron dan simpan di tempat aman.'
    : 'Kode dibuat, tetapi unggahan pertama gagal. Coba tekan Sinkron sekarang.');
}

async function hubungkanSinkron() {
  const err = $('#errSinkron');
  err.textContent = '';
  const kode = normalKode($('#fKodeHubung').value);
  if (kode.length !== 24) {
    err.textContent = 'Kode Sinkron terdiri dari 24 huruf/angka (6 kelompok).';
    return;
  }
  const tombol = $('#btnHubungkan');
  tombol.disabled = true;
  tombol.textContent = 'Menghubungkan…';
  try {
    const { id, kunci } = await kunciSinkron(kode);
    const dariServer = await panggilApi('/api/vault/ambil', { id });
    if (!dariServer.ada) {
      err.textContent = 'Kode tidak ditemukan. Aktifkan sinkron dulu di perangkat pertama, lalu salin kodenya.';
      return;
    }
    let jauh;
    try {
      jauh = await dekripsiSinkron(kunci, dariServer.ct);
    } catch (e) {
      err.textContent = 'Kode tidak cocok dengan data yang tersimpan.';
      return;
    }
    const jumlah = jauh.filter((r) => !r.dihapus).length;
    const ya = confirm(`Ditemukan ${jumlah} catatan pada kode itu. Catatan dan rekaman dari kedua perangkat akan digabungkan — tidak ada yang dihapus.`);
    if (!ya) return;

    sinkron = { kode: rapikanKode(kode), terakhir: null };
    kodeTersembunyi = true;
    simpanSinkronLokal();
    perbaruiUISinkron();
    await sinkronkan({ diam: true });
    await muatData();
    $('#fKodeHubung').value = '';
    toast('Terhubung. Catatan dari kedua perangkat sudah digabung.');
  } catch (e) {
    console.error(e);
    err.textContent = 'Gagal menghubungkan. Periksa koneksi internet lalu coba lagi.';
  } finally {
    tombol.disabled = false;
    tombol.textContent = 'Hubungkan ke rekaman itu';
  }
}

async function salinKodeSinkron() {
  if (!sinkron) return;
  try {
    await navigator.clipboard.writeText(rapikanKode(sinkron.kode));
    toast('Kode Sinkron disalin.');
  } catch (e) {
    kodeTersembunyi = false;
    perbaruiUISinkron();
    toast('Kode ditampilkan. Salin secara manual.');
  }
}

async function matikanSinkron() {
  if (!sinkron) return;
  const ya = confirm('Matikan sinkron di perangkat ini? Catatan tetap ada, tetapi tidak lagi diperbarui dari perangkat lain. Data di server tidak dihapus.');
  if (!ya) return;
  sinkron = null;
  kodeTersembunyi = true;
  simpanSinkronLokal();
  perbaruiUISinkron();
  toast('Sinkron dimatikan di perangkat ini.');
}

async function ambilAudioKeSini() {
  const item = semua.find((x) => x.id === idDetail);
  if (!item || !sinkron) return;
  const tombol = $('#btnAmbilAudio');
  tombol.disabled = true;
  tombol.textContent = 'Mengunduh…';
  try {
    const blob = await ambilAudioServer(sinkron.kode, item);
    item.audio = blob;
    if (blob.type) item.mime = blob.type;
    await tulisItem(item);
    await muatData();
    bukaDetail(item.id);
    toast('Rekaman sudah diunduh ke perangkat ini.');
  } catch (e) {
    console.error(e);
    toast('Rekaman gagal diunduh. Periksa koneksi lalu coba lagi.');
  } finally {
    tombol.disabled = false;
    tombol.textContent = '⬇️ Ambil rekaman ke HP ini';
  }
}

window.addEventListener('beforeunload', (ev) => {
  if (merekam) {
    ev.preventDefault();
    ev.returnValue = '';
  }
});

mulai();
