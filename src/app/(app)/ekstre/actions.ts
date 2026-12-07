"use server";

import crypto from "node:crypto";

import { revalidatePath } from "next/cache";
import * as XLSX from "xlsx";

import { isSupabaseConfigured } from "@/app/(app)/ayarlar/actions";
import {
  applyRule,
  categorySlugCandidates,
  isCardPayment,
  occurrenceKey,
  parseAmountAuto,
  parseInstallment,
  parseTurkishDate,
  type ClassificationRule,
  type InstallmentInfo,
} from "@/app/(app)/_lib/ekstre-parse";
import { bumpRuleHits } from "@/lib/etl/rule-hits";
import { countRuleHits } from "@/lib/etl/rule-match";
import { createClient } from "@/lib/supabase/server";

export interface StatementPreviewRow {
  occurred_on: string; // YYYY-MM-DD
  merchant_raw: string;
  etiket: string;
  amount: number; // pozitif değer (TL)
  direction: "outflow" | "inflow";
  is_transfer: boolean; // pozitif tutar (kart ödemesi vb.) → true
  suggested_category_id: string | null;
  suggested_beneficiary_id: string | null; // kural eşleşirse rule'dan gelir
  hash_dedupe: string;
  raw_amount_str: string;
  /** Kart ekstresinde "(2/6)" gibi taksit eki varsa; tutar bu satırdaki taksittir. */
  installment: InstallmentInfo | null;
  /** Satıra karar veren kurallar; kaydedilince kullanım sayaçları artar. */
  rule_ids: string[];
}

export type StatementSource = "garanti_card" | "garanti_account";

export interface StatementParseResult {
  ok: boolean;
  error?: string;
  source?: StatementSource;
  card_last4?: string;
  /** Bu kartın (son 4 hane) kayıtlı sahibi; varsa tüm giderler ona yazılır. */
  card_owner_id?: string | null;
  account_label?: string; // hesap ekstresi için "1202 - 6676930 TL"
  period_start?: string;
  period_end?: string;
  rows?: StatementPreviewRow[];
  skipped_count?: number;
}

// Hesap ekstresinde transfer/cash-flow rolündeki etiketler — default seçili
// gelmezler (gider/gelir değil).
const BANK_TRANSFER_ETIKETS = new Set([
  "Kart Ödemesi",
  "Para Transferi",
  "Para Çekme",
  "Döviz Al / Sat",
  "Vadeli Hesaba Transfer",
  "Vadeli Hesaptan Transfer",
  // Yatırım hesabındaki hisse / fon alım-satımı, halka arz blokajı ve iadesi
  // para yeri değiştirir, gelir ya da gider değildir. Temettü ve emir iptal
  // ücreti gibi istisnalar kuralla (transfer değil) işaretlenir.
  "Yatırım",
]);

// Hesap ekstresinde inflow (gelir) rolünde — pozitif tutar gelir kabul edilir
const BANK_INFLOW_ETIKETS = new Set([
  "Maaş",
  "Emekli Maaşı",
  "İkramiye",
]);

