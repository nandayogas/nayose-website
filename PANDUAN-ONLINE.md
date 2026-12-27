# PANDUAN ONLINE — nayose.my.id (website pribadi Nanda Yoga / Nayo7See)

Website statis (HTML/CSS, tanpa framework, tanpa CDN) + API registry kecil
untuk fitur **Pantau dari Jauh** (Vercel serverless functions, Node, tanpa
dependency). Isi folder ini:

```
index.html                  Beranda
nayoserver/index.html       Halaman download NayoServer
nayoserver/version.json     TEMPLATE cek update aplikasi (lihat langkah 1)
dashboard/index.html        Pantau dari Jauh: ketik nama pengguna -> panel HP
tentang/index.html          Tentang / kontak
assets/style.css            Gaya ungu neon
assets/favicon.svg          Favicon
api/registry/*.js           Endpoint registry (register/update/unregister/lookup)
api/_registry.js            Logika registry + adapter penyimpanan
supabase-registry.sql       Skema tabel registry, jalankan sekali di Supabase
tests/*.test.mjs            Uji lokal: node --test tests/registry.test.mjs tests/dashboard.test.mjs
404.html, robots.txt
PANDUAN-ONLINE.md           File ini (boleh ikut ter-upload, tidak masalah)
```

### Cara kerja Pantau dari Jauh

Pengguna di luar kota membuka `nayose.my.id` → menu **Dashboard** → ketik
**nama pengguna** → halaman memanggil `GET /api/registry/lookup` → diantar ke
panel HP-nya → password admin lokal dimasukkan **di panel HP itu sendiri**.
Pengguna tidak pernah melihat/mengetik alamat tunnel yang berubah-ubah;
aplikasi NayoServer (v1.7.0+) melaporkan alamat panel terakhirnya ke registry
(`register` sekali, `update` tiap alamat berubah/berkala, `unregister` saat
dimatikan).

**Password TIDAK PERNAH ke pusat.** Registry hanya menyimpan:
`username` → `panel_url` terakhir + `secret_hash` (SHA-256 dari bukti
perangkat acak yang dibuat aplikasi; secret mentahnya tidak disimpan) +
`last_seen`. Satu nama pengguna hanya milik satu perangkat: perangkat lain
tidak bisa mengubah/menghapusnya (ditolak `403 not_owner`).

## 1. SEBELUM deploy — dua hal wajib

1. **Taruh APK final** di folder `nayoserver/` dengan nama persis `NayoServer.apk`
   (tombol Download di halaman NayoServer sudah mengarah ke file itu).
   APK sengaja TIDAK disertakan di paket ini.
2. **Isi `nayoserver/version.json`** dengan nilai APK final. Struktur final yang
   dipakai aplikasi v1.6.0:

   ```json
   {"versionCode":10,"versionName":"1.6.0","apkUrl":"https://nayose.my.id/nayoserver/NayoServer.apk","sha256":"(sudah terisi nilai final v1.6.0)","sizeBytes":0,"changelog":["..."],"minAndroid":8}
   ```

   Ganti `sha256` (hash SHA-256 file APK final, huruf kecil) dan `sizeBytes`
   (ukuran APK dalam byte). Contoh hitung di terminal:

   ```
   sha256sum NayoServer.apk
   stat -c%s NayoServer.apk
   ```

   Selama `sha256` masih `(sudah terisi nilai final v1.6.0)` dan `sizeBytes` masih `0`,
   cek update dari aplikasi akan gagal verifikasi — jangan deploy sebelum diisi.

## 2. Deploy ke Vercel (proyek BARU, terpisah dari Studio)

Pilih salah satu:

- **Upload folder/ZIP**: buka vercel.com → Add New → Project → (bila tidak pakai
  Git) gunakan Vercel CLI: `npm i -g vercel`, lalu di dalam folder situs jalankan
  `vercel --prod`. Framework Preset: **Other**. Root Directory: folder ini
  (yang berisi `index.html`). Tidak ada build command, tidak ada output directory.
- **Lewat Git**: push isi folder ini ke repo baru, lalu Import repo itu di Vercel
  sebagai proyek baru. Framework Preset: **Other**, tanpa build command.

Jangan pakai proyek `nayo7see-ai-studio` yang sudah ada — situs ini proyek terpisah.

