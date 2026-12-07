"use client";

import { useMemo, useRef, useState, useTransition } from "react";

import { Icon } from "@/components/ui/icon";

import { upfrontInstallment } from "@/app/(app)/_lib/ekstre-parse";
import type { CategoryRow } from "@/app/(app)/ayarlar/actions";
import type { AccountRow, BeneficiaryLite } from "@/app/(app)/hesaplar/actions";

import {
  commitStatementRows,
  parseStatementXls,
  setCardOwner,
  type StatementPreviewRow,
} from "./actions";

interface Props {
  configured: boolean;
  accounts: AccountRow[];
  beneficiaries: BeneficiaryLite[];
  categories: CategoryRow[];
}

interface EditableRow extends StatementPreviewRow {
  selected: boolean;
  category_id: string | null;
  beneficiary_id: string | null;
}

interface ParsedResult {
  source?: "garanti_card" | "garanti_account";
  card_last4?: string;
  account_label?: string;
  period_start?: string;
  period_end?: string;
  rows: EditableRow[];
  skipped: number;
}

const inp: React.CSSProperties = {
  background: "var(--surface)",
  border: "1px solid var(--border)",
  color: "var(--fg)",
  padding: "6px 8px",
  borderRadius: 6,
  fontSize: 12,
  outline: "none",
  width: "100%",
};

