/**
 * Ekstre parser saf compute helper'ları.
 *
 * Bu dosya "use server" değildir — sync fonksiyonlar barındırır ve vitest
 * tarafından doğrudan test edilebilir. ekstre/actions.ts buradan import eder.
 */

import { foldTr } from "@/lib/fold-tr";
import {
  resolveRules,
  ruleConditionsMatch,
  ruleTextMatches,
  type MatchableRule,
  type RuleConditions,
  type RuleContext,
} from "@/lib/etl/rule-match";

export type ClassificationRule = MatchableRule & RuleConditions;

/** "15/01/2026", "15.01.2026" ve "15-01-2026" → "2026-01-15". Eskiden yalnız
 * "/" kabul ediliyordu; noktalı standart biçimdeki satırlar sessizce atlanıyordu. */
export function parseTurkishDate(s: string): string | null {
  const m = s.trim().match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (!m) return null;
  const [, d, mo, y] = m;
  return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

/**
 * Aynı dosyada aynı (kaynak, kart, tarih, tutar, işyeri) birden fazla kez
 * geçiyorsa her tekrar AYRI gerçek işlemdir (aynı kafede iki ayrı 45 TL).
 * Eskiden ikincisi tekrar sanılıp atlanıyordu. İlk geçişin anahtarı eskisiyle
 * aynı kalır (daha önce içe aktarılmış ekstreler yeniden aktarılınca yine
 * tekrar sayılır); sonrakilere dosya içi sıra eki eklenir.
 */
export function occurrenceKey(baseKey: string, counts: Map<string, number>): string {
  const n = counts.get(baseKey) ?? 0;
  counts.set(baseKey, n + 1);
  return n === 0 ? baseKey : `${baseKey}|#${n}`;
}

export interface InstallmentInfo {
  /** Kaçıncı taksit (1 = alışveriş ayı) */
  seq: number;
  /** Toplam taksit sayısı */
  total: number;
}

const INSTALLMENT_RE = /\(\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*\)/;

/** Kart ekstresindeki "COLUMBIA(2/6) İSTANBUL" gibi taksit ekini okur. */
export function parseInstallment(text: string): InstallmentInfo | null {
  const m = text.match(INSTALLMENT_RE);
  if (!m) return null;
  const seq = Number(m[1]);
  const total = Number(m[2]);
  if (!(total >= 2 && seq >= 1 && seq <= total)) return null;
  return { seq, total };
}

/**
 * Taksitli alışverişi peşin sayar: bedel karta hemen ödendiği için gider
 * alışveriş ayında tek kalem yazılır. İlk taksit toplam tutara (taksit ×
 * taksit sayısı) çevrilir, sonraki taksitler atlanır. Banka toplamı
 * vermediği için ilk taksiti farklı olan planlarda toplam birkaç kuruş
 * (bazen daha fazla) sapabilir; kayıttan düzeltilebilir.
 */
export function upfrontInstallment(
  amount: number,
  inst: InstallmentInfo | null,
): { amount: number; skip: boolean } {
  if (!inst) return { amount, skip: false };
  if (inst.seq > 1) return { amount, skip: true };
  return { amount: Math.round(amount * inst.total * 100) / 100, skip: false };
}

export function parseTurkishAmount(input: unknown): number | null {
  if (typeof input === "number") return Number.isFinite(input) ? input : null;
  const s = String(input ?? "").trim().replace(/\s/g, "");
  if (!s) return null;
  const norm = s.replace(/\./g, "").replace(",", ".");
  const n = Number(norm);
  return Number.isFinite(n) ? n : null;
}

/** US format: 1,234.56 — binlik virgül, ondalık nokta */
export function parseAmountUS(input: unknown): number | null {
  if (typeof input === "number") return Number.isFinite(input) ? input : null;
  const s = String(input ?? "").trim().replace(/\s/g, "");
  if (!s) return null;
  const norm = s.replace(/,/g, "");
  const n = Number(norm);
  return Number.isFinite(n) ? n : null;
}

/** Otomatik format tespiti: son virgül son noktadan sonraysa TR, yoksa US.
 *  Tek ayraç (sadece . veya sadece ,) varsa son karakteri ondalık varsay. */
export function parseAmountAuto(input: unknown): number | null {
  if (typeof input === "number") return Number.isFinite(input) ? input : null;
  const s = String(input ?? "").trim();
  if (!s) return null;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  // Hiç ayraç yok
  if (lastDot === -1 && lastComma === -1) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  // İkisi de var → son geleni ondalık say
  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) return parseTurkishAmount(input);
    return parseAmountUS(input);
  }
  // Sadece biri var: konuma bak. 3 hane'lik gruplar varsa muhtemelen binlik ayraç.
  // Basit kural: son ayraçtan sonra tam 2 (veya 1) hane varsa ondalık, 3 hane varsa binlik
  const sep = lastDot !== -1 ? "." : ",";
  const tail = s.length - 1 - (lastDot !== -1 ? lastDot : lastComma);
  if (tail === 2 || tail === 1) {
    // ondalık
    if (sep === ",") return parseTurkishAmount(input);
    return parseAmountUS(input);
  }
  // 3 hane → binlik ayraç, ondalık yok → tam sayı
  if (sep === ".") return parseTurkishAmount(input);
  return parseAmountUS(input);
}

