// 14 ta hudud: nomlar, kalit so'zlar (viloyatni aniqlash) va qidiruv uchun joy nomlari.
import { norm, reEsc, W } from "./util.js";

export const REGIONS = [
  { slug: "toshkent_sh", name: "Toshkent shahri", hashtag: "Toshkent", keywords: ["toshkent shahri", "toshkent sh", "chilonzor", "yunusobod", "mirzo ulug'bek", "mirzo ulugbek", "yakkasaroy", "shayxontohur", "olmazor", "uchtepa", "sergeli", "yashnobod", "mirobod", "bektemir", "yangihayot", "чиланзар", "юнусабад", "мирзо улугбек", "яккасарай", "шайхантахур", "алмазар", "учтепа", "сергели", "яшнабад", "мирабад", "бектемир", "ташкент", "тошкент"] },
  { slug: "toshkent_v", name: "Toshkent viloyati", hashtag: "Toshkent_viloyati", keywords: ["toshkent viloyati", "chirchiq", "olmaliq", "angren", "bekobod", "nurafshon", "yangiyo'l", "yangiyul", "zangiota", "qibray", "parkent", "bo'stonliq", "bostonliq", "g'azalkent", "ohangaron", "piskent", "chinoz", "ташкентская область", "чирчик", "алмалык", "ангрен", "бекабад", "нурафшан", "янгиюль", "зангиата", "кибрай", "паркент", "бостанлык", "газалкент", "ахангаран", "пскент", "чиназ"] },
  { slug: "andijon", name: "Andijon", hashtag: "Andijon", keywords: ["andijon", "asaka", "xonobod", "shahrixon", "qo'rg'ontepa", "андижан", "андижон", "асака", "ханабад", "шахрихан", "кургантепа"] },
  { slug: "buxoro", name: "Buxoro", hashtag: "Buxoro", keywords: ["buxoro", "kogon", "g'ijduvon", "gijduvon", "qorako'l", "vobkent", "бухара", "бухоро", "каган", "гиждуван", "каракуль", "вабкент"] },
  { slug: "fargona", name: "Farg'ona", hashtag: "Fargona", keywords: ["farg'ona", "fargona", "farg‘ona", "qo'qon", "qoqon", "marg'ilon", "margilon", "quvasoy", "rishton", "oltiariq", "beshariq", "фергана", "фаргона", "коканд", "маргилан", "кувасай", "риштан"] },
  { slug: "jizzax", name: "Jizzax", hashtag: "Jizzax", keywords: ["jizzax", "zomin", "g'allaorol", "gallaorol", "джизак", "жиззах", "зомин", "галляарал"] },
  { slug: "xorazm", name: "Xorazm", hashtag: "Xorazm", keywords: ["xorazm", "urganch", "xiva", "xonqa", "hazorasp", "shovot", "хорезм", "хоразм", "ургенч", "урганч", "хива", "ханка", "хазарасп"] },
  { slug: "namangan", name: "Namangan", hashtag: "Namangan", keywords: ["namangan", "chust", "kosonsoy", "to'raqo'rg'on", "uchqo'rg'on", "chortoq", "наманган", "чуст", "касансай", "туракурган", "учкурган", "чартак"] },
  { slug: "navoiy", name: "Navoiy", hashtag: "Navoiy", keywords: ["navoiy", "zarafshon", "uchquduq", "karmana", "nurota", "навои", "навоий", "зарафшан", "учкудук", "кармана", "нурата"] },
  { slug: "qashqadaryo", name: "Qashqadaryo", hashtag: "Qashqadaryo", keywords: ["qashqadaryo", "qarshi", "shahrisabz", "g'uzor", "koson", "кашкадарья", "қашқадарё", "карши", "шахрисабз", "китаб", "гузар", "касан", "мубарек"] },
  { slug: "qoraqalpogiston", name: "Qoraqalpog'iston", hashtag: "Qoraqalpogiston", keywords: ["qoraqalpog'iston", "qoraqalpogiston", "nukus", "xo'jayli", "beruniy", "to'rtko'l", "chimboy", "mo'ynoq", "каракалпак", "нукус", "ходжейли", "беруни", "турткуль", "чимбай", "муйнак"] },
  { slug: "samarqand", name: "Samarqand", hashtag: "Samarqand", keywords: ["samarqand", "kattaqo'rg'on", "kattaqorgon", "urgut", "bulung'ur", "jomboy", "pastdarg'om", "самарканд", "самарқанд", "каттакурган", "ургут", "булунгур", "джамбай"] },
  { slug: "sirdaryo", name: "Sirdaryo", hashtag: "Sirdaryo", keywords: ["sirdaryo", "guliston", "yangiyer", "boyovut", "сырдарья", "сирдарё", "гулистан", "янгиер", "баяут"] },
  { slug: "surxondaryo", name: "Surxondaryo", hashtag: "Surxondaryo", keywords: ["surxondaryo", "termiz", "denov", "sherobod", "boysun", "jarqo'rg'on", "сурхандарья", "сурхондарё", "термез", "денау", "шерабад", "байсун", "джаркурган"] },
];


