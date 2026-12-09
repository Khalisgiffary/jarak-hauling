# Mining Hauling Distance Dashboard

Dashboard GIS berbasis React dan TypeScript untuk pengelolaan jaringan jalan hauling tambang. Aplikasi browser yang disertakan merupakan **demonstrasi interaktif**, bukan sistem GIS yang sudah terhubung ke lingkungan produksi. Titik dan jaringan jalan sintetis disimpan di penyimpanan lokal browser, sedangkan rute dihitung menggunakan algoritma Dijkstra berdasarkan geometri segmen jalan. Aplikasi ini tidak mengklaim bahwa database tambang, layanan impor GIS, penyedia identitas, atau orthophoto sungguhan telah terhubung.

## Menjalankan dashboard

Persyaratan: Node.js 20+ dan npm.

```powershell
npm.cmd install
npm.cmd run dev
```

Buka alamat lokal yang ditampilkan oleh Vite. Untuk membuat bundle frontend produksi:

```powershell
npm.cmd run build
npm.cmd run preview
```

Data awal terdiri dari 28 loading point, 12 destination, 18 segmen jalan yang saling terhubung, dan satu contoh kalkulasi (LP-03 ke DS-01). Rute contoh melewati MHR-01; tiga geometri jalan pertama memiliki panjang total sekitar 6,84 km. Perubahan data dan kalkulasi rute pada frontend hanya disimpan di browser ini. Gunakan **Settings → Reset demo data** untuk memulihkan data awal.

## Fitur demonstrasi

- Navigasi dashboard, daftar jarak hauling, database loading point / destination / jalan, penampil peta, laporan, pengaturan, dan matriks jarak.
- Peta Leaflet dengan pan/zoom, skala, koordinat, mode layar penuh, popup objek, kontrol visibilitas layer, serta basemap jalan, satelit, dan topografi.
- Kalkulasi rute Dijkstra berdasarkan panjang geometri polyline dan tidak menggunakan segmen berstatus Closed atau Inactive. Tersedia jarak horizontal 2D dan jarak 3D dengan penyesuaian elevasi titik awal/akhir. Tidak ada fallback berupa jarak garis lurus.
- CRUD lokal di browser, pencarian tabel, filter/sortir/paginasi rute, ekspor CSV / Excel, dan pratinjau impor CSV / GeoJSON titik setelah validasi.
- Matriks jarak dan pengaturan batas warna untuk jarak pendek / sedang / jauh.

### Batasan demonstrasi

- Aplikasi belum terhubung ke database produksi dan belum memiliki autentikasi produksi atau penerapan izin akses di server. Pengaturan role hanya pratinjau tampilan.
- Impor melalui browser mendukung CSV / GeoJSON titik dengan nilai numerik `easting` dan `northing` (koordinat meter pada jaringan sintetis lokal). Impor jalan, shapefile, KML/KMZ, XLSX, DXF, dan pemrosesan GeoTIFF memerlukan backend GIS dan alur validasi. UI akan melaporkan operasi yang belum didukung, bukan menyatakan bahwa impor berhasil.
- Perhitungan 3D yang ditampilkan menggunakan elevasi titik awal dan akhir untuk tiap rute, bukan profil elevasi hasil survei sepanjang jalan. Perhitungan 3D yang akurat memerlukan geometri survei dengan nilai Z.
- Tile jalan, satelit, dan topografi diambil dari OpenStreetMap, Esri, dan OpenTopoMap. Layanan eksternal tersebut memiliki ketentuan ketersediaan, lisensi, atribusi, dan batas penggunaan masing-masing. Orthophoto dapat ditambahkan lewat konfigurasi tile atau upload FastAPI.
- Koordinat dan trase jalan sintetis dalam demonstrasi ini hanya ilustrasi dan **tidak sesuai untuk operasi tambang atau keputusan rekayasa**.

## Custom orthophoto di Map Viewer

### Impor Surpac STR ke dataset Pit Kawasan

1. Di **Loading Point**, **Destination**, atau **Main Hauling Road**, pilih **Import data** dan buka file STR teks. Di Destination, pilih beberapa file STR untuk satu batch.
2. Di pratinjau, konfirmasi **EPSG:32751 (UTM 51S), meter** jika itu CRS yang digunakan oleh proyek Surpac. Periksa jumlah fitur, masalah per baris, dan duplikat. Segmen titik dengan lebih dari satu vertex perlu ditinjau di Surpac.
3. Untuk MHR, pilih kelompok nomor string dan label yang sudah diperiksa. Konfirmasi status dan arah ruas untuk batch yang dipilih. Impor kelompok dengan status atau arah berbeda dalam batch terpisah. Saat memilih arah searah, urutannya merujuk pada urutan vertex di STR.
4. Klik **Confirm import**. Hasil impor STR masuk ke **Dataset Utama** dan tersimpan di browser ini. Data Pit Kawasan yang sudah tersimpan langsung tersedia. Pilih **Data Contoh** untuk jaringan sintetis dan alur CSV/GeoJSON demo.
5. Buka **Open Map**, aktifkan orthophoto, pilih Loading Point dan Destination, lalu klik **Calculate Pit route**. Jarak 2D mengikuti vertex ruas terbuka. Akses titik memerlukan vertex jalan dalam jarak 15 m secara horizontal dan vertikal. Koneksi antarruas memerlukan vertex XYZ yang sama; simpang perlu dibentuk di data survei sebelum impor. Kalkulator menampilkan offset akses dan melaporkan jika tidak ada rute yang terhubung.