function TypeSegmented({
  row,
  onChange,
}: {
  row: EditableRow;
  onChange: (type: "outflow" | "inflow" | "transfer") => void;
}) {
  const current: "outflow" | "inflow" | "transfer" = row.is_transfer
    ? "transfer"
    : row.direction;
  const opts: Array<{ key: "outflow" | "inflow" | "transfer"; label: string; color: string }> = [
    { key: "outflow",  label: "Gider", color: "var(--negative)" },
    { key: "inflow",   label: "Gelir", color: "var(--positive)" },
    { key: "transfer", label: "Tx",    color: "var(--muted)" },
  ];
  return (
    <div style={{ display: "inline-flex", border: "1px solid var(--border-soft)", borderRadius: 4, overflow: "hidden" }}>
      {opts.map((o) => {
        const active = current === o.key;
        return (
          <button
            key={o.key}
            type="button"
            onClick={() => onChange(o.key)}
            title={
              o.key === "transfer"
                ? "Transfer (DB'ye is_transfer=true ile gider)"
                : o.key === "outflow"
                  ? "Gider olarak işaretle"
                  : "Gelir olarak işaretle"
            }
            style={{
              fontSize: 10,
              padding: "3px 7px",
              border: "none",
              background: active ? o.color : "transparent",
              color: active ? "var(--accent-fg)" : "var(--muted)",
              cursor: "pointer",
              fontWeight: active ? 700 : 400,
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 600 }}>{value}</div>
    </div>
  );
}

function formatTl(n: number): string {
  return `${n.toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ₺`;
}

export function EkstreClient({
  configured,
  accounts,
  beneficiaries,
  categories,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ParsedResult | null>(null);
  const [accountId, setAccountId] = useState<string>("");
  const [beneficiaryId, setBeneficiaryId] = useState<string>("");
  /** Kartın kayıtlı sahibi ("" = karma) */
  const [cardOwnerId, setCardOwnerId] = useState<string>("");
  const [commitInfo, setCommitInfo] = useState<string | null>(null);
  /**
   * Taksitli alışverişi peşin say: bedel karta hemen ödendiği için gider
   * alışveriş ayında toplam tutarla yazılır (ilk taksit × taksit sayısı),
   * sonraki aylarda gelen taksitler seçilmez.
   */
  const [upfront, setUpfront] = useState(true);

  const upfrontOf = (r: StatementPreviewRow, on: boolean) =>
    on && !r.is_transfer ? upfrontInstallment(r.amount, r.installment) : { amount: r.amount, skip: false };
  const effAmount = (r: StatementPreviewRow) => upfrontOf(r, upfront).amount;

  const expenseCats = useMemo(
    () => categories.filter((c) => c.kind === "expense"),
    [categories],
  );
  const incomeCats = useMemo(
    () => categories.filter((c) => c.kind === "income"),
    [categories],
  );

  const reset = () => {
    setFile(null);
    setResult(null);
    setError(null);
    setAccountId("");
    setBeneficiaryId("");
    setCardOwnerId("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  /**
   * Satırın kişisi, öncelik sırasıyla:
   * 1. Kartın sahibi, sahibi kullanıcının kendisi değilse (Ahmet Burak'ın /
   *    Salih'in kartı → her şey onların, yer kuralı ne derse desin)
   * 2. Hesabın sahibi, sahibi kullanıcının kendisi değilse
   * 3. Yer kuralı (Market → Çayırova Ev, İzmir → Ahmet Burak …)
   * 4. Kendi kartının / hesabının sahibi (kendin): kural kişi bulamazsa
   * 5. Varsayılan kişi
   * Kullanıcının kendi kartı ve hesabı karmadır: önce kurallar karar verir.
   */
  const ownerOf = (acc: string): string | null => {
    const owner = accounts.find((a) => a.id === acc)?.beneficiary_id ?? null;
    if (!owner) return null;
    return beneficiaries.find((b) => b.id === owner)?.role === "self" ? null : owner;
  };
  const pickBeneficiary = (
    row: StatementPreviewRow,
    card: string,
    acc: string,
  ): string | null => {
    if (row.is_transfer) return null;
    const selfCard = !!card && beneficiaries.find((b) => b.id === card)?.role === "self";
    return (
      (selfCard ? null : card || null) ||
      ownerOf(acc) ||
      row.suggested_beneficiary_id ||
      card ||
      beneficiaries[0]?.id ||
      null
    );
  };
  const reassignAll = (card: string, acc: string) =>
    setResult((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) => ({
              ...r,
              beneficiary_id: pickBeneficiary(r, card, acc),
            })),
          }
        : prev,
    );

  const applyAccountChange = (newAccountId: string) => {
    setAccountId(newAccountId);
    const owner = ownerOf(newAccountId);
    if (owner) setBeneficiaryId(owner);
    reassignAll(cardOwnerId, newAccountId);
  };

  /** "Bu kart kimin?" — seçim kart kuralı olarak saklanır, sonraki
   *  ekstrelerde otomatik uygulanır. Boş = karma (kurallar karar verir). */
  const changeCardOwner = (owner: string) => {
    setCardOwnerId(owner);
    reassignAll(owner, accountId);
    const last4 = result?.card_last4;
    if (!last4) return;
    startTransition(async () => {
      const r = await setCardOwner(last4, owner || null);
      if (!r.ok) setError(r.error ?? "Kart sahibi kaydedilemedi.");
    });
  };

  const onUpload = () => {
    if (!file) return;
    setError(null);
    setCommitInfo(null);
    const fd = new FormData();
    fd.append("file", file);
    startTransition(async () => {
      const r = await parseStatementXls(fd);
      if (!r.ok) {
        setError(r.error ?? "Parse hatası.");
        return;
      }
      const card = r.card_owner_id ?? "";
      setCardOwnerId(card);
      // Son 4 hane hesabın adında / IBAN'ında geçiyorsa hesabı otomatik seç
      const last4 = r.card_last4;
      const match = last4
        ? accounts.find((a) => `${a.name} ${a.iban ?? ""}`.includes(last4))
        : undefined;
      const acc = match?.id ?? accountId;
      if (match) setAccountId(match.id);
      const fixed = card || ownerOf(acc) || beneficiaries[0]?.id || "";
      if (fixed && (!beneficiaryId || card || match)) setBeneficiaryId(fixed);
      const rows: EditableRow[] = (r.rows ?? []).map((row) => ({
        ...row,
        selected: !row.is_transfer && !upfrontOf(row, upfront).skip,
        category_id: row.suggested_category_id,
        beneficiary_id: pickBeneficiary(row, card, acc),
      }));
      setResult({
        source: r.source,
        card_last4: r.card_last4,
        account_label: r.account_label,
        period_start: r.period_start,
        period_end: r.period_end,
        rows,
        skipped: r.skipped_count ?? 0,
      });
    });
  };

  const toggleRow = (i: number) => {
    setResult((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r, idx) =>
              idx === i ? { ...r, selected: !r.selected } : r,
            ),
          }
        : prev,
    );
  };

  const setCat = (i: number, cat: string | null) => {
    setResult((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r, idx) =>
              idx === i ? { ...r, category_id: cat } : r,
            ),
          }
        : prev,
    );
  };

  const setBen = (i: number, ben: string | null) => {
    setResult((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r, idx) =>
              idx === i ? { ...r, beneficiary_id: ben } : r,
            ),
          }
        : prev,
    );
  };

  /** 3-state tip değiştirici: Gider (outflow) / Gelir (inflow) / Transfer. */
  const setRowType = (i: number, type: "outflow" | "inflow" | "transfer") => {
    setResult((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r, idx) =>
              idx === i
                ? {
                    ...r,
                    is_transfer: type === "transfer",
                    direction: type === "transfer" ? r.direction : type,
                    category_id: type === "transfer" ? null : r.category_id,
                    beneficiary_id:
                      type === "transfer"
                        ? null
                        : (r.beneficiary_id ?? beneficiaryId ?? null),
                  }
                : r,
            ),
          }
        : prev,
    );
  };

  /** Üst Kişi dropdown'unda seçili olan kişiyi tüm transfer-olmayan satırlara
   *  uygula. Rule eşleşmelerini ve kart sahibi otomasyonunu ezer. */
  const assignAllToGlobal = () => {
    if (!beneficiaryId) return;
    setResult((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) =>
              r.is_transfer ? r : { ...r, beneficiary_id: beneficiaryId },
            ),
          }
        : prev,
    );
  };

  const selectAll = (only: "expense" | "all" | "none") => {
    setResult((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) => ({
              ...r,
              selected:
                only === "none"
                  ? false
                  : only === "expense"
                    ? !r.is_transfer && !upfrontOf(r, upfront).skip
                    : true,
            })),
          }
        : prev,
    );
  };

  /** Peşin sayma açılınca 2., 3. … taksitler seçimden çıkar; kapanınca geri gelir. */
  const toggleUpfront = (on: boolean) => {
    setUpfront(on);
    setResult((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) =>
              !r.is_transfer && r.installment && r.installment.seq > 1
                ? { ...r, selected: !on }
                : r,
            ),
          }
        : prev,
    );
  };

  const submit = () => {
    if (!result || !accountId) return;
    const rows = result.rows
      .filter((r) => r.selected)
      .map((r) => ({
        occurred_on: r.occurred_on,
        merchant_raw: r.merchant_raw,
        etiket: r.etiket,
        amount: effAmount(r),
        direction: r.direction,
        is_transfer: r.is_transfer,
        category_id: r.category_id,
        beneficiary_id: r.beneficiary_id,
        hash_dedupe: r.hash_dedupe,
        installment_total:
          upfront && !r.is_transfer && r.installment?.seq === 1 ? r.installment.total : null,
        rule_ids: r.rule_ids,
      }));
    if (rows.length === 0) {
      setError("Hiç işlem seçilmedi.");
      return;
    }
    setError(null);
    startTransition(async () => {
      const r = await commitStatementRows({
        rows,
        account_id: accountId,
        beneficiary_id: beneficiaryId || null,
        source_name: file?.name ?? null,
      });
      if (!r.ok) {
        setError(r.error ?? "Kayıt hatası.");
        return;
      }
      setCommitInfo(
        `${r.inserted ?? 0} işlem eklendi · ${r.duplicates ?? 0} mükerrer atlandı.`,
      );
      reset();
    });
  };

  const selectedRows = result?.rows.filter((r) => r.selected) ?? [];
  const selectedCount = selectedRows.length;
  const selectedExpenseTotal = selectedRows
    .filter((r) => !r.is_transfer && r.direction === "outflow")
    .reduce((s, r) => s + effAmount(r), 0);
  const selectedIncomeTotal = selectedRows
    .filter((r) => !r.is_transfer && r.direction === "inflow")
    .reduce((s, r) => s + effAmount(r), 0);
  const hasInstallments = result?.rows.some((r) => r.installment && !r.is_transfer) ?? false;
  const selectedTransferTotal = selectedRows
    .filter((r) => r.is_transfer)
    .reduce((s, r) => s + r.amount, 0);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">Ekstre Yükle</div>
          <div className="page-sub">
            Kredi kartı ekstresi (.xls) yükle, satırları gözden geçir, gider olarak ekle.
          </div>
        </div>
      </div>

      {!configured && (
        <div
          className="card card-pad"
          style={{
            background: "var(--warning-soft)",
            color: "var(--warning)",
            marginBottom: 12,
            fontSize: 12,
          }}
        >
          Supabase yapılandırılmamış. Yükleme pasif.
        </div>
      )}

      {commitInfo && (
        <div
          className="card card-pad"
          style={{
            background: "var(--positive-soft)",
            color: "var(--positive)",
            marginBottom: 12,
            fontSize: 13,
          }}
        >
          {commitInfo}
        </div>
      )}

      {!result && (
        <div className="card">
          <div className="card-head">
            <div className="card-title">Dosya Seç</div>
            <div className="card-sub">Garanti BBVA · Kart Ekstresi / Hesap Hareketleri (otomatik tespit)</div>
          </div>
          <div className="card-pad" style={{ display: "grid", gap: 10 }}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              disabled={!configured || busy}
              style={{ fontSize: 13 }}
            />
            {file && (
              <div style={{ fontSize: 12, color: "var(--muted)" }}>
                {file.name} · {(file.size / 1024).toFixed(1)} KB
              </div>
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <button
                className="btn btn-prim"
                onClick={onUpload}
                disabled={!configured || busy || !file}
              >
                <Icon name="upload" size={12} /> {busy ? "Okunuyor…" : "Önizle"}
              </button>
              {file && (
                <button
                  className="btn btn-ghost"
                  onClick={() => {
                    setFile(null);
                    if (fileInputRef.current) fileInputRef.current.value = "";
                  }}
                  disabled={busy}
                >
                  Temizle
                </button>
              )}
            </div>
            <div
              style={{
                fontSize: 11,
                color: "var(--muted)",
                lineHeight: 1.5,
                paddingTop: 4,
                borderTop: "1px solid var(--border-soft)",
              }}
            >
              <b>Kart ekstresinde</b>: pozitif tutarlar (Cep Şube Ödeme, kart ödemesi vb.)
              transfer kabul edilir ve varsayılan olarak <b>seçili gelmez</b>. Negatif tutarlar
              gider olarak işaretlenir.
              <br />
              <b>Hesap ekstresinde</b>: &ldquo;Kart Ödemesi&rdquo;, &ldquo;Para Transferi&rdquo;, &ldquo;Para Çekme&rdquo;,
              &ldquo;Döviz Al/Sat&rdquo; transfer kabul edilir. &ldquo;Maaş&rdquo;, &ldquo;Telekomünikasyon&rdquo;,
              &ldquo;Kurum Ödemesi&rdquo;, &ldquo;Diğer&rdquo; gider/gelir olarak işaretlenir.
              Otomatik ödenmiş faturalar (su, doğalgaz, telefon, vergi) buradan eklenir.
              <br />
              Aynı işlem tekrar yüklenirse hash ile mükerrer engellenir.
            </div>
            {error && (
              <div style={{ color: "var(--negative)", fontSize: 12 }}>{error}</div>
            )}
          </div>
        </div>
      )}

      {result && (
        <>
          <div className="card" style={{ marginBottom: 12 }}>
            <div className="card-head">
              <div className="card-title">Önizleme</div>
              <div className="card-sub">
                {result.rows.length} satır
                {result.skipped > 0 ? ` · ${result.skipped} atlandı` : ""}
              </div>
            </div>
            <div
              className="card-pad"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, 1fr)",
                gap: 12,
              }}
            >
              <Stat
                label={result.source === "garanti_account" ? "Hesap" : "Kart"}
                value={
                  result.source === "garanti_account"
                    ? (result.account_label
                      ?? (result.card_last4 ? `**** ${result.card_last4}` : "—"))
                    : (result.card_last4 ? `**** ${result.card_last4}` : "—")
                }
              />
              <Stat
                label="Dönem"
                value={
                  result.period_start && result.period_end
                    ? `${result.period_start} → ${result.period_end}`
                    : "—"
                }
              />
              <Stat
                label="Seçili"
                value={`${selectedCount} / ${result.rows.length}${
                  selectedIncomeTotal > 0 ? ` · gelir ${formatTl(selectedIncomeTotal)}` : ""
                }`}
              />
              <Stat
                label="Gider toplamı"
                value={formatTl(selectedExpenseTotal)}
              />
            </div>
          </div>

          {result.card_last4 && (
            <div className="card card-pad" style={{ marginBottom: 12, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
              <label htmlFor="card-owner" style={{ fontWeight: 600 }}>
                {result.source === "garanti_account" ? "Hesap" : "Kart"} •••• {result.card_last4} kimin?
              </label>
              <select
                id="card-owner"
                style={{ ...inp, width: "auto", minWidth: 220 }}
                value={cardOwnerId}
                onChange={(e) => changeCardOwner(e.target.value)}
                disabled={busy}
              >
                <option value="">Karma: kurallar karar versin</option>
                {beneficiaries.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}: tüm giderler
                  </option>
                ))}
              </select>
              <span className="hint" style={{ fontSize: 12 }}>
                {cardOwnerId
                  ? "Bu karttan yapılan her gider bu kişiye yazılır; seçim sonraki ekstreler için hatırlanır."
                  : "Her gider, yerine göre kurallardan kişi alır. Ahmet Burak'ın ya da Salih'in kartıysa kişiyi seçin."}
              </span>
            </div>
          )}

          <div className="card" style={{ marginBottom: 12 }}>
            <div
              className="card-pad"
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr auto",
                gap: 10,
                alignItems: "center",
              }}
            >
              <select
                style={inp}
                value={accountId}
                onChange={(e) => applyAccountChange(e.target.value)}
              >
                <option value="">Hesap seç…</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.iban ? ` · ${a.iban}` : ""}
                  </option>
                ))}
              </select>
              <div style={{ display: "flex", gap: 6 }}>
                <select
                  style={{ ...inp, flex: 1 }}
                  value={beneficiaryId}
                  onChange={(e) => setBeneficiaryId(e.target.value)}
                >
                  <option value="">Kişi (opsiyonel)…</option>
                  {beneficiaries.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <button
                  className="btn"
                  onClick={assignAllToGlobal}
                  disabled={!beneficiaryId}
                  title="Tüm seçili satırların kişisini bu kişiye sabitle (kuralları ezer)"
                  style={{ whiteSpace: "nowrap" }}
                >
                  <Icon name="check" size={12} /> Tümüne ata
                </button>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  className="btn"
                  onClick={reset}
                  disabled={busy}
                  title="Vazgeç"
                >
                  <Icon name="x" size={12} /> Vazgeç
                </button>
                <button
                  className="btn btn-prim"
                  onClick={submit}
                  disabled={
                    !configured || busy || !accountId || selectedCount === 0
                  }
                >
                  <Icon name="check" size={12} /> {selectedCount} işlemi ekle
                </button>
              </div>
            </div>
            {selectedTransferTotal > 0 && (
              <div
                style={{
                  padding: "0 14px 10px",
                  fontSize: 11,
                  color: "var(--muted)",
                }}
              >
                Seçili transferler: {formatTl(selectedTransferTotal)} (gider sayılmaz, kayıt
                <code style={{ margin: "0 4px" }}>is_transfer=true</code>olarak gider.)
              </div>
            )}
            {error && (
              <div
                style={{
                  padding: "8px 14px",
                  color: "var(--negative)",
                  fontSize: 12,
                }}
              >
                {error}
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <div className="card-title">İşlemler</div>
              {hasInstallments && (
                <label
                  style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, marginLeft: 12 }}
                  title="Bedeli karta hemen ödenen taksitli alışveriş: ilk taksit toplam tutarla (taksit × taksit sayısı) gider yazılır, sonraki taksitler seçilmez."
                >
                  <input
                    type="checkbox"
                    checked={upfront}
                    onChange={(e) => toggleUpfront(e.target.checked)}
                    disabled={busy}
                  />
                  Taksitli alışverişleri peşin say
                </label>
              )}
              <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => selectAll("expense")}
                  disabled={busy}
                >
                  Sadece giderler
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => selectAll("all")}
                  disabled={busy}
                >
                  Tümü
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => selectAll("none")}
                  disabled={busy}
                >
                  Hiçbiri
                </button>
              </div>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table
                style={{
                  width: "100%",
                  borderCollapse: "collapse",
                  fontSize: 12,
                }}
              >
                <thead>
                  <tr
                    style={{
                      color: "var(--muted)",
                      background: "var(--surface-2)",
                    }}
                  >
                    <th style={{ padding: "8px 10px", textAlign: "left", width: 32 }}></th>
                    <th style={{ padding: "8px 10px", textAlign: "left", width: 92 }}>
                      Tarih
                    </th>
                    <th style={{ padding: "8px 10px", textAlign: "left" }}>İşlem</th>
                    <th style={{ padding: "8px 10px", textAlign: "left", width: 130 }}>
                      Etiket
                    </th>
                    <th style={{ padding: "8px 10px", textAlign: "left", width: 170 }}>
                      Kategori
                    </th>
                    <th style={{ padding: "8px 10px", textAlign: "left", width: 120 }}>
                      Kişi
                    </th>
                    <th style={{ padding: "8px 10px", textAlign: "right", width: 110 }}>
                      Tutar
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((r, i) => (
                    <tr
                      key={r.hash_dedupe}
                      style={{
                        borderTop: "1px solid var(--border-soft)",
                        opacity: r.selected ? 1 : 0.45,
                        background: r.is_transfer
                          ? "color-mix(in srgb, var(--positive) 5%, transparent)"
                          : undefined,
                      }}
                    >
                      <td style={{ padding: "6px 10px" }}>
                        <input
                          type="checkbox"
                          checked={r.selected}
                          onChange={() => toggleRow(i)}
                        />
                      </td>
                      <td style={{ padding: "6px 10px", whiteSpace: "nowrap" }}>
                        {r.occurred_on}
                      </td>
                      <td style={{ padding: "6px 10px" }}>
                        {r.merchant_raw}
                        {r.installment && !r.is_transfer && (
                          <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
                            {!upfront
                              ? `${r.installment.seq}/${r.installment.total} taksit`
                              : r.installment.seq === 1
                                ? `${r.installment.total} taksit · peşin: toplam tutar (taksit ${formatTl(r.amount)})`
                                : `${r.installment.seq}/${r.installment.total} taksit · peşin sayıldı, eklenmez`}
                          </div>
                        )}
                      </td>
                      <td
                        style={{
                          padding: "6px 10px",
                          color: "var(--muted)",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {r.etiket || "—"}
                      </td>
                      <td style={{ padding: "6px 10px" }}>
                        <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
                          <TypeSegmented row={r} onChange={(t) => setRowType(i, t)} />
                          {!r.is_transfer && (
                            <select
                              style={{ ...inp, flex: 1, minWidth: 100 }}
                              value={r.category_id ?? ""}
                              onChange={(e) =>
                                setCat(i, e.target.value || null)
                              }
                            >
                              <option value="">— kategori yok —</option>
                              {(r.direction === "inflow" ? incomeCats : expenseCats).map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.icon ?? "·"} {c.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      </td>
                      <td style={{ padding: "6px 10px" }}>
                        {r.is_transfer ? (
                          <span style={{ color: "var(--muted)", fontSize: 11 }}>—</span>
                        ) : (
                          <select
                            style={inp}
                            value={r.beneficiary_id ?? ""}
                            onChange={(e) =>
                              setBen(i, e.target.value || null)
                            }
                          >
                            {beneficiaries.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td
                        style={{
                          padding: "6px 10px",
                          textAlign: "right",
                          whiteSpace: "nowrap",
                          color: r.is_transfer
                            ? "var(--muted)"
                            : r.direction === "inflow"
                              ? "var(--positive)"
                              : "var(--negative)",
                          fontWeight: 600,
                        }}
                      >
                        {r.direction === "inflow" ? "+" : "−"}
                        {formatTl(effAmount(r))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
