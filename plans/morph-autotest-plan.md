# Morph Autotest Plan

## Context
Kita ingin menambah workflow testing bergaya autonomous E2E di `pi-morphllm-plugin`, tetapi dijalankan sebagai rangkaian sesi browser yang pendek per halaman atau per subflow agar lebih cepat, lebih stabil, dan lebih mudah dianalisis daripada satu run panjang. UX yang diinginkan mirip TestSprite, namun dengan pendekatan yang lebih praktis untuk developer loop: lebih sedikit marketing magic, lebih code-aware diagnosis, dan next-action output yang lebih tajam untuk agent. Sistem juga perlu mengumpulkan semua hasil sesi beserta recording, lalu menghasilkan rangkuman final lintas sesi.

## Approach
Bangun dua lapis yang saling melengkapi sejak V1, dengan code-aware analysis sebagai bagian inti, bukan tambahan opsional:

1. `morph-autotest` sebagai skill/engine utama untuk:
   - mengklasifikasi target (`url`, `pr`, `local`),
   - menentukan mode (`smoke`, `regression`, `journey`, `focused`),
   - memecah target menjadi beberapa session pendek per subflow,
   - melakukan analisis sisi kode lebih dulu bila codebase tersedia agar agent memahami route, komponen, auth flow, form handler, API touchpoint, dan area risiko,
   - memilih tool Morph yang sesuai (`morph_browser_test_url` atau `morph_preview_test_pr`),
   - menganalisis hasil browser test dengan konteks codebase,
   - dan menghasilkan final report yang agent-friendly.
2. slash command sebagai orchestrator UX yang:
   - memulai tanya-jawab interaktif untuk mengumpulkan semua context yang dibutuhkan,
   - meminta detail target, fokus, auth, dan PRD markdown bila belum tersedia,
   - tidak mengekspos parameter teknis ke user,
   - lalu wajib memanggil skill `morph-autotest` sebagai engine utama,
   - sehingga logic inti tetap hidup di skill, bukan tersebar di handler command.

Arah desain V1: sistem tetap bersifat E2E secara konsep, tetapi eksekusinya dibagi per subflow. Auth/login digabung ke sesi target pertama bila flow itu membutuhkan akses, sehingga skill dan command perlu meminta konteks kredensial/auth saat diperlukan. Sebelum test dimulai harus ada guard/preflight gate: jika target, PRD markdown, auth context, atau prasyarat lain belum terpenuhi, run tidak boleh dimulai sampai kebutuhan itu dipenuhi. Hasil akhir berupa rangkuman markdown human-readable yang mengumpulkan semua recording per sesi, bukan merge video fisik.

## Files to modify
- `skills/` (skill baru, kemungkinan `skills/morph-autotest/SKILL.md`)
- `package.json`
- `README.md`
- `prompts/` bila perlu untuk surface area guidance
- kemungkinan docs/examples tambahan untuk command entrypoint
- kemungkinan command registration di `extensions/morph/index.js` pada fase berikutnya jika slash command benar-benar jadi dibuat

## Reuse
- `skills/morph-preview-pr/SKILL.md` untuk pola PR preview validation
- `skills/morph-production-tester/SKILL.md` untuk code-aware browser testing pada direct URL
- `skills/morph-reviewer/SKILL.md` untuk output validation mindset
- `skills/morph-power-user/SKILL.md` untuk tool selection policy
- `morph_browser_test_url` untuk sesi direct URL publik
- `morph_preview_test_pr` untuk sesi preview deployment PR
- `warpgrep_codebase_search` untuk mencari route, komponen, handler, auth flow, dan suspect files saat failure