export function categorySlugCandidates(etiket: string): string[] {
  const e = etiket
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/ş/g, "s")
    .replace(/ç/g, "c")
    .replace(/ö/g, "o")
    .replace(/ü/g, "u")
    .replace(/ğ/g, "g");
  if (e.includes("market")) return ["market", "alisveris", "gida"];
  if (e.includes("yeme") || e.includes("icme") || e.includes("restoran"))
    return ["yeme-icme", "yiyecek-icecek", "restoran", "yemek", "yeme"];
  if (e.includes("ev") || e.includes("dekor"))
    return ["ev-dekorasyon", "ev", "dekorasyon", "mobilya"];
  if (e.includes("egitim") || e.includes("okul")) return ["egitim", "okul"];
  if (e.includes("kisisel") || e.includes("hizmet"))
    return ["kisisel-hizmet", "kisisel-bakim", "kisisel", "berber", "kuafor"];
  if (e.includes("eglence") || e.includes("hobi"))
    return ["eglence-hobi", "eglence", "hobi"];
  if (e.includes("saglik")) return ["saglik", "eczane"];
  if (e.includes("ulasim") || e.includes("benzin") || e.includes("akaryakit"))
    return ["ulasim", "akaryakit", "yakit", "ulaşim"];
  if (e.includes("giyim")) return ["giyim", "moda"];
  if (e.includes("teknoloji") || e.includes("elektronik"))
    return ["teknoloji", "elektronik"];
  if (e.includes("kurum") || e.includes("abonelik"))
    return ["dijital-platform", "abonelik"];
  if (e.includes("vergi")) return ["vergi"];
  return [];
}

export { ilikeToRegExp } from "@/lib/etl/rule-match";

/**
 * Kuralları öncelik sırasında uygula. Kategori ve kişi ayrı ayrı çözülür
 * (bkz. lib/etl/rule-match.ts); transfer bilgisi ilk eşleşen kuraldan gelir.
 * Türkçe harf farkı yok sayılır: "%MİGROS%" = "MIGROS".
 *
 * `ctx` verilirse kuralın yön, tutar ve kart koşulları da aranır (örn.
 * "Digiturk 600 TL ve üzeri → Çayırova Ev", "Astra 2.000 TL ve üzeri → yurt").
 */
export function applyRule(
  rules: ClassificationRule[],
  merchant: string,
  description: string,
  ctx: RuleContext = {},
): {
  category_id: string | null;
  beneficiary_id: string | null;
  is_transfer: boolean | null;
  rule_ids: string[];
} {
  const r = resolveRules(
    rules,
    (rule) => ruleTextMatches(rule, merchant, description) && ruleConditionsMatch(rule, ctx),
  );
  return {
    category_id: r.category_id,
    beneficiary_id: r.beneficiary_id,
    is_transfer: r.first?.set_is_transfer ?? null,
    rule_ids: r.rule_ids,
  };
}

/**
 * Kart ekstresindeki artı tutarlı satır kart borcu ödemesi mi? Garanti bu
 * satırları "Kart Ödemesi" etiketiyle verir ("Cep Şube Ödeme", "İnternet
 * Ödeme"). Diğer artı tutarlar işyerinin karta geri yatırdığı paradır:
 * Migros'un eksik ürün / gramaj iadesi, kart ücreti iadesi, Bonus kampanyası.
 * Eskiden hepsi ödeme sayılıp transfer işaretleniyor, iadeler kayboluyordu.
 */
export function isCardPayment(merchant: string, etiket: string): boolean {
  if (etiket) return foldTr(etiket) === foldTr("Kart Ödemesi");
  return foldTr(merchant).includes("odeme");
}
