# Morph Browser Auth/Profile/Model Plan

## Context
Kita ingin menutup gap antara fitur Morph Browser yang ada di docs dengan wrapper plugin saat ini, khususnya untuk `auth`, `profileId`, dan `model`. Target akhirnya adalah browser autotest yang lebih stabil, lebih hemat langkah, dan tidak perlu login ulang terus untuk protected flows.

Concern terpenting yang muncul adalah storage dan ownership profile. Dari docs, profile dibuat dan dikelola lewat API Morph (`profiles.createProfile`, `listProfiles`, `updateProfile`, `deleteProfile`) dan dipakai ulang dengan `profileId`. Itu berarti profile sangat mungkin hidup di sisi Morph service per account/API context, bukan disimpan lokal di plugin. Karena instalasi ini memakai banyak API key dengan strategi rotasi, support profile tidak aman kalau belum ada desain `sticky API key` atau key-affinity. Tanpa itu, profile yang dibuat dengan key A bisa gagal dipakai saat request berikutnya dijalankan dengan key B.

## Approach
Implementasi dibagi bertahap dengan keputusan arsitektur yang sudah dikunci:

1. Tambah support `auth` dan `model` lebih dulu di `morph_browser_test_url`, karena dua fitur ini low-risk dan tidak tergantung key affinity.
2. Rancang dan implementasikan registry lokal + forced API key selection berbasis hashed fingerprint key.
3. Tambah support `profileId` dan `profileAlias` sebagai fitur `profile-first` untuk recurring protected flows, tetapi hanya setelah resolver sticky-key siap.
4. Ubah `morph-autotest` dan launcher `/morph_autotest` supaya auth strategy menjadi tegas: `profile -> cookies -> username/password -> blocked`, dan preflight harus memverifikasi profile/key affinity sebelum run dimulai.
5. Profile management tools (`list/create/update/register`) mengikuti setelah fondasi affinity stabil.

Prinsip penting:
- plugin lokal tidak menyimpan browser profile/session Morph yang sebenarnya;
- plugin lokal hanya menyimpan metadata registry untuk membantu resolve profile;
- profile run harus memakai API key identity yang sama dengan key saat profile dibuat/di-bind;
- kalau affinity tidak bisa dipenuhi, run harus fail-fast dengan pesan yang jelas.

## Files to modify
- `extensions/morph/index.js`
- `extensions/morph/config.js`
- `README.md`
- `skills/morph-autotest/SKILL.md`
- `test/extension.test.mjs`
- `test/config.test.mjs`
- kemungkinan file state/registry baru, misalnya helper untuk profile registry lokal
- kemungkinan docs/examples tambahan untuk flow profile setup

## Reuse
- `extensions/morph/index.js` sudah punya pola tool execution untuk `morph_browser_test_url` dan `morph_preview_test_pr`
- `extensions/morph/config.js` sudah punya pola config defaults + JSON parsing + API key file loading
- selector multi-key yang ada sekarang bisa diperluas untuk forced selection saat profile dipakai
- `skills/morph-autotest/SKILL.md` sudah punya preflight guard, subflow splitting, dan auth awareness dasar
- docs Morph Browser menunjukkan kontrak parameter yang sudah ada di SDK:
  - `auth`
  - `profileId`
  - `model`
  - profile lifecycle APIs

## Key design decisions

### 1. Storage model untuk profile
- Profile/session login Morph **diasumsikan disimpan di sisi Morph service per API key context**, bukan di lokal plugin.
- Plugin lokal hanya menyimpan registry metadata seperti:
  - `profileId`
  - alias/nama lokal
  - repo/host mapping
  - hashed fingerprint API key yang terkait
  - notes/model preference opsional

### 2. Sticky API key wajib untuk profile
Karena profile diasumsikan terikat ke API key context, maka request yang memakai profile harus dipaksa memakai key yang sama.

Tanpa sticky key:
- `round-robin` dan `random` berpotensi memilih key lain;
- profile tidak ketemu atau tidak valid;
- recurring browser auth jadi flaky.

Karena itu, support `profileId` harus mencakup:
- local registry dengan `createdWithApiKeyFingerprint`;
- resolver yang memetakan `profileId/profileAlias -> apiKey fingerprint -> actual key`;
- forced key selection path yang bypass rotasi normal.

### 3. Auth strategy untuk autotest
Untuk protected flow, policy yang diinginkan:
1. `profileId` / `profileAlias`
2. `auth.cookies`
3. `auth.username/password`
4. `blocked`

Ini membuat recurring runs lebih hemat langkah dan lebih kecil peluang timeout.

## Proposed local registry
Disarankan file baru semacam:
- `~/.pi/agent/morph-profiles.json`

Contoh shape:

```json
{
  "profiles": [
    {
      "alias": "staging-dashboard-admin",
      "profileId": "prof_xxx",
      "repoFullName": "owner/repo",
      "hostPattern": "staging.example.com",
      "createdWithApiKeyFingerprint": "a1b2c3d4e5f67890",
      "preferredModel": "morph-computer-use-v1",
      "notes": "dashboard admin auth profile"
    }
  ]
}
```

Registry ini **bukan** menyimpan cookie atau session actual dari Morph, hanya metadata untuk resolution. Fingerprint key direkomendasikan memakai hash lokal pendek, misalnya `sha256(key).slice(0, 16)`, bukan suffix 10 karakter.

