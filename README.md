# Kanal qidiruv

O'zbekiston bo'yicha ish/vakansiya Telegram kanallarini topadi, faolligini o'lchaydi va Google Sheets'ga
viloyatlar kesimida yozadi. Butunlay Cloudflare'ning bepul tarifida, 24/7 ishlaydi.

## Qanday ishlaydi

- **Topish**
  - Telegram profil (zaxira raqam, api id/hash) orqali ~1100 ta kalit so'z bilan qidiruv ("Namangan ish bor", "работа Самарканд"…).
  - Telegram'ning "o'xshash kanallar" tavsiyalari, papkalar (t.me/addlist) va heshteglar (#vakansiya, #ish…).
  - Zanjir: ish kanallari postlarida tilga olingan boshqa kanallar (bot orqali kanal ekani tekshiriladi).
  - Qo'lda: botga havola yoki uzatilgan post.
- **O'lchash** (t.me/s sahifasi orqali, har kuni)
  - kunlik postlar (7 kun o'rtachasi), o'rtacha ko'rishlar, faollik (ko'rish/obunachi), obunachilar va haftalik o'sish;
  - oxirgi post, asl manba ulushi (vakansiyani birinchi joylaganmi), shubhali (xarom) postlar ulushi, tili, admin aloqasi.
- **Aniqlash**: ish kanalimi (postlarning qanchasi vakansiya) va viloyati (nom, tavsif, postlardagi joy nomlari). AI ishlatilmaydi.
- **Jadval**: har viloyat — alohida varaq (`=IMPORTDATA(...)`), "Umumiy" — xulosa. Google taxminan soatda bir yangilaydi.
- **Bot**: holat, jadval havolasi, profilni ulash, kanal qo'shish, kanal kartasi (holat: yozish kerak / kelishildi …), kalit so'zlar.

### Tahlillar

- **📈 Raqib kanallar** (menyuda; har dushanba 10:00 da avtomatik): har viloyatda bizning o'rnimiz va oldingi kanal bilan farq, 7 kunda eng tez o'sganlar, g'ayritabiiy tez o'sganlar (haftasiga 20%+ yoki bir kunda 10%+ — odam qo'shish xizmatidan foydalangan bo'lishi mumkin), eng katta raqiblar. Viloyatlar bizdaishdan keladi.
- **🏆 Narx reytingi:** 1000 ta jonli obunachi narxi va ishonch balli (0–100). Ball quyidagilardan chiqadi: holat, sinov buyurtma natijasi, narx qancha vaqtdan beri turgani, kanal kattaligi, ogohlantirishlar, «firibgar» xizmat bilan bir xil admin, bozordan 60%+ arzonlik. Avval ishonchlilar chiqadi, ular ichida narx × ishonch bo'yicha. Xizmatlar jadvalida «Ishonch» va «Nega» ustunlari bor.

### Baza (D1) limiti

Bot o'z o'qishlarini sanaydi (`usage` jadvali). Kunlik ulushi 1 mln (`db_budget`).

- 60% da adminga ogohlantirish yuboriladi.
- 80% da tejamkor rejim yoqiladi: Telegram qidiruvi va botlar tekshiruvi to'xtaydi, o'lchash
  sekinlashadi, jadvallar 10 daqiqada bir yangilanadi.
- Limit tugasa, adminga bazasiz xabar boradi va bot 00:00 UTC (05:00 Toshkent) gacha kutadi.
- `/api/usage` bizdaishning ertalabki hisobotiga kechagi o'qishlar sonini beradi.

## Tuzilishi

| Fayl | Vazifasi |
|---|---|
| `src/index.js` | webhook (`/tg`), CSV (`/csv/<varaq>?k=<kalit>`), boshqaruv navbati |
| `src/scheduler.js` | har 30 soniyada uyg'onadigan taymer (Durable Object) |
| `src/measure.js`, `src/tme.js`, `src/classify.js`, `src/regions.js` | o'lchash va aniqlash |
| `src/mt.js`, `src/discover.js`, `src/keywords.js` | Telegram profil orqali qidiruv (GramJS, WebSocket) |
| `src/bot.js` | boshqaruv boti |
| `src/export.js` | jadval uchun CSV |

## Joylash

```
npm install
npm test
CF_ACCOUNT_ID=... CF_API_TOKEN=... D1_ID=... PUBLIC_URL=https://kanalqidiruv.<subdomain>.workers.dev ./deploy.sh
```
`BOT_TOKEN` Cloudflare'da Secret sifatida saqlanadi. Profil sessiyasi, api id/hash D1 bazada saqlanadi va repozitoriyga tushmaydi.
