import { describe, expect, it } from "vitest";

import {
  applyRule,
  categorySlugCandidates,
  isCardPayment,
  ilikeToRegExp,
  parseAmountAuto,
  parseAmountUS,
  parseTurkishAmount,
  occurrenceKey,
  parseInstallment,
  parseTurkishDate,
  upfrontInstallment,
  type ClassificationRule,
} from "./ekstre-parse";

describe("parseInstallment", () => {
  it("ekstredeki taksit ekini okur (boşluklu ya da bitişik)", () => {
    expect(parseInstallment("COLUMBIA(2/6) İSTANBUL")).toEqual({ seq: 2, total: 6 });
    expect(parseInstallment("DİGİTURK-212 473 73 73 (4/12) İSTANBUL")).toEqual({ seq: 4, total: 12 });
    expect(parseInstallment("PUSULADENT ( 1 / 3 ) KOCAELI")).toEqual({ seq: 1, total: 3 });
  });

  it("taksit eki yoksa ya da anlamsızsa null döner", () => {
    expect(parseInstallment("MİGROS ALYANS MUTLUKENT KOCAELİ")).toBeNull();
    expect(parseInstallment("X(1/1)")).toBeNull();
    expect(parseInstallment("X(7/6)")).toBeNull();
    expect(parseInstallment("X(0/6)")).toBeNull();
  });
});

describe("upfrontInstallment", () => {
  it("ilk taksiti toplam tutara çevirir", () => {
    expect(upfrontInstallment(8333.33, { seq: 1, total: 6 })).toEqual({ amount: 49999.98, skip: false });
    expect(upfrontInstallment(749, { seq: 1, total: 12 })).toEqual({ amount: 8988, skip: false });
  });

  it("sonraki taksitleri atlar, tutarı değiştirmez", () => {
    expect(upfrontInstallment(8333.33, { seq: 3, total: 6 })).toEqual({ amount: 8333.33, skip: true });
  });

  it("taksitsiz satıra dokunmaz", () => {
    expect(upfrontInstallment(120.5, null)).toEqual({ amount: 120.5, skip: false });
  });
});

describe("parseTurkishDate", () => {
  it("DD/MM/YYYY → YYYY-MM-DD", () => {
    expect(parseTurkishDate("04/05/2026")).toBe("2026-05-04");
    expect(parseTurkishDate("31/12/2025")).toBe("2025-12-31");
  });

  it("tek haneli gün/ay padding'liyor", () => {
    expect(parseTurkishDate("1/2/2026")).toBe("2026-02-01");
  });

  it("boşluk'lu trim'leniyor", () => {
    expect(parseTurkishDate("  15/06/2026  ")).toBe("2026-06-15");
  });

  it("noktalı ve tireli gün-ay-yıl da kabul edilir (eskiden atlanıyordu)", () => {
    expect(parseTurkishDate("15.01.2026")).toBe("2026-01-15");
    expect(parseTurkishDate("05-04-2026")).toBe("2026-04-05");
  });

  it("geçersiz format → null", () => {
    expect(parseTurkishDate("2026-05-04")).toBeNull();
    expect(parseTurkishDate("abc")).toBeNull();
    expect(parseTurkishDate("")).toBeNull();
  });
});

describe("occurrenceKey (dosya içi tekrar)", () => {
  it("ilk geçiş anahtarı değişmez, tekrarlar sıra eki alır", () => {
    const counts = new Map<string, number>();
    const k = "card|1234|2026-01-15|-45.00|KAFE";
    expect(occurrenceKey(k, counts)).toBe(k); // eski içe aktarımlarla uyumlu
    expect(occurrenceKey(k, counts)).toBe(`${k}|#1`); // ikinci gerçek harcama
    expect(occurrenceKey(k, counts)).toBe(`${k}|#2`);
    expect(occurrenceKey("başka", counts)).toBe("başka");
  });
});

describe("parseAmountAuto — kart hücresi sayısal gelirse", () => {
  it("'-626.5' (sheet_to_json sayısal biçim) −626,5 okunur, −6265 değil", () => {
    expect(parseAmountAuto("-626.5")).toBe(-626.5);
    expect(parseAmountAuto("45.00")).toBe(45);
  });
  it("TR biçimi bozulmaz", () => {
    expect(parseAmountAuto("-1.234,56")).toBe(-1234.56);
    expect(parseAmountAuto("626,50")).toBe(626.5);
    expect(parseAmountAuto("1.250")).toBe(1250);
  });
});