File survei dapat tetap di folder lokal. Impor tidak memerlukan API atau upload ke GitHub Pages.

### Tile XYZ untuk GitHub Pages

1. Buka ECW atau halaman GeoPDF yang bergeoreferensi di QGIS dengan driver yang sesuai. Untuk PDF biasa, gunakan **Georeferencer** di QGIS dan masukkan titik kontrol yang koordinatnya diketahui. Ekspor citra sebagai GeoTIFF bergeoreferensi. Jika QGIS tidak dapat membaca ECW, ekspor melalui aplikasi yang mendukung ECW.
2. Untuk menghasilkan tile PNG dengan skema XYZ dan proyeksi Web Mercator (EPSG:3857), jalankan perintah berikut dari lingkungan yang menyediakan GDAL CLI dan modul Python `osgeo_utils`. Sesuaikan rentang zoom dengan resolusi citra.

```powershell
gdalinfo -json orthophoto.tif
python -m osgeo_utils.gdal2tiles --profile=mercator --xyz --webviewer=none --exclude --zoom=12-17 orthophoto.tif orthophoto-tiles
```

3. Publikasikan direktori tile sehingga file dapat diakses melalui HTTPS dengan pola `/{z}/{x}/{y}.png`. Untuk tile kecil yang boleh diakses publik, direktorinya dapat disalin ke `dist` setelah build lalu diunggah bersama hasil build.
4. Buat `.env.local` di root frontend. Ganti URL dan batas contoh dengan cakupan citra yang sebenarnya, dalam urutan `[[lintang selatan, bujur barat], [lintang utara, bujur timur]]` (WGS84). Gunakan metadata `wgs84Extent` dari `gdalinfo -json` untuk menentukan cakupan tersebut.

```dotenv
VITE_ORTHOPHOTO_XYZ='{"name":"Orthophoto lokasi","url":"https://khalisgiffary.github.io/jarak-hauling/orthophoto-tiles/{z}/{x}/{y}.png","bounds":[[-3.89,121.78],[-3.87,121.80]],"minZoom":12,"maxZoom":17,"attribution":"Survei lokasi"}'
```

5. Jalankan `npm.cmd run build -- --base=/jarak-hauling/` dan unggah isi `dist`. Di **Open map → Layers**, aktifkan **Custom orthophoto**. Buka tombol **Orthophoto** untuk mengubah opacity atau zoom ke cakupan. Alur tile ini berjalan tanpa API.

### Upload PDF, ECW, atau GeoTIFF

1. Pada server FastAPI, sediakan GDAL CLI (`gdalinfo`, `gdalwarp`) di PATH dan modul `osgeo_utils.gdal2tiles` di Python yang menjalankan FastAPI. Pastikan `gdalinfo --formats` mencantumkan driver yang dibutuhkan (`PDF`, `ECW`, atau `GTiff`).
2. Atur `ORTHOPHOTO_DIRECTORY` ke direktori persisten yang bisa ditulis server. Untuk produksi, sediakan URL HTTPS dan izinkan origin frontend pada `CORS_ORIGINS` (contohnya `https://khalisgiffary.github.io`). Untuk uji lokal, jalankan `python -m uvicorn backend.main:app`.
3. Tambahkan `VITE_ORTHOPHOTO_API_URL=https://api.example.com` ke `.env.local`, lalu build ulang. Untuk uji lokal, URL API dapat memakai `http://127.0.0.1:8000`.
4. Di **Open map → Orthophoto**, pilih file melalui **Add orthophoto**. Untuk PDF, isi nomor halaman peta (mulai dari 1). Klik **Upload orthophoto**. Setelah tile termuat, gunakan slider opacity atau **Zoom to orthophoto**.

Server membatasi upload hingga 250 MiB dan raster sumber hingga 100 juta piksel. Setiap upload yang berhasil menyimpan tile XYZ di direktori server dan berlaku pada sesi browser saat ini. Gunakan URL tile hasil upload pada konfigurasi XYZ jika layer perlu tersedia saat halaman dibuka kembali. Tile dari API dapat dibuka oleh siapa pun yang memiliki URL. Untuk citra internal, batasi akses melalui pengaturan hosting organisasi.

