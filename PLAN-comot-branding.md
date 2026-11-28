
# ROADMAP — Comot (fork Mori): repo GitHub private + APK siap screenshot

Repo: `ferdinandtezy-dot/Comot` (PRIVATE ✓, commit live: `795ab3e`)
Lokal: `/root/projects/Mori`, branch kerja: `comot-clean`
Aturan: push = irreversible → konfirmasi dulu. Jangan pernah commit `.env`/secret/keystore.

## Status sekarang
- [x] Repo dijadikan private oleh Ferdinand
- [x] 43 file berubah lokal, belum commit (logo, mipmap, 6 screenshot, README, index.html, 9 locale)
- [ ] APK lama (18:22) belum pakai logo baru → perlu rebuild
- [ ] Token GitHub tidak ada di VPS → push butuh token dari user

---

## FASE 1 — Bersihkan & commit aset GitHub (repo tampil rapi)
1. Buang dari staging 3 sampah: `tmp-shots/`, `PLAN-comot-branding.md`, `assets/icon-candidates/`
2. Audit: grep `.env` / keystore / `*.key` / token di diff → harus 0
3. `git add`: logo (`assets/icon.png`, `assets/brand/`, `public/icon-*.png`), mipmap 15 file,
   6 webp, README.md, CHANGELOG/CONTRIBUTING/GUIDE, cli/README, public/index.html, 9 locale
4. Commit: `branding: logo Comot, screenshot baru, hapus BTC/coflyn`
5. Push ke `comot-clean` → verifikasi

**Hasil:** GitHub bersih dari MORI + BMC, logo & screenshot baru tampil.

---

## FASE 2 — Rebuild APK dengan branding baru (biar kamu bisa screenshot di HP)
1. Icon launcher sudah terpasang (15 mipmap + foreground)
2. Cek `applicationId` tetap `com.mori.downloader`, label = `Comot`
3. `./gradlew assembleRelease` (`JAVA_HOME=/opt/java/jdk-21.0.13+9`)
4. Sign pakai keystore `/root/backups/Mori-release.keystore.bak` (alias `mori`)
5. Verifikasi: `aapt dump badging` → label="Comot", icon terpasang, versi 4.6.0
6. Simpan ke `/root/mori-build/Comot-v4.6.0-branded.apk`

**Hasil:** 1 file APK siap install di HP kamu.

---

## FASE 3 — Kirim ke kamu + screenshot
1. Kirim APK via Telegram (`MEDIA:`)
2. Kamu install, ambil screenshot sendiri (HOME / GALLERY / TOOLS / HISTORY / SETTINGS)
3. Kamu kirim balik screenshot → aku ganti `assets/1-6.webp`
4. Commit + push ulang (opsional)

---

## Yang TIDAK disentuh (biar app nggak rusak)
- `com.mori.downloader` (applicationId)
- `libmorisec.so` + `System.loadLibrary("morisec")` + `getEngineSecurityKeyNative`
- key `"mori_*"` di localStorage/SharedPreferences (data user)
- dependency `coflyn/scrapr` & `coflyn/tribe`
- Umum: `nine-router.service`, routing/iptables/WARP, `.env`

## Pending di luar roadmap
- `scraperFetch` butuh CapacitorHttp → uji penuh hanya di APK
- MediaFire live, Doodstream CF, Android CI, test suite = terbuka