Folder `api/` otomatis jadi serverless functions oleh Vercel (tidak perlu
konfigurasi routing/build). Endpoint yang hidup setelah deploy:

```
POST /api/registry/register     {username, panelUrl, deviceSecret}
POST /api/registry/update       {username, panelUrl, deviceSecret}
POST /api/registry/unregister   {username, deviceSecret}
GET  /api/registry/lookup?username=<nama>
```

### 2b. Siapkan penyimpanan registry (WAJIB sebelum Pantau dari Jauh dipakai)

Tanpa langkah ini registry memakai store memori per-instance: data hilang
tiap instance serverless mati dan antar-instance tidak konsisten. Itu hanya
untuk uji lokal — **produksi wajib Supabase**.

1. Buka Supabase Dashboard → project yang dipakai (boleh project yang sama
   dengan Studio; tabel registry terpisah total, tidak mencampur tabel
   Studio) → **SQL Editor** → tempel isi `supabase-registry.sql` → **Run**.
   Itu membuat tabel `public.nayoserver_registry`
   (`username` PK, `panel_url`, `secret_hash`, `last_seen`, `created_at`)
   dengan RLS aktif **tanpa policy publik** — anon/authenticated key tidak
   bisa membaca/menulisnya sama sekali.
2. Di proyek Vercel website ini: **Settings → Environment Variables**,
   tambahkan dua variabel (Production; Preview boleh sekalian bila mau uji):
   - `SUPABASE_URL` — URL project Supabase (dari Supabase → Settings → API).
   - `SUPABASE_SERVICE_ROLE_KEY` — service_role key (dari tempat yang sama).
     Ini kunci rahasia server: hanya di env Vercel, jangan pernah ditaruh di
     HTML/JS publik, repo publik, atau aplikasi Android.
3. Deploy ulang (env baru baru terbaca setelah deploy berikutnya).

## 3. Pasang domain nayose.my.id

Registrar dan DNS tetap keputusan Boss: panduan ini tidak mengubah record apa
pun sendiri. Nilai DNS selalu salin persis dari yang ditampilkan Vercel saat
itu.

1. Di proyek Vercel yang baru: **Settings → Domains → Add** → ketik `nayose.my.id`
   → Add. (Vercel biasanya menawarkan sekalian `www.nayose.my.id`; boleh diterima,
   redirect-nya diatur Vercel.)
2. Vercel akan menampilkan nilai DNS yang harus dipasang. **Salin nilai persis
   seperti yang ditampilkan Vercel saat itu** — jangan menebak dari panduan ini.
   Umumnya untuk domain utama (apex) Vercel meminta **A record** untuk host `@`
   yang menunjuk ke IP yang ditampilkan, dan `www` berupa CNAME ke target yang
   ditampilkan.
3. Buka panel DNS di registrar tempat `nayose.my.id` dibeli, tambahkan/ubah record
   sesuai nilai dari Vercel, simpan.
4. **JANGAN sentuh record `studio`** (`studio.nayose.my.id` milik AI Studio yang
   sudah live). Yang diubah hanya record apex `@` (dan `www` bila dipakai).
5. Tunggu propagasi DNS (menit sampai beberapa jam). Di Vercel, status domain
   berubah jadi valid dan sertifikat HTTPS diterbitkan otomatis.

## 4. Rilis versi NayoServer baru (setelah situs online)

1. Ganti `nayoserver/NayoServer.apk` dengan APK versi baru (nama file tetap sama).
2. Update `nayoserver/version.json`: naikkan `versionCode` (harus lebih besar dari
   versi sebelumnya) dan `versionName`, ganti `sha256` + `sizeBytes` sesuai APK
   baru, tulis `changelog` baru. `apkUrl` dan `minAndroid` ubah hanya bila perlu.
3. Update juga teks versi + riwayat versi di `nayoserver/index.html` (dan badge
   versi di `index.html` bila berubah).
4. Deploy ulang proyek Vercel yang sama (`vercel --prod` atau push Git).
5. Aplikasi pengguna yang versinya lebih lama akan melihat update saat cek update.

## 5. Checklist verifikasi setelah online