// Telegram qidiruvi uchun joy nomlari: lotin (o'zbekcha so'rovlar) va kirill (ruscha so'rovlar).
export const PLACES = {
  toshkent_sh: { lat: ["Toshkent", "Tashkent", "Chilonzor", "Yunusobod", "Sergeli", "Yakkasaroy", "Olmazor", "Mirobod", "Yashnobod", "Uchtepa", "Shayxontohur", "Bektemir", "Mirzo Ulug'bek"], cyr: ["Ташкент", "Тошкент", "Чиланзар", "Юнусабад", "Сергели"] },
  toshkent_v: { lat: ["Toshkent viloyati", "Chirchiq", "Olmaliq", "Angren", "Bekobod", "Nurafshon", "Yangiyo'l", "Zangiota", "Qibray", "Parkent", "Ohangaron", "Piskent", "Chinoz", "G'azalkent", "Bo'stonliq"], cyr: ["Чирчик", "Алмалык", "Ангрен", "Бекабад", "Янгиюль", "Нурафшан"] },
  andijon: { lat: ["Andijon", "Asaka", "Xonobod", "Shahrixon", "Qo'rg'ontepa", "Baliqchi", "Paxtaobod", "Izboskan", "Jalaquduq", "Marhamat", "Bo'ston", "Oltinko'l"], cyr: ["Андижан", "Андижон", "Асака", "Шахрихан"] },
  buxoro: { lat: ["Buxoro", "Kogon", "G'ijduvon", "Qorako'l", "Vobkent", "Romitan", "Jondor", "Shofirkon", "Olot", "Peshku"], cyr: ["Бухара", "Бухоро", "Каган", "Гиждуван"] },
  fargona: { lat: ["Farg'ona", "Fargona", "Qo'qon", "Marg'ilon", "Quvasoy", "Rishton", "Oltiariq", "Beshariq", "Quva", "Bag'dod", "Uchko'prik", "Toshloq", "Yozyovon", "Furqat"], cyr: ["Фергана", "Фаргона", "Коканд", "Маргилан", "Кувасай"] },
  jizzax: { lat: ["Jizzax", "Zomin", "G'allaorol", "Do'stlik", "Paxtakor", "Forish", "Baxmal", "Zarbdor"], cyr: ["Джизак", "Жиззах", "Зомин"] },
  xorazm: { lat: ["Xorazm", "Urganch", "Xiva", "Xonqa", "Hazorasp", "Shovot", "Gurlan", "Bog'ot", "Yangiariq", "Qo'shko'pir"], cyr: ["Хорезм", "Хоразм", "Ургенч", "Хива"] },
  namangan: { lat: ["Namangan", "Chust", "Kosonsoy", "To'raqo'rg'on", "Uchqo'rg'on", "Chortoq", "Pop", "Yangiqo'rg'on", "Mingbuloq", "Norin", "Uychi"], cyr: ["Наманган", "Чуст", "Касансай", "Чартак"] },
  navoiy: { lat: ["Navoiy", "Zarafshon", "Uchquduq", "Karmana", "Nurota", "Qiziltepa", "Xatirchi", "Konimex"], cyr: ["Навои", "Навоий", "Зарафшан", "Учкудук"] },
  qashqadaryo: { lat: ["Qashqadaryo", "Qarshi", "Shahrisabz", "G'uzor", "Koson", "Kitob", "Muborak", "Yakkabog'", "Kasbi", "Chiroqchi", "Dehqonobod", "Qamashi"], cyr: ["Кашкадарья", "Карши", "Шахрисабз", "Китаб"] },
  qoraqalpogiston: { lat: ["Qoraqalpog'iston", "Nukus", "Xo'jayli", "Beruniy", "To'rtko'l", "Chimboy", "Mo'ynoq", "Qo'ng'irot", "Ellikqal'a", "Taxiatosh"], cyr: ["Каракалпакстан", "Нукус", "Ходжейли", "Беруни", "Турткуль"] },
  samarqand: { lat: ["Samarqand", "Samarkand", "Kattaqo'rg'on", "Urgut", "Bulung'ur", "Jomboy", "Pastdarg'om", "Ishtixon", "Payariq", "Oqdaryo", "Narpay", "Toyloq"], cyr: ["Самарканд", "Самарқанд", "Каттакурган", "Ургут"] },
  sirdaryo: { lat: ["Sirdaryo", "Guliston", "Yangiyer", "Boyovut", "Shirin", "Sardoba", "Xovos"], cyr: ["Сырдарья", "Гулистан", "Янгиер"] },
  surxondaryo: { lat: ["Surxondaryo", "Termiz", "Denov", "Sherobod", "Boysun", "Jarqo'rg'on", "Sho'rchi", "Qumqo'rg'on", "Angor", "Sariosiyo"], cyr: ["Сурхандарья", "Термез", "Денау", "Шерабад"] },
};