function sha256(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

export async function parseStatementXls(
  formData: FormData,
): Promise<StatementParseResult> {
  const file = formData.get("file") as File | null;
  if (!file) return { ok: false, error: "Dosya seçilmedi." };
  if (file.size === 0) return { ok: false, error: "Dosya boş." };
  if (file.size > 5 * 1024 * 1024)
    return { ok: false, error: "Dosya 5MB'tan büyük." };

  let userCategories: { id: string; slug: string }[] = [];
  let categoryKind = new Map<string, string>();
  let refundCategoryId: string | null = null;
  let rules: ClassificationRule[] = [];
  let cardRules: { match_card_last4: string; set_beneficiary_id: string }[] = [];
  if (await isSupabaseConfigured()) {
    try {
      const supabase = await createClient();
      const [catRes, ruleRes] = await Promise.all([
        supabase
          .from("categories")
          .select("id, slug, kind")
          .is("archived_at", null),
        supabase
          .from("classification_rules")
          .select(
            "id, match_merchant_ilike, match_description_ilike, match_card_last4, match_direction, match_min_amount, match_max_amount, set_category_id, set_beneficiary_id, set_is_transfer, priority, is_enabled",
          )
          .eq("is_enabled", true)
          .order("priority", { ascending: true }),
      ]);
      const cats = (catRes.data ?? []) as { id: string; slug: string; kind: string }[];
      userCategories = cats.filter((c) => c.kind === "expense");
      categoryKind = new Map(cats.map((c) => [c.id, c.kind]));
      refundCategoryId = cats.find((c) => c.slug === "iade-indirim")?.id ?? null;
      const all = (ruleRes.data ?? []) as ClassificationRule[];
      // Yalnız kart numarası olan kurallar (kartın sahibi) ayrı uygulanır:
      // başkasının kartında her şeyi o kişiye yazar, senin kartında yalnız
      // yer kuralı kişi bulamazsa devreye girer (bkz. ekstre-client).
      rules = all.filter((r) => r.match_merchant_ilike || r.match_description_ilike);
      cardRules = all.filter(
        (r): r is typeof r & { match_card_last4: string; set_beneficiary_id: string } =>
          !!r.match_card_last4 && !!r.set_beneficiary_id && !r.match_merchant_ilike && !r.match_description_ilike,
      );
    } catch {
      userCategories = [];
      categoryKind = new Map();
      refundCategoryId = null;
      rules = [];
      cardRules = [];
    }
  }

  const findCatIdForEtiket = (etiket: string): string | null => {
    if (!etiket) return null;
    const cands = categorySlugCandidates(etiket);
    if (cands.length === 0) return null;
    for (const c of cands) {
      const exact = userCategories.find((u) => u.slug === c);
      if (exact) return exact.id;
    }
    for (const c of cands) {
      const sub = userCategories.find(
        (u) => u.slug.includes(c) || c.includes(u.slug),
      );
      if (sub) return sub.id;
    }
    return null;
  };

  try {
    const buf = Buffer.from(await file.arrayBuffer());
    const wb = XLSX.read(buf, { type: "buffer" });
    const sheetName = wb.SheetNames[0];
    if (!sheetName) return { ok: false, error: "Çalışma sayfası bulunamadı." };
    const sheet = wb.Sheets[sheetName];
    const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: "",
      raw: false,
    }) as unknown[][];

    let card_last4: string | undefined;
    let account_label: string | undefined;
    for (let r = 0; r < Math.min(grid.length, 15); r++) {
      const cell0 = String(grid[r]?.[0] ?? "").trim();
      const cell1 = String(grid[r]?.[1] ?? "").trim();
      // Kart ekstresi başlık formatı: "5549 **** **** 1023 Numaralı Kart"
      const m = cell0.match(/(\d{4})\s*\*+[\s*]*\*+\s*(\d{4})/);
      if (m) {
        card_last4 = m[2];
      }
      // Hesap ekstresi formatı: "Hesap" / "1202 - 6676930 TL"
      if (cell0 === "Hesap" && cell1) {
        account_label = cell1;
        // IBAN'dan son 4'ü çıkar (genelde "1202 - 6676930 TL" → 6930)
        const ibanLast4Match = cell1.match(/(\d{4})\s*TL\s*$/);
        if (ibanLast4Match) card_last4 = ibanLast4Match[1];
      }
    }

    let headerRow = -1;
    for (let r = 0; r < Math.min(grid.length, 20); r++) {
      const row = grid[r] ?? [];
      if (row.some((c) => String(c).trim() === "Tarih")) {
        headerRow = r;
        break;
      }
    }
    if (headerRow < 0)
      return { ok: false, error: "Tarih kolonu bulunamadı. Beklenen Garanti ekstre formatı değil." };

    const header = (grid[headerRow] ?? []).map((c) => String(c).trim());

    // Format tespit: hesap ekstresi "Açıklama+Bakiye"; kart ekstresi "İşlem"
    const isBank = header.includes("Açıklama") && header.includes("Bakiye");
    const source: StatementSource = isBank ? "garanti_account" : "garanti_card";

    const idxTarih = header.findIndex((h) => h === "Tarih");
    const idxIslem = isBank
      ? header.findIndex((h) => h === "Açıklama")
      : header.findIndex((h) => h === "İşlem" || h === "Islem");
    const idxEtiket = header.findIndex((h) => h === "Etiket");
    const idxTutar = isBank
      ? header.findIndex((h) => h === "Tutar")
      : header.findIndex((h) => h.startsWith("Tutar"));

    if (idxTarih < 0 || idxIslem < 0 || idxTutar < 0) {
      return {
        ok: false,
        error: isBank
          ? "Beklenen kolonlar bulunamadı (Tarih, Açıklama, Tutar)."
          : "Beklenen kolonlar bulunamadı (Tarih, İşlem, Tutar).",
      };
    }

    // Tutar biçimi otomatik algılanır (TR 1.234,56 / US 1,234.56). Kart için
    // eskiden yalnız TR ayrıştırıcı kullanılıyordu: hücre sayısal gelince
    // sheet_to_json "-626.5" verir, noktalar silinip −6.265 okunuyordu.
    const parseAmount = parseAmountAuto;

    const rows: StatementPreviewRow[] = [];
    let skipped = 0;
    let periodStart: string | undefined;
    let periodEnd: string | undefined;
    const seenHashes = new Set<string>();
    const occurrenceCounts = new Map<string, number>();

    for (let r = headerRow + 1; r < grid.length; r++) {
      const row = grid[r] ?? [];
      const tarihCell = String(row[idxTarih] ?? "").trim();
      const islemCell = String(row[idxIslem] ?? "").trim();
      const etiketCell = idxEtiket >= 0 ? String(row[idxEtiket] ?? "").trim() : "";
      const tutarRaw = row[idxTutar];
      const tutarCell = String(tutarRaw ?? "").trim();

      if (!tarihCell && !islemCell && !tutarCell) continue;

      const date = parseTurkishDate(tarihCell);
      const rawAmount = parseAmount(tutarRaw);
      if (!date || rawAmount === null) {
        if (tarihCell || tutarCell) skipped++;
        continue;
      }
      if (rawAmount === 0) continue;

      if (!periodStart || date < periodStart) periodStart = date;
      if (!periodEnd || date > periodEnd) periodEnd = date;

      const merchant = islemCell || etiketCell || "—";
      const amount = Math.abs(rawAmount);
      const direction: "outflow" | "inflow" = rawAmount < 0 ? "outflow" : "inflow";

      // Önce DB'deki classification_rules; eşleşmezse etiket-bazlı slug eşlemesi
      const ruleMatch = applyRule(rules, merchant, etiketCell, {
        amount,
        direction,
        card_last4: card_last4 ?? null,
      });
      // Default transfer mantığı format'a göre değişir:
      // - Kart ekstresi: yalnız kart borcu ödemesi transfer; diğer artı
      //   tutarlar işyerinin iadesidir (Migros eksik ürün, Bonus kampanyası)
      // - Hesap ekstresi: etiket bazlı (Kart Ödemesi, Para Transferi, vs.)
      //   Maaş etiketi → inflow (transfer değil)
      const cardRefund = !isBank && rawAmount > 0 && !isCardPayment(merchant, etiketCell);
      const defaultTransfer = isBank
        ? BANK_TRANSFER_ETIKETS.has(etiketCell) && !BANK_INFLOW_ETIKETS.has(etiketCell)
        : rawAmount > 0 && !cardRefund;
      const is_transfer = ruleMatch.is_transfer ?? defaultTransfer;
      let suggested = is_transfer
        ? null
        : (ruleMatch.category_id ?? findCatIdForEtiket(etiketCell));
      // İadede gider kategorisi (Migros → Market) yerine İade / İndirim;
      // kişi kuraldan kalır (Migros iadesi → Çayırova Ev).
      if (!is_transfer && cardRefund && (!suggested || categoryKind.get(suggested) !== "income")) {
        suggested = refundCategoryId;
      }
      const suggestedBen = is_transfer ? null : ruleMatch.beneficiary_id;

      const hash = sha256(
        occurrenceKey(
          `${source}|${card_last4 ?? "????"}|${date}|${rawAmount.toFixed(2)}|${merchant}`,
          occurrenceCounts,
        ),
      );
      if (seenHashes.has(hash)) continue;
      seenHashes.add(hash);

      rows.push({
        occurred_on: date,
        merchant_raw: merchant,
        etiket: etiketCell,
        amount,
        direction,
        is_transfer,
        suggested_category_id: suggested,
        suggested_beneficiary_id: suggestedBen,
        hash_dedupe: hash,
        raw_amount_str: tutarCell,
        installment: direction === "outflow" ? parseInstallment(merchant) : null,
        rule_ids: ruleMatch.rule_ids,
      });
    }

    rows.sort((a, b) => (a.occurred_on < b.occurred_on ? 1 : -1));

    const card_owner_id = card_last4
      ? (cardRules.find((r) => r.match_card_last4 === card_last4)?.set_beneficiary_id ?? null)
      : null;

    return {
      ok: true,
      source,
      card_last4,
      card_owner_id,
      account_label,
      period_start: periodStart,
      period_end: periodEnd,
      rows,
      skipped_count: skipped,
    };
  } catch (err) {
    console.error("parseStatementXls error", err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Parse hatası.",
    };
  }
}

