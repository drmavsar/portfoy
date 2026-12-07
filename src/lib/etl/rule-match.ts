/**
 * Sınıflandırma kurallarının eşleştirmesi — ekstre yükleme (ekstre/actions.ts)
 * ve CSV içe aktarma (classifier.ts) aynı kuralları aynı biçimde uygular.
 *
 * - Desen SQL ILIKE'tır: % = herhangi bir dizi, _ = tek karakter. Birden fazla
 *   % olabilir ("%TRENDYOL%YEMEK%").
 * - Türkçe harf ve büyük/küçük farkı yok sayılır: "%MİGROS%" kuralı "MIGROS"
 *   satırını, "%ÖZLEM KURT%" kuralı "OZLEM KURT" satırını yakalar.
 * - Alanlar ayrı ayrı çözülür: kategori, kategori koyan ilk eşleşen kuraldan;
 *   kişi, kişi koyan ilk eşleşen kuraldan gelir. Böylece "MIGROS ALYANS →
 *   Çayırova Ev" gibi yalnız kişi koyan özel bir kural, genel "MIGROS → Market"
 *   kuralının kategorisini bozmaz.
 */
import { foldTr } from "@/lib/fold-tr";

/** SQL ILIKE deseni → RegExp (Türkçe katlanmış metinle karşılaştırılır). */
export function ilikeToRegExp(pattern: string): RegExp {
  const escaped = foldTr(pattern).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = escaped.replace(/%/g, ".*").replace(/_/g, ".");
  return new RegExp("^" + re + "$", "is");
}

export function ilikeMatches(pattern: string, text: string): boolean {
  return ilikeToRegExp(pattern).test(foldTr(text));
}

export interface MatchableRule {
  /** Kullanım sayacı için; testlerde ve eski çağrılarda boş olabilir. */
  id?: string;
  match_merchant_ilike: string | null;
  match_description_ilike: string | null;
  set_category_id: string | null;
  set_beneficiary_id: string | null;
  set_is_transfer: boolean | null;
}

/** Kuralın metin koşulları (işyeri ve açıklama, ikisi de verilmişse VE). */
export function ruleTextMatches(rule: MatchableRule, merchant: string, description: string): boolean {
  if (!rule.match_merchant_ilike && !rule.match_description_ilike) return false;
  if (rule.match_merchant_ilike && !ilikeMatches(rule.match_merchant_ilike, merchant)) return false;
  if (rule.match_description_ilike && !ilikeMatches(rule.match_description_ilike, description)) return false;
  return true;
}

/** Metin dışındaki koşullar: yön, tutar aralığı ve kart / hesap son 4 hanesi. */
export interface RuleConditions {
  match_direction?: "inflow" | "outflow" | null;
  match_min_amount?: number | string | null;
  match_max_amount?: number | string | null;
  match_card_last4?: string | null;
}

export interface RuleContext {
  amount?: number;
  direction?: "inflow" | "outflow";
  card_last4?: string | null;
}

/**
 * Koşul verilmemişse geçer; verilmişse satırın bilgisiyle tutmalı. Örn.
 * "Digiturk, 600 TL ve üzeri → Çayırova Ev" ya da "yalnız gelen para".
 * Satırda bilgi yoksa (tutar bilinmiyor gibi) koşullu kural eşleşmez.
 */
export function ruleConditionsMatch(rule: RuleConditions, ctx: RuleContext): boolean {
  if (rule.match_direction && rule.match_direction !== ctx.direction) return false;
  if (rule.match_card_last4 && rule.match_card_last4 !== ctx.card_last4) return false;
  const min = rule.match_min_amount == null ? null : Number(rule.match_min_amount);
  const max = rule.match_max_amount == null ? null : Number(rule.match_max_amount);
  if (min !== null && !(ctx.amount !== undefined && ctx.amount >= min)) return false;
  if (max !== null && !(ctx.amount !== undefined && ctx.amount <= max)) return false;
  return true;
}

export interface ResolvedRule<R> {
  /** İlk eşleşen kural (transfer / yok say / taksit gibi alanlar bundan) */
  first: R | null;
  category_id: string | null;
  beneficiary_id: string | null;
  /** Karara katılan kuralların kimlikleri (ilk, kategori ve kişi kaynağı) — kullanım sayacı için */
  rule_ids: string[];
}

/**
 * `rules` öncelik sırasında olmalı. `matches` ek koşulları (hesap, yön, tutar)
 * da kontrol edebilir; varsayılan yalnız metin koşulları.
 */
export function resolveRules<R extends MatchableRule>(
  rules: R[],
  matches: (rule: R) => boolean,
): ResolvedRule<R> {
  let first: R | null = null;
  let category_id: string | null = null;
  let beneficiary_id: string | null = null;
  const used = new Set<string>();
  for (const r of rules) {
    if (!matches(r)) continue;
    let contributed = false;
    if (!first) {
      first = r;
      contributed = true;
    }
    if (!category_id && r.set_category_id) {
      category_id = r.set_category_id;
      contributed = true;
    }
    if (!beneficiary_id && r.set_beneficiary_id) {
      beneficiary_id = r.set_beneficiary_id;
      contributed = true;
    }
    if (contributed && r.id) used.add(r.id);
    if (category_id && beneficiary_id) break;
  }
  return { first, category_id, beneficiary_id, rule_ids: [...used] };
}

/** Satır başına karar veren kural kimliklerini toplar: id → kaç satırda kullanıldı. */
export function countRuleHits(ruleIdLists: Iterable<readonly string[] | null | undefined>): Map<string, number> {
  const hits = new Map<string, number>();
  for (const ids of ruleIdLists) {
    for (const id of ids ?? []) hits.set(id, (hits.get(id) ?? 0) + 1);
  }
  return hits;
}
