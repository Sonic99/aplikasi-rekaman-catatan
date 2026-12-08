# Aplikasi Rekaman & Laporan

Aplikasi rekaman suara yang hasil rekamannya menjadi catatan dan laporan. Sumber utama ada di
`files/aplikasi-rekaman/` (HTML, CSS, JS, service worker, manifest, ikon), sedangkan
`situs-rekaman/` berisi salinan untuk penerbitan (Worker + D1/R2 untuk sinkron antar perangkat).

## Menyimpan perubahan

1. Sunting `files/aplikasi-rekaman/`. Bila berubah, salin file yang sama ke `situs-rekaman/public/`
   agar versi terbit identik.
2. Periksa sintaks: `node --check files/aplikasi-rekaman/app.js`.
3. Terbitkan ulang ke hosting statis, lalu uji tayangannya.
4. **Setiap selesai mengubah aplikasi, simpan juga ke GitHub secara otomatis** dengan
   `bash .freebuff/push.sh "<pesan commit>"`. Repositori: `Sonic99/aplikasi-rekaman-catatan`
   (remote `origin`, cabang `main`). Jangan menunggu diminta.

## Kunci akses

`origin` memakai SSH dengan kunci di `.freebuff/github-deploy-key` (sudah diatur lewat
`core.sshCommand` repo ini dan tidak ikut tersimpan di Git). Bila kunci hilang — misalnya karena
folder kerja dipulihkan — buat ulang pasangan kunci di `.freebuff/` lalu daftarkan kunci
publiknya sebagai deploy key (akses tulis, judul `freebuff-otomatis`) pada repositori di atas
melalui integrasi GitHub, kemudian jalankan `bash .freebuff/push.sh`.