export interface CommitRow {
  occurred_on: string;
  merchant_raw: string;
  etiket: string;
  amount: number;
  direction: "outflow" | "inflow";
  is_transfer: boolean;
  category_id: string | null;
  beneficiary_id: string | null; // null ise global seçim kullanılır
  hash_dedupe: string;
  /** Peşin sayılan taksitli alışveriş: tutar toplamdır, burada taksit sayısı durur. */
  installment_total?: number | null;
  /** Satıra karar veren kurallar (önizlemeden); kullanım sayacı için. */
  rule_ids?: string[];
}

export interface CommitInput {
  rows: CommitRow[];
  account_id: string;
  beneficiary_id: string | null;
  source_name: string | null;
}

export async function commitStatementRows(
  input: CommitInput,
): Promise<{
  ok: boolean;
  inserted?: number;
  duplicates?: number;
  error?: string;
}> {
  if (!(await isSupabaseConfigured()))
    return { ok: false, error: "Supabase yapılandırılmamış." };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Giriş yapmadın." };
  if (!input.account_id) return { ok: false, error: "Hesap seç." };
  if (!input.rows || input.rows.length === 0)
    return { ok: false, error: "İşlem yok." };

  const hashes = input.rows.map((r) => r.hash_dedupe);
  const { data: existing } = await supabase
    .from("transactions")
    .select("hash_dedupe")
    .eq("user_id", user.id)
    .in("hash_dedupe", hashes);
  const existingSet = new Set(
    ((existing ?? []) as { hash_dedupe: string | null }[])
      .map((r) => r.hash_dedupe)
      .filter((h): h is string => !!h),
  );
  const fresh = input.rows.filter((r) => !existingSet.has(r.hash_dedupe));
  const duplicates = input.rows.length - fresh.length;

  if (fresh.length === 0) {
    return { ok: true, inserted: 0, duplicates };
  }

  const period_start = fresh.reduce(
    (m, r) => (!m || r.occurred_on < m ? r.occurred_on : m),
    "",
  );
  const period_end = fresh.reduce(
    (m, r) => (!m || r.occurred_on > m ? r.occurred_on : m),
    "",
  );

  const { data: imp, error: impErr } = await supabase
    .from("statement_imports")
    .insert({
      user_id: user.id,
      account_id: input.account_id,
      source_name: input.source_name,
      source_kind: "xlsx",
      row_count: fresh.length,
      period_start: period_start || null,
      period_end: period_end || null,
      status: "committed",
    } as never)
    .select("id")
    .single();

  if (impErr) {
    console.error("statement_imports insert error", impErr);
    return { ok: false, error: impErr.message };
  }
  const importId = (imp as { id?: string } | null)?.id ?? null;

  const inserts = fresh.map((r) => ({
    user_id: user.id,
    account_id: input.account_id,
    import_id: importId,
    occurred_on: r.occurred_on,
    direction: r.direction,
    amount: r.amount,
    currency: "TRY",
    description: r.etiket ? `${r.etiket} · ${r.merchant_raw}` : r.merchant_raw,
    merchant_raw: r.merchant_raw,
    category_id: r.is_transfer ? null : r.category_id,
    beneficiary_id: r.is_transfer ? null : (r.beneficiary_id ?? input.beneficiary_id),
    is_transfer: r.is_transfer,
    hash_dedupe: r.hash_dedupe,
    status: "committed",
    installment_total: r.installment_total ?? null,
    notes: r.installment_total
      ? `${r.installment_total} taksitli kart alışverişi; bedeli peşin ödendiği için toplam tutar tek kayıt yazıldı (ilk taksit × ${r.installment_total}).`
      : null,
  }));

  const { error: txErr } = await supabase
    .from("transactions")
    .insert(inserts as never);
  if (txErr) {
    console.error("transactions insert error", txErr);
    return { ok: false, error: txErr.message };
  }

  await bumpRuleHits(supabase, user.id, countRuleHits(fresh.map((r) => r.rule_ids)));

  revalidatePath("/giderler");
  revalidatePath("/gelirler");
  revalidatePath("/ozet");
  revalidatePath("/raporlar");
  revalidatePath("/ayarlar");
  return { ok: true, inserted: fresh.length, duplicates };
}

