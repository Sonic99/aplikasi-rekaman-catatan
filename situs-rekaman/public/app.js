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

const $ = (s, akar = document) => akar.querySelector(s);
const $$ = (s, akar = document) => Array.from(akar.querySelectorAll(s));

let db = null;
let semua = [];
let jenisAktif = 'semua';
let kunciCari = '';
let idDetail = null;
let urlDetail = null;
let logoData = '';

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
function renderSemua() {
  renderStatistik();
  renderDaftar();
  renderTerakhir();
  $('#cntCatatan').textContent = String(semua.length);
}

function renderStatistik() {
  const total = semua.length;
  const audio = semua.filter((x) => x.audio).length;
  const totalDetik = semua.reduce((n, x) => n + (Number(x.durasi) || 0), 0);
  const bulan = hariIniISO().slice(0, 7);
  const bulanIni = semua.filter((x) => String(x.tanggal || '').startsWith(bulan)).length;
  $('#statTotal').textContent = String(total);
  $('#statAudio').textContent = String(audio);
  $('#statDurasi').textContent = totalDetik ? `total ${durasiManusia(totalDetik)}` : 'belum ada rekaman';
  $('#statBulan').textContent = String(bulanIni);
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
      ${item.audio ? `<span class="chip-kat chip-audio">🎧 ${esc(mmss(item.durasi))}</span>` : '<span class="chip-kat chip-audio">✍️ tanpa rekaman</span>'}
      ${item.tempat ? `<span class="kartu-tempat">${esc(item.tempat)}</span>` : ''}
    </div>
    ${ket ? `<p class="kartu-ket">${esc(ket)}</p>` : ''}
  </button>`;
}

function daftarTampil() {
  let hasil = semua.slice();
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
  const lima = semua.slice(0, 3);
  $('#kotakTerakhir').hidden = lima.length === 0;
  $('#daftarTerakhir').innerHTML = lima.map(kartuHTML).join('');
}

function renderChips() {
  const jumlah = (j) => semua.filter((x) => x.jenis === j).length;
  const tombol = ['semua', ...JENIS].map((j) => {
    const label = j === 'semua' ? 'Semua' : j;
    const n = j === 'semua' ? semua.length : jumlah(j);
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

  const pilihan = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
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
  $('#formSimpan').hidden = true;
  $('#timer').textContent = '00:00';
  aturStatus('Tekan tombol mikrofon untuk mulai merekam');
  await muatData();
  pindahTab('catatan');
  toast('Catatan tersimpan. Buka tab Laporan untuk mengubahnya jadi laporan.');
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

  if (urlDetail) { URL.revokeObjectURL(urlDetail); urlDetail = null; }
  if (item.audio) {
    urlDetail = URL.createObjectURL(item.audio);
    $('#audioDetail').src = urlDetail;
    $('#kotakAudioDetail').hidden = false;
  } else {
    $('#audioDetail').removeAttribute('src');
    $('#audioDetail').load();
    $('#kotakAudioDetail').hidden = true;
  }
  if (!$('#dlgDetail').open) $('#dlgDetail').showModal();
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
  toast('Perubahan tersimpan.');
}

function tutupDetail() {
  $('#audioDetail').pause?.();
  if (urlDetail) { URL.revokeObjectURL(urlDetail); urlDetail = null; }
  idDetail = null;
  if ($('#dlgDetail').open) $('#dlgDetail').close();
}

async function hapusCatatan(id) {
  const item = semua.find((x) => x.id === id);
  if (!item) return;
  if (!confirm(`Hapus catatan “${item.judul}”${item.audio ? ' beserta rekamannya' : ''}? Tindakan ini tidak bisa dibatalkan.`)) return;
  await hapusItem(id);
  tutupDetail();
  await muatData();
  toast('Catatan dihapus.');
}

function unduhAudio() {
  const item = semua.find((x) => x.id === idDetail);
  if (!item || !item.audio) return;
  const tautan = document.createElement('a');
  tautan.href = URL.createObjectURL(item.audio);
  tautan.download = `${slug(item.judul)}-${item.tanggal || 'rekaman'}.${ekstensiAudio(item.mime || item.audio.type)}`;
  document.body.appendChild(tautan);
  tautan.click();
  tautan.remove();
  setTimeout(() => URL.revokeObjectURL(tautan.href), 4000);
  toast('Rekaman diunduh ke folder unduhan.');
}

/* ---------------- Laporan ---------------- */
let htmlLaporan = '';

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
    return;
  }

  htmlLaporan = kertasHTML(dipilih, { dari, sampai, jenis, judul, penyusun });
  $('#laporanKertas').innerHTML = htmlLaporan;
  $('#laporanKertas').hidden = false;
  $('#aksiLaporan').hidden = false;
  $('#laporanKertas').scrollIntoView({ behavior: 'smooth', block: 'start' });
  toast(`Laporan berisi ${dipilih.length} catatan sudah disusun.`);
}

function kertasHTML(daftar, meta) {
  const totalDetik = daftar.reduce((n, x) => n + (Number(x.durasi) || 0), 0);
  const jumlahAudio = daftar.filter((x) => x.audio).length;
  const perJenis = JENIS
    .map((j) => ({ j, n: daftar.filter((x) => (x.jenis || 'Lainnya') === j).length }))
    .filter((o) => o.n > 0);
  const periode = meta.dari === meta.sampai
    ? tanggalIndo(meta.dari, true)
    : `${tanggalIndo(meta.dari, true)} s.d. ${tanggalIndo(meta.sampai, true)}`;
  const jenisTeks = meta.jenis === 'semua' ? 'Semua jenis' : meta.jenis;

  const baris = daftar.map((x, i) => `<tr>
      <td>${i + 1}</td>
      <td>${esc(tanggalIndo(x.tanggal))}</td>
      <td>${esc(x.judul || '-')}</td>
      <td>${esc(x.jenis || 'Lainnya')}</td>
      <td>${esc(x.tempat || '-')}</td>
      <td>${x.audio ? esc(mmss(x.durasi)) : '-'}</td>
      <td>${esc(ringkas(x.catatan, 150)) || '-'}</td>
    </tr>`).join('');

  const lampiran = daftar.map((x, i) => `<div class="lap-lampiran">
      <h4>${i + 1}. ${esc(x.judul || '(tanpa judul)')} — ${esc(tanggalIndo(x.tanggal, true))}</h4>
      <p>${esc((x.catatan || '').trim()) || '<em>Belum ada isi catatan.</em>'}</p>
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
        <tr><th style="width:26px">No</th><th style="width:74px">Tanggal</th><th>Judul</th><th style="width:60px">Jenis</th><th style="width:96px">Tempat</th><th style="width:46px">Durasi</th><th>Ringkasan</th></tr>
      </thead>
      <tbody>${baris}</tbody>
    </table>

    <h4 class="lap-h3">Lampiran: isi catatan</h4>
    ${lampiran}

    <div class="lap-ttd">
      <div>
        <p>Disusun oleh${meta.penyusun ? `<br>${esc(meta.penyusun)}` : ''}</p>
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

function cetakLaporan() {
  if (!htmlLaporan) { toast('Buat laporan dulu.'); return; }
  const lapisan = $('#lapisanCetak');
  lapisan.innerHTML = htmlLaporan;
  const bereskan = () => { lapisan.innerHTML = ''; window.removeEventListener('afterprint', bereskan); };
  window.addEventListener('afterprint', bereskan);
  setTimeout(() => window.print(), 120);
}

function unduhHTML() {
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
    .lap-ttd{display:flex;justify-content:flex-end;margin-top:26px}
    .lap-ttd div{text-align:center;font-size:11.5px;min-width:210px}
    .lap-ttd .garis{height:64px}
    .lap-ttd .nama{border-top:1px solid #9fb0c8;padding-top:4px;font-weight:700}
    @media print{body{background:#fff;padding:0}.kertas{box-shadow:none;padding:0}}
  `;
  const dokumen = `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>${esc($('#lapJudul').value.trim() || 'Laporan')}</title><style>${gaya}</style></head><body>${htmlLaporan}</body></html>`;
  const tautan = document.createElement('a');
  tautan.href = URL.createObjectURL(new Blob([dokumen], { type: 'text/html;charset=utf-8' }));
  tautan.download = `laporan-${slug($('#lapJudul').value.trim() || 'catatan')}-${$('#lapDari').value || ''}.html`;
  document.body.appendChild(tautan);
  tautan.click();
  tautan.remove();
  setTimeout(() => URL.revokeObjectURL(tautan.href), 4000);
  toast('Laporan diunduh. Bisa dibuka di browser lalu dicetak.');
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

/* ---------------- Awal ---------------- */
async function mulai() {
  const d = new Date();
  $('#tglHariIni').textContent = `${d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;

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
  await muatData();
  renderChips();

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

$('#btnBuatLaporan').addEventListener('click', buatLaporan);
$('#btnCetak').addEventListener('click', cetakLaporan);
$('#btnUnduhHtml').addEventListener('click', unduhHTML);

$('#btnBantuan').addEventListener('click', () => $('#dlgBantuan').showModal());
$('#btnTutupBantuan').addEventListener('click', () => $('#dlgBantuan').close());

window.addEventListener('beforeunload', (ev) => {
  if (merekam) {
    ev.preventDefault();
    ev.returnValue = '';
  }
});

mulai();