## Proposed tool changes

### `morph_browser_test_url`
Tambahkan parameter baru:
- `auth`
- `profileId`
- `profileAlias`
- `model`

Payload ke Morph SDK harus bisa forward:
- `url`
- `task`
- `recordVideo`
- `maxSteps`
- `model`
- `profileId`
- `auth`
- `externalId`

Behavior rules:
- kalau `profileId` atau `profileAlias` dipakai:
  - resolve sticky API key dulu;
  - kalau tidak bisa resolve, fail-fast.
- kalau `auth.cookies` ada:
  - pakai cookies, tidak perlu login UI.
- kalau `auth.username/password` ada:
  - forward ke Morph SDK auth field.
- kalau protected flow tapi tidak ada `profile/auth` yang valid:
  - autotest preflight harus block.

### Future profile tools
Setelah fondasi affinity selesai, pertimbangkan tool baru:
- `morph_browser_profiles_list`
- `morph_browser_profile_create`
- `morph_browser_profile_update`
- `morph_browser_profile_register`

Tujuan tool-tool ini:
- discover profile yang ada;
- create/update profile via Morph;
- bind profile ke alias lokal dan fingerprint API key;
- bantu autotest memilih profile yang tepat.

## Proposed autotest changes
`morph-autotest` perlu ditingkatkan dari sekadar auth-aware menjadi `auth-strategy-aware`.

Tambahan preflight untuk protected flow:
- apakah route/flow butuh login?
- apakah sudah ada Morph profile untuk environment ini?
- kalau ya, apa `profileId` atau alias-nya?
- kalau belum, apakah ada cookies auth?
- kalau tidak, apakah ada test credentials dan login URL?
- kalau flow ini recurring, sarankan setup profile dulu.

Aturan baru:
- recurring protected autotest default recommendation = profile-first
- preflight gagal kalau profile dipilih tapi sticky key tidak bisa di-resolve
- `/morph_autotest` harus menjelaskan unblock step secara tajam, bukan fallback diam-diam ke login UI

## Steps
- [ ] Audit dan dokumentasikan kontrak parameter Morph Browser yang paling relevan untuk wrapper: `auth`, `profileId`, `profileAlias`, `model`, dan dependency-nya terhadap multi-key behavior.
- [ ] Rancang registry lokal untuk metadata profile, termasuk schema, lokasi file, hashed fingerprint key, dan mapping host/repo/alias.
- [ ] Rancang forced API key selection path untuk profile-based runs, sehingga `profileId`/`profileAlias` tidak memakai rotasi random/round-robin biasa.
- [ ] Tambah support `auth` dan `model` ke `morph_browser_test_url` sebagai perubahan low-risk tahap pertama.
- [ ] Tambah support `profileId`/`profileAlias` ke `morph_browser_test_url` hanya setelah resolver sticky-key siap.
- [ ] Tambah failure modes yang jelas ketika profile tidak bisa dipakai karena key affinity hilang, profile tidak ditemukan, atau registry lokal tidak sinkron.
- [ ] Ubah `morph-autotest` skill agar auth strategy menjadi `profile -> cookies -> username/password -> blocked`.
- [ ] Ubah launcher `/morph_autotest` agar preflight auth menanyakan profile terlebih dahulu untuk recurring protected flows.
- [ ] Rancang atau implementasikan tool profile management (`list/create/update/register`) bila dibutuhkan untuk UX yang wajar.
- [ ] Update README dan contoh penggunaan agar menjelaskan perbedaan `auth`, `cookies`, `profileId`, serta caveat multi-key/sticky API key.
- [ ] Tambah tests untuk direct URL browser tool, config parsing, profile registry resolution, sticky key failure, dan autotest preflight behavior.

## Verification
- Verifikasi `morph_browser_test_url` direct public URL tanpa auth tetap berjalan seperti sekarang.
- Verifikasi `auth.username/password` diteruskan ke payload Morph SDK.
- Verifikasi `auth.cookies` diteruskan dan diprioritaskan untuk skip-login flow.
- Verifikasi `model` override diteruskan ke Morph SDK.
- Verifikasi run dengan `profileId` memaksa API key yang sesuai dan tidak memakai rotasi biasa.
- Verifikasi error yang jelas saat profile dipilih tetapi key pemilik profile tidak ada di pool aktif.
- Verifikasi autotest protected flow memprioritaskan profile dan block saat readiness tidak terpenuhi.
- Verifikasi registry lokal tidak menyimpan secret browser session, hanya metadata non-secret.

## Locked decisions / assumptions
- Asumsi utama plan ini dikunci: profile Morph diperlakukan sebagai resource yang terikat ke API key context di sisi Morph service, sehingga sticky-key dianggap wajib.
- Fingerprint key untuk registry lokal dikunci memakai hashed fingerprint pendek, misalnya `sha256(key).slice(0, 16)`, bukan suffix 10-char.
- Tool user-facing akan mendukung `profileId` dan `profileAlias`, dengan `profileId` sebagai source of truth internal.
- Fase implementasi dikunci bertahap: `auth/model` dulu, lalu sticky-key registry, lalu `profileId/profileAlias`, lalu profile management tools.
