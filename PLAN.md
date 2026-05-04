# Morph Stats Dashboard Plan

## Context
Plugin `pi-morphllm-plugin` ingin punya dashboard web statistik penggunaan Morph yang berjalan otomatis di background, bisa dinonaktifkan lewat config, dan hanya bisa diakses saat command terkait tersedia. Dashboard harus cocok untuk workflow lokal maupun SSH, dengan host/IP bind yang bisa diatur di `morph.json`, default ke localhost, token tetap tanpa expiry di query string URL, dan port non-umum. Desain dashboard harus mengikuti `DESIGN.md`. Dry run tidak dicatat sebagai aktivitas stats. Struktur utama dashboard harus rapi per project/repo/folder, lalu menampilkan daftar file yang diedit di dalam masing-masing group.

## Approach
Tambahkan subsistem stats dan dashboard server kecil yang dikelola extension saat startup. Runtime akan mencatat event penggunaan tool Morph yang benar-benar dieksekusi dan compaction ke storage lokal berbasis JSONL, lalu dashboard web membaca agregasi dari storage itu. Untuk multiple API key, stats akan menyimpan identifier aman berbasis 10 karakter terakhir key tanpa menampilkan secret penuh atau label. Fitur diaktifkan oleh config baru di `morph.json`; saat nonaktif, server tidak dijalankan dan command `/morph_stats` tidak diregister. Command dipakai untuk menampilkan URL dashboard, token, bind host, dan ringkasan akses, bukan untuk menyalakan server on-demand. Data stats memakai retention 30 hari dan event yang lebih lama akan otomatis dihapus.

## Files to modify
- `extensions/morph/config.js`
- `extensions/morph/index.js`
- `.pi/morph.json.example`
- `README.md`
- `test/config.test.mjs`
- `test/extension.test.mjs`
- `test/package.test.mjs`
- `DESIGN.md` (read-only reference only)
- kemungkinan file baru di `extensions/morph/` untuk stats/dashboard renderer

## Reuse
- Config loading/saving di `extensions/morph/config.js`
- Command registration pattern di `extensions/morph/index.js`
- Status reporting pattern di `extensions/morph/index.js`
- Existing event hooks `tool_result`, `session_before_compact`, dan command handlers di `extensions/morph/index.js`
- `DESIGN.md` sebagai visual system untuk dashboard HTML/CSS

## Steps
- [ ] Audit hook yang paling tepat untuk mencatat semua penggunaan Morph tool dan compaction beserta metadata file/path.
- [ ] Tambah schema config dashboard stats di `morph.json` dengan default aman untuk host, port, token, enabled, storage path, dan retention 30 hari.
- [ ] Rancang format storage stats lokal berbasis JSONL yang mendukung agregasi hemat compaction, grouping per project/repo/folder dengan daftar file edit di dalamnya, histori tool, filter global/per project, dan hit per API key dengan identifier 10 karakter terakhir key.
- [ ] Implementasikan collector stats runtime yang selalu aktif saat fitur enabled, termasuk cleanup otomatis untuk event yang sudah lewat 30 hari.
- [ ] Implementasikan server/dashboard web yang auto-run saat extension load, bind ke host/port config, dan menyajikan HTML sesuai `DESIGN.md`.
- [ ] Register command `/morph_stats` hanya saat fitur enabled untuk menampilkan URL dengan token query string, host, port, ringkasan singkat stats, dan petunjuk akses SSH.
- [ ] Tambah test untuk config parsing, conditional command registration, runtime stats behavior, dan identifier multi-key berbasis 10 karakter terakhir API key.
- [ ] Dokumentasikan config dan workflow akses dashboard di README.

## Verification
- Jalankan test Node untuk config/extension/package.
- Verifikasi command `/morph_stats` hanya muncul saat config enabled.
- Verifikasi server bind ke host/port config dan URL berisi token tetap dari config.
- Verifikasi stats file JSONL terisi saat `morph_fastapply`, WarpGrep, dan compaction berjalan, tetapi dry run `morph_fastapply` tidak tercatat.
- Verifikasi cleanup otomatis menghapus event yang lebih lama dari 30 hari.
- Verifikasi dashboard mengelompokkan data rapi per project/repo/folder dengan daftar file edit di tiap group, menampilkan hit multiple API key memakai identifier 10 karakter terakhir key, dan tetap bisa diakses via SSH port forwarding saat bind `127.0.0.1`.