## Fondasi FastAPI dan database spasial

Persyaratan: PostgreSQL dengan PostGIS dan pgRouting terpasang, Python 3.11+, serta dependensi dalam `backend/requirements.txt`.

1. Buat database yang menyediakan PostGIS dan pgRouting.
2. Terapkan skema database: `psql "$env:DATABASE_URL" -f database/schema.sql`.
3. Atur `DATABASE_URL` dan, jika diperlukan, `CORS_ORIGINS` pada environment proses backend.
4. Pasang dependensi dan jalankan API:

```powershell
python -m pip install -r backend/requirements.txt
python -m uvicorn backend.main:app --reload
```

5. Buka `/docs` untuk dokumentasi OpenAPI otomatis dan `/api/health` untuk memverifikasi koneksi PostGIS.

API akan mengembalikan HTTP 503 jika konfigurasi atau koneksi database tidak tersedia. Endpoint baca untuk loading point, destination, jalan, dan jarak hauling serta endpoint kalkulasi rute pgRouting telah disediakan. Skema SQL mendefinisikan geometri PostGIS, trigger sinkronisasi sisi jaringan rute, dan entitas relasional.

## Panduan deployment

### Publikasi frontend otomatis ke GitHub Pages

Workflow `.github/workflows/deploy.yml` membangun dan menerbitkan frontend setiap kali perubahan masuk ke `main`.

1. Untuk migrasi awal, buat branch setup dari `main` yang ada di GitHub dan masukkan kode sumber serta workflow ke branch tersebut. Di [Settings → Pages](https://github.com/Khalisgiffary/jarak-hauling/settings/pages), ubah **Source** ke **GitHub Actions** sebelum merge ke `main`.
2. Jika perlu, tambahkan `VITE_ORTHOPHOTO_XYZ` dan `VITE_ORTHOPHOTO_API_URL` di **Settings → Secrets and variables → Actions → Variables**. Nilai Vite tersebut masuk ke bundle publik. Jika situs ini juga menyajikan tile di `/jarak-hauling/orthophoto-tiles/`, letakkan tile yang boleh diterbitkan di `public/orthophoto-tiles/` agar Vite menyalinnya ke artefak, atau gunakan URL tile HTTPS terpisah.
3. Setelah mengedit kode, jalankan `npm.cmd run build -- --base=/jarak-hauling/`, commit file yang diubah, lalu push ke `main` atau merge pull request ke `main`.
4. Periksa workflow **Deploy dashboard to GitHub Pages** di [tab Actions](https://github.com/Khalisgiffary/jarak-hauling/actions). Tombol **Run workflow** pada branch `main` dapat digunakan untuk menerbitkan ulang, misalnya setelah memperbarui repository variables. Setelah sukses, buka [dashboard publik](https://khalisgiffary.github.io/jarak-hauling/).

### Publikasi manual dan layanan backend

1. Buat build frontend dengan `npm.cmd run build`, lalu publikasikan folder `dist/` ke hosting statis melalui HTTPS.
2. Deploy layanan FastAPI di belakang ASGI server dan reverse proxy HTTPS. Atur `DATABASE_URL` serta daftar izin produksi untuk `CORS_ORIGINS`; jangan gunakan `--reload` di produksi.
3. Pasang skema pada PostgreSQL yang memiliki PostGIS dan pgRouting. Batasi akses database, atur backup dan pemantauan, lalu verifikasi `/api/health`.
4. Sebelum digunakan secara operasional, konfigurasi penyedia tile organisasi, autentikasi, dan proses ingest GIS.

Frontend saat ini merupakan demonstrasi mandiri di browser dan belum terhubung ke API. Men-deploy frontend dan backend secara bersamaan tidak otomatis menyediakan persistensi data, penerapan autentikasi, atau pemrosesan GIS produksi.

### Pekerjaan yang diperlukan sebelum digunakan di produksi

Konfigurasikan dan uji CRS tambang serta geometri hasil survei yang sebenarnya, masukkan data jaringan dan validasi topologinya, lakukan pemuatan kombinasi rute yang disetujui, dan bangun endpoint CRUD terautentikasi dengan pemeriksaan role, pencatatan audit, otomasi migrasi/deployment, serta transaksi untuk kalkulasi ulang rute. Konfigurasikan penyedia tile berlisensi / layanan orthophoto dan penyedia identitas yang aman. Tambahkan pipeline impor GIS (GDAL, GeoPandas, Shapely, PyProj) dengan pemilihan CRS, pratinjau, validasi, dan pelaporan error yang jelas. Pembuatan laporan PDF dan pelaporan historis perlu dihubungkan ke API produksi. Layanan eksternal atau integrasi backend tidak dianggap berhasil sebelum dikonfigurasi dan diverifikasi.