describe("parseTurkishAmount", () => {
  it("negatif tutar → negatif sayı", () => {
    expect(parseTurkishAmount("-626,50")).toBe(-626.5);
  });

  it("pozitif tutar virgül-ondalık", () => {
    expect(parseTurkishAmount("379,50")).toBe(379.5);
  });

  it("binlik ayraç (nokta) ondalık (virgül)", () => {
    expect(parseTurkishAmount("1.234,56")).toBe(1234.56);
    expect(parseTurkishAmount("12.345.678,99")).toBe(12345678.99);
  });

  it("number tip doğrudan döner", () => {
    expect(parseTurkishAmount(123.45)).toBe(123.45);
  });

  it("boş veya geçersiz → null", () => {
    expect(parseTurkishAmount("")).toBeNull();
    expect(parseTurkishAmount(null)).toBeNull();
    expect(parseTurkishAmount("abc")).toBeNull();
    expect(parseTurkishAmount(undefined)).toBeNull();
  });

  it("NaN değil sonsuz değil → null", () => {
    expect(parseTurkishAmount(Number.NaN)).toBeNull();
    expect(parseTurkishAmount(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("parseAmountUS", () => {
  it("1,234.56 → 1234.56", () => {
    expect(parseAmountUS("1,234.56")).toBe(1234.56);
  });
  it("-442.00 → -442", () => {
    expect(parseAmountUS("-442.00")).toBe(-442);
  });
  it("4,000.00 → 4000", () => {
    expect(parseAmountUS("4,000.00")).toBe(4000);
  });
  it("177,511.71 → 177511.71", () => {
    expect(parseAmountUS("177,511.71")).toBe(177511.71);
  });
});

describe("parseAmountAuto", () => {
  it("TR format'ı doğru parse eder", () => {
    expect(parseAmountAuto("1.234,56")).toBe(1234.56);
    expect(parseAmountAuto("-626,50")).toBe(-626.5);
  });
  it("US format'ı doğru parse eder", () => {
    expect(parseAmountAuto("1,234.56")).toBe(1234.56);
    expect(parseAmountAuto("-442.00")).toBe(-442);
    expect(parseAmountAuto("177,511.71")).toBe(177511.71);
  });
  it("tek ayraçlı ondalık (TR)", () => {
    expect(parseAmountAuto("626,50")).toBe(626.5);
  });
  it("tek ayraçlı ondalık (US)", () => {
    expect(parseAmountAuto("442.00")).toBe(442);
  });
  it("tek ayraçlı binlik (US)", () => {
    // 1,234 → 1234 (3 hane → binlik)
    expect(parseAmountAuto("1,234")).toBe(1234);
  });
  it("hiç ayraçsız tam sayı", () => {
    expect(parseAmountAuto("12345")).toBe(12345);
  });
});

describe("categorySlugCandidates", () => {
  it("Market etiketi → market slug'ları", () => {
    expect(categorySlugCandidates("Market")).toContain("market");
  });

  it("Yeme / İçme → yeme-icme + restoran adayları", () => {
    const cands = categorySlugCandidates("Yeme / İçme");
    expect(cands).toContain("yeme-icme");
    expect(cands).toContain("restoran");
  });

  it("Eğitim → egitim", () => {
    expect(categorySlugCandidates("Eğitim")).toContain("egitim");
  });

  it("Türkçe karakter normalize ediliyor (ş→s, ç→c, ı→i, ö→o, ü→u, ğ→g)", () => {
    expect(categorySlugCandidates("Kişisel Hizmet")).toContain("kisisel-hizmet");
    expect(categorySlugCandidates("Sağlık")).toContain("saglik");
  });

  it("bilinmeyen etiket → boş", () => {
    expect(categorySlugCandidates("Bilinmeyen Garip Şey")).toEqual([]);
    expect(categorySlugCandidates("")).toEqual([]);
  });

  it("Kurum Ödemesi → dijital-platform", () => {
    expect(categorySlugCandidates("Kurum Ödemesi")).toContain("dijital-platform");
  });
});

describe("ilikeToRegExp", () => {
  it("% wildcard → .*", () => {
    expect(ilikeToRegExp("%MIGROS%").test("MIGROS ALYANS KOCAELI")).toBe(true);
    expect(ilikeToRegExp("%MIGROS%").test("A101 GULBAHCE")).toBe(false);
  });

  it("_ wildcard → tek karakter", () => {
    expect(ilikeToRegExp("A_BC").test("AXBC")).toBe(true);
    expect(ilikeToRegExp("A_BC").test("AABCC")).toBe(false);
  });

  it("case-insensitive", () => {
    expect(ilikeToRegExp("%spotify%").test("SPOTIFY P41165")).toBe(true);
    expect(ilikeToRegExp("%SPOTIFY%").test("spotify")).toBe(true);
  });

  it("regex meta karakterler escape ediliyor", () => {
    expect(ilikeToRegExp("%A.B%").test("XA.BY")).toBe(true);
    expect(ilikeToRegExp("%A.B%").test("XAXBY")).toBe(false); // . literal
  });
});

describe("applyRule", () => {
  const mkRule = (
    overrides: Partial<ClassificationRule>,
  ): ClassificationRule => ({
    match_merchant_ilike: null,
    match_description_ilike: null,
    set_category_id: null,
    set_beneficiary_id: null,
    set_is_transfer: null,
    ...overrides,
  });

  it("ilk eşleşen kural geri döner (priority sırasında)", () => {
    const rules = [
      mkRule({ match_merchant_ilike: "%MIGROS%", set_category_id: "cat-market" }),
      mkRule({ match_merchant_ilike: "%A101%", set_category_id: "cat-other" }),
    ];
    const r = applyRule(rules, "MIGROS ALYANS", "Market");
    expect(r.category_id).toBe("cat-market");
  });

  it("hiçbir kural eşleşmezse tüm alanlar null", () => {
    const rules = [mkRule({ match_merchant_ilike: "%MIGROS%", set_category_id: "x" })];
    const r = applyRule(rules, "BIM MARKET", "Market");
    expect(r).toEqual({ category_id: null, beneficiary_id: null, is_transfer: null, rule_ids: [] });
  });

  it("description ilike eşleşmesi", () => {
    const rules = [
      mkRule({
        match_description_ilike: "%Cep Şube%",
        set_is_transfer: true,
      }),
    ];
    const r = applyRule(rules, "ANY MERCHANT", "Cep Şube Ödeme");
    expect(r.is_transfer).toBe(true);
  });

  it("merchant + description birlikte AND'leniyor", () => {
    const rules = [
      mkRule({
        match_merchant_ilike: "%IYZICO%",
        match_description_ilike: "%ERIKLI%",
        set_category_id: "cat-su",
      }),
    ];
    expect(
      applyRule(rules, "IYZICO/ERIKLI.COM.TR", "ERIKLI Su").category_id,
    ).toBe("cat-su");
    // Sadece merchant eşleşip description eşleşmezse → null
    expect(applyRule(rules, "IYZICO/AMAZON", "Giyim").category_id).toBeNull();
  });

  it("set_beneficiary_id propagate edilir", () => {
    const rules = [
      mkRule({ match_merchant_ilike: "%MIGROS%", set_beneficiary_id: "ben-ev" }),
    ];
    expect(applyRule(rules, "MIGROS", "Market").beneficiary_id).toBe("ben-ev");
  });
});

describe("applyRule — Türkçe ve alan alan çözüm", () => {
  const mk = (o: Partial<ClassificationRule>): ClassificationRule => ({
    match_merchant_ilike: null,
    match_description_ilike: null,
    set_category_id: null,
    set_beneficiary_id: null,
    set_is_transfer: null,
    ...o,
  });
  it("Türkçe harfli kural ASCII ekstre satırını yakalar", () => {
    const rules = [mk({ match_merchant_ilike: "%ÖZLEM KURT%", set_beneficiary_id: "ben-ahmet" })];
    expect(applyRule(rules, "OZLEM KURT IZMIR", "Yeme İçme").beneficiary_id).toBe("ben-ahmet");
  });
  it("ilk kuralda kişi yoksa sonraki eşleşen kuralın kişisi kullanılır", () => {
    const rules = [
      mk({ match_merchant_ilike: "%A101%", set_category_id: "cat-market" }),
      mk({ match_merchant_ilike: "%A101%IZMIR%", set_beneficiary_id: "ben-ahmet" }),
    ];
    expect(applyRule(rules, "A101 6227 IYTE GULBAHCE IZMIR", "Market")).toEqual({
      category_id: "cat-market",
      beneficiary_id: "ben-ahmet",
      is_transfer: null,
      rule_ids: [],
    });
  });
  it("transfer bilgisi ilk eşleşen kuraldan gelir", () => {
    const rules = [
      mk({ match_merchant_ilike: "%ENGİN ELÇİ%", set_is_transfer: false, set_beneficiary_id: "ben-ev" }),
      mk({ match_description_ilike: "%Para Transferi%", set_is_transfer: true }),
    ];
    expect(applyRule(rules, "Engin Elçi-PAZAR -FAST-CEP ŞUBE-1", "Para Transferi")).toEqual({
      category_id: null,
      beneficiary_id: "ben-ev",
      is_transfer: false,
      rule_ids: [],
    });
  });

  it("tutar koşulu: Digiturk'ün pahalı aboneliği Çayırova, ucuzu Dilovası", () => {
    const rules = [
      mk({ id: "pahali", match_merchant_ilike: "%DIGITURK%", match_min_amount: 600, set_category_id: "cat-dijital", set_beneficiary_id: "ben-cayirova" }),
      mk({ id: "ucuz", match_merchant_ilike: "%DIGITURK%", set_category_id: "cat-dijital", set_beneficiary_id: "ben-dilovasi" }),
    ];
    const m = "DİGİTURK-212 473 73 73(5/12) İSTANBUL";
    expect(applyRule(rules, m, "", { amount: 749, direction: "outflow" }).beneficiary_id).toBe("ben-cayirova");
    expect(applyRule(rules, m, "", { amount: 409.51, direction: "outflow" }).beneficiary_id).toBe("ben-dilovasi");
    // Tutar bilinmiyorsa koşullu kural eşleşmez
    expect(applyRule(rules, m, "").beneficiary_id).toBe("ben-dilovasi");
  });

  it("yön ve kart koşulu", () => {
    const rules = [
      mk({ id: "iade", match_merchant_ilike: "%ÜCR%İPT%", match_direction: "inflow", set_category_id: "cat-iade" }),
      mk({ id: "ucret", match_merchant_ilike: "%YILLIK KART ÜCRETİ%", match_direction: "outflow", set_category_id: "cat-banka" }),
      mk({ id: "kart", match_merchant_ilike: "%KAFE%", match_card_last4: "1023", set_beneficiary_id: "ben-ahmet" }),
    ];
    expect(applyRule(rules, "YILLIK KART ÜCRETİ İPTALİ", "", { direction: "inflow", amount: 706 }).category_id).toBe("cat-iade");
    expect(applyRule(rules, "YILLIK KART ÜCRETİ", "", { direction: "outflow", amount: 1101 }).category_id).toBe("cat-banka");
    expect(applyRule(rules, "ATÖLYE KAFE İZMİR", "", { card_last4: "1023" }).beneficiary_id).toBe("ben-ahmet");
    expect(applyRule(rules, "ATÖLYE KAFE İZMİR", "", { card_last4: "9012" }).beneficiary_id).toBeNull();
  });

  it("karara katılan kuralların kimliklerini döner (kullanım sayacı)", () => {
    const rules = [
      mk({ id: "market", match_merchant_ilike: "%MIGROS%", set_category_id: "cat-market" }),
      mk({ id: "ev", match_merchant_ilike: "%MIGROS%", set_beneficiary_id: "ben-ev" }),
      mk({ id: "fazla", match_merchant_ilike: "%MIGROS%", set_category_id: "cat-x", set_beneficiary_id: "ben-x" }),
    ];
    expect(applyRule(rules, "MİGROS ONE İSTANBUL", "").rule_ids).toEqual(["market", "ev"]);
  });
});

describe("isCardPayment", () => {
  it("kart borcu ödemesini Garanti etiketinden tanır", () => {
    expect(isCardPayment("Cep Şube Ödeme", "Kart Ödemesi")).toBe(true);
    expect(isCardPayment("İnternet Ödeme", "Kart Ödemesi")).toBe(true);
  });
  it("işyeri iadesi ödeme değildir", () => {
    expect(isCardPayment("MİGROS ONE İSTANBUL", "Market")).toBe(false);
    expect(isCardPayment("YILLIK KART ÜCRETİ İPTALİ", "Diğer")).toBe(false);
    expect(isCardPayment("BAHÇEŞEHİR OKULLARI A.Ş. İSTANBUL", "Eğitim")).toBe(false);
  });
  it("etiket yoksa açıklamadaki 'ödeme' kelimesine bakar", () => {
    expect(isCardPayment("CEP SUBE ODEME", "")).toBe(true);
    expect(isCardPayment("MIGROS ONE", "")).toBe(false);
  });
});