- [ ] `https://nayose.my.id/` terbuka, kartu proyek tampil rapi di HP dan desktop.
- [ ] `https://nayose.my.id/nayoserver/` terbuka; tombol Download mengunduh
      `NayoServer.apk` (bukan 404, bukan halaman HTML).
- [ ] `https://nayose.my.id/nayoserver/version.json` terbaca sebagai JSON dengan
      `sha256`/`sizeBytes` final (bukan placeholder).
- [ ] `https://nayose.my.id/tentang/` terbuka; tautan GitHub dan Studio benar.
- [ ] `https://studio.nayose.my.id` tetap live seperti sebelumnya.
- [ ] Dari aplikasi NayoServer versi lama: cek update menemukan versi baru,
      unduhan lolos verifikasi SHA-256, dan terpasang menimpa tanpa uninstall.
- [ ] `https://nayose.my.id/dashboard/` terbuka; kolomnya **nama pengguna**
      (bukan alamat panel).
- [ ] Registry hidup: buka
      `https://nayose.my.id/api/registry/lookup?username=nama_yang_belum_ada`
      → harus balas JSON `{"error":"not_found"}` (bukan 404 halaman HTML,
      bukan 500). Kalau 500, cek env `SUPABASE_URL` /
      `SUPABASE_SERVICE_ROLE_KEY` dan apakah SQL sudah dijalankan.

### Verifikasi ujung-ke-ujung Pantau dari Jauh

1. Di HP server (NayoServer v1.7.0+): server + alamat publik panel jalan,
   baterai tanpa batas aktif.
2. Menu **Pantau dari Jauh** → buat nama pengguna (mis. `boss_nanda`) →
   aktifkan. Aplikasi mendaftarkan nama itu ke registry.
3. (Opsional, bukti data masuk) Supabase → Table Editor →
   `nayoserver_registry`: ada baris nama pengguna kamu, `panel_url` terisi,
   `secret_hash` 64 karakter hex. Tidak ada kolom password — memang tidak
   pernah ada.
4. Dari HP/komputer lain (atau matikan Wi-Fi, pakai data seluler supaya
   benar-benar dari luar): buka `https://nayose.my.id` → menu **Dashboard**
   → ketik nama pengguna → **Buka Dashboard Saya** → kamu diantar ke panel
   HP server → login pakai password admin lokal di panel itu.
5. Uji alamat berubah: restart tunnel di aplikasi (alamat panel berubah),
   tunggu aplikasi melapor, lalu ulangi langkah 4 — harus tetap sampai ke
   panel tanpa kamu mengetik alamat apa pun.
6. Uji nama salah: ketik nama yang tidak ada di halaman Dashboard → muncul
   pesan nama tidak ditemukan + saran memeriksa ejaan/mengaktifkan Pantau
   dari Jauh (bukan error mentah).
7. Uji HP mati: matikan server/HP lebih dari 15 menit, buka Dashboard,
   ketik nama pengguna → muncul peringatan "terakhir terlihat … HP mungkin
   mati" dengan pilihan tetap lanjut.

### Cara Boss memantau dari luar kota (langkah persis)

1. **Sebelum berangkat** (sekali saja): di HP server, pastikan NayoServer
   versi terbaru, server jalan, baterai tanpa batas aktif, HP tercolok
   charger dan terhubung internet. Buka menu **Pantau dari Jauh**, buat nama
   pengguna, aktifkan. Tes sekali dari HP lain/data seluler (langkah
   verifikasi di atas).
2. **Di luar kota**: buka browser HP/komputer → `nayose.my.id` → menu
   **Dashboard** → ketik nama pengguna kamu → **Buka Dashboard Saya**.
3. Kamu sampai di panel HP server di rumah → masukkan password admin lokal
   di situ → pantau/kendalikan seperti biasa.
4. Kalau muncul peringatan "terakhir terlihat …": HP server kemungkinan
   mati/offline (listrik/internet rumah putus, baterai habis). Panel tidak
   bisa dibuka sampai HP itu hidup lagi — tidak ada jalan pintas dari pusat,
   karena servernya memang HP itu sendiri.


Catatan paket 2026-12-27: `nayoserver/NayoServer.apk` (v1.6.0) dan `nayoserver/version.json` final (sha256 + sizeBytes sebenarnya) SUDAH termasuk di ZIP ini. Untuk rilis berikutnya ganti keduanya sesuai langkah di atas.