export const BUTUN = { slug: "butun", name: "Butun O'zbekiston" };
export const NOMA = { slug: "noma", name: "Aniqlanmagan" };
export const TABS = [...REGIONS, BUTUN, NOMA];
export const TAB_BY_SLUG = Object.fromEntries(TABS.map((r) => [r.slug, r]));
export const rname = (slug) => TAB_BY_SLUG[slug]?.name || slug || "—";

const REGION_RES = REGIONS.map((r) => {
  const words = [...new Set([...r.keywords, ...PLACES[r.slug].lat, ...PLACES[r.slug].cyr].map((w) => norm(w)))];
  return [r.slug, words.map((w) => new RegExp(`(?<!${W})${reEsc(w)}`, "u"))];
});
/** Username uchun: "namangan_ish", "samishbor" kabi qo'shib yozilgan nomlar. */
const USER_HINTS = {
  toshkent_sh: ["toshkent", "tashkent", "tash", "tosh"], toshkent_v: ["chirchiq", "olmaliq", "angren", "bekobod", "nurafshon", "yangiyul"],
  andijon: ["andijon", "andijan", "andi"], buxoro: ["buxoro", "bukhara", "buxara"], fargona: ["fargona", "fergana", "farg", "qoqon", "kokand", "margilon"],
  jizzax: ["jizzax", "jizzakh", "jizax", "djizak"], xorazm: ["xorazm", "khorezm", "urganch", "urgench", "xiva", "khiva"],
  namangan: ["namangan", "nam_", "chust"], navoiy: ["navoiy", "navoi", "zarafshon"], qashqadaryo: ["qashqadaryo", "qarshi", "karshi", "shahrisabz"],
  qoraqalpogiston: ["nukus", "qoraqalpoq", "karakalpak"], samarqand: ["samarqand", "samarkand", "sam_", "samar"],
  sirdaryo: ["sirdaryo", "guliston", "gulistan", "yangiyer"], surxondaryo: ["surxon", "termiz", "termez", "denov"],
};

/** Matndagi viloyatlar (har biri bir marta). */
export function regionsIn(text) {
  const t = norm(text);
  let out = REGION_RES.filter(([, res]) => res.some((re) => re.test(t))).map(([slug]) => slug);
  // "Toshkent viloyati" ikkala Toshkentga ham mos keladi — viloyat so'zi bo'lsa shaharni olib tashlaymiz
  if (out.includes("toshkent_sh") && out.includes("toshkent_v") && /viloyat|вилоят|област/.test(t)) out = out.filter((s) => s !== "toshkent_sh");
  return out;
}

/**
 * Kanal viloyati: nom va username (og'irligi 5), tavsif (3), postlar (har biri 1).
 * Bitta viloyat ustun bo'lsa — o'sha; bir nechta teng bo'lsa — "butun"; topilmasa — "noma".
 */
export function regionOf({ title = "", about = "", username = "", posts = [] }) {
  const score = {};
  const add = (slugs, w) => { for (const s of slugs) score[s] = (score[s] || 0) + w; };
  add(regionsIn(title), 5);
  const u = (username || "").toLowerCase();
  add(Object.entries(USER_HINTS).filter(([, hs]) => hs.some((h) => u.includes(h))).map(([s]) => s), 5);
  add(regionsIn(about), 3);
  for (const p of posts) add(regionsIn(p), 1);
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return { region: "noma", confidence: 0 };
  const total = ranked.reduce((s, [, v]) => s + v, 0);
  const [top, val] = ranked[0];
  const share = val / total;
  // nomida viloyat bo'lsa yoki postlarning aksariyati bitta viloyat haqida bo'lsa
  if (val >= 5 && share >= 0.5) return { region: top, confidence: share };
  if (val >= 3 && share >= 0.6) return { region: top, confidence: share };
  if (ranked.length >= 4 || (ranked.length >= 2 && share < 0.5)) return { region: "butun", confidence: 1 - share };
  return { region: top, confidence: share };
}