## Steps
- [ ] Finalkan kontrak antara slash command dan skill: command bertindak sebagai launcher/orchestrator, sedangkan semua reasoning, session splitting, diagnosis, dan reporting tetap berada di `morph-autotest`.
- [ ] Finalkan target model: informasi minimal apa saja yang harus dikumpulkan slash command lewat tanya-jawab (`url`/`pr`, fokus, expected outcome, risk area, auth context, dan PRD markdown) tanpa memakai parameter eksplisit.
- [ ] Definisikan heuristik session splitting: kapan satu flow dipecah jadi beberapa sesi, batas default jumlah sesi, dan batas langkah per sesi.
- [ ] Definisikan mode testing (`smoke`, `regression`, `journey`, `focused`) dan keluaran yang diharapkan untuk masing-masing mode, termasuk bagaimana setiap mode menilai kesesuaian terhadap PRD/acceptance criteria.
- [ ] Definisikan code-analysis phase sebelum execution: kapan wajib membaca codebase, artefak apa yang dicari (`route`, `component`, `auth`, `form`, `API touchpoint`, `suspect files`), dan bagaimana hasil analisis itu memengaruhi subflow plan.
- [ ] Definisikan execution routing: kapan pakai `morph_browser_test_url`, kapan pakai `morph_preview_test_pr`, bagaimana menangani target lokal/non-publik, dan kapan slash command harus berhenti pada preflight gate untuk meminta auth context, PRD markdown, atau prasyarat lain yang belum ada.
- [ ] Definisikan failure analysis flow: kapan melakukan `warpgrep_codebase_search`, bagaimana memetakan failure ke file/route/component, bagaimana membedakan bug vs flaky vs env issue, dan bagaimana menandai gap terhadap PRD/expected behavior.
- [ ] Definisikan bagaimana hasil akhir harus menyatukan dua sumber bukti: observasi browser dan analisis kode, sehingga diagnosis tidak hanya berbasis video/result text.
- [ ] Definisikan preflight guard checklist: data apa saja yang wajib ada sebelum run, urutan pertanyaan command, kondisi yang membuat run diblok, dan kapan AI boleh menyimpulkan detail dari jawaban user.
- [ ] Definisikan final report schema dalam format markdown: status keseluruhan, hasil per sesi, semua recording/artifact links, root-cause hints, next actions untuk agent, dan section khusus `PRD alignment` atau `Expectation alignment`.
- [ ] Setelah logika fix, implementasikan skill baru dan dokumentasinya; command wrapper bisa mengikuti setelah UX engine stabil.

## Verification
- Review beberapa contoh prompt target: URL publik biasa, PR preview, flow auth, dan flow checkout.
- Simulasikan apakah heuristic splitting menghasilkan sesi yang cukup pendek dan tidak over-testing.
- Pastikan final report cukup tajam untuk dipakai agent fixing, bukan hanya pass/fail narrative.
- Pastikan preflight guard benar-benar mencegah run dimulai saat kebutuhan minimum belum lengkap.
- Pastikan hasil akhir memuat ringkasan semua recording per sesi dalam markdown yang mudah discan.
- Pastikan hasil akhir bisa menjawab tiga hal: `apakah flow berjalan`, `apakah hasilnya sesuai PRD/ekspektasi`, dan `bagian kode mana yang paling mungkin terkait`.
- Jika slash command dibuat, pastikan command hanya menjadi launcher tipis yang selalu memanggil skill dan tidak menduplikasi logic diagnosis/planning.

## Open questions
- Untuk session splitting default, apakah kamu lebih condong ke batas berbasis jumlah halaman, jumlah subflow, atau budget langkah total?
- Final summary diputuskan memakai markdown human-readable; perlu dipastikan apakah markdown itu juga perlu struktur semi-stabil untuk konsumsi agent lanjutan.
- Auth flow diputuskan digabung ke session target pertama; command perlu format pertanyaan auth yang jelas saat kredensial belum tersedia.
- Slash command diputuskan berbasis tanya-jawab interaktif tanpa parameter; daftar pertanyaan minimum V1 mencakup target, PRD markdown, fokus, expected outcome, risk area, dan auth bila perlu.
- PRD V1 diputuskan berbentuk markdown; bila user belum punya dokumen formal, AI boleh membantu menyusun temporary PRD dari jawaban user, lalu preflight belum lolos sampai user menyetujui baseline markdown itu.
- Guard minimum V1: target jelas, PRD markdown tersedia/approved, fokus dan expected outcome jelas, auth context tersedia bila dibutuhkan, preview deployment tersedia untuk mode PR, dan URL publik valid untuk mode URL.