/**
 * Kartın sahibini hatırla: Ahmet Burak'ın ya da Salih'in kartından yapılan
 * her şey onlarındır. Kart kuralı (yalnız son 4 hane + kişi) olarak saklanır;
 * `beneficiaryId` boşsa kural silinir ve kart "karma" olur (yer kuralları
 * karar verir).
 */
export async function setCardOwner(
  last4: string,
  beneficiaryId: string | null,
): Promise<{ ok: boolean; error?: string }> {
  if (!(await isSupabaseConfigured())) return { ok: false, error: "Supabase yapılandırılmamış." };
  if (!/^\d{4}$/.test(last4)) return { ok: false, error: "Kart numarası okunamadı." };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Giriş yapmadın." };

  const { error: delErr } = await supabase
    .from("classification_rules")
    .delete()
    .eq("user_id", user.id)
    .eq("match_card_last4", last4)
    .is("match_merchant_ilike", null)
    .is("match_description_ilike", null);
  if (delErr) return { ok: false, error: delErr.message };

  if (beneficiaryId) {
    const { data: ben } = await supabase
      .from("beneficiaries")
      .select("name")
      .eq("id", beneficiaryId)
      .single();
    const name = (ben as { name?: string } | null)?.name ?? "kişi";
    const { error } = await supabase.from("classification_rules").insert({
      user_id: user.id,
      name: `Kart •••• ${last4} → ${name}`,
      priority: 1,
      match_card_last4: last4,
      set_beneficiary_id: beneficiaryId,
    } as never);
    if (error) return { ok: false, error: error.message };
  }
  revalidatePath("/ayarlar");
  return { ok: true };
}
