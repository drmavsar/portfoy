import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/**
 * Kuralların kullanım sayacını (hit_count, last_hit_at) artırır. Ayarlar >
 * Kurallar ekranındaki "Kullanım" sütunu buradan beslenir; eskiden hiçbir
 * içe aktarma sayacı güncellemediği için hep 0 görünüyordu.
 *
 * Tek kullanıcılı uygulama: oku-artır-yaz yeterli. Hata içe aktarmayı
 * bozmasın diye yutulur, yalnız loglanır.
 */
export async function bumpRuleHits(
  supabase: Supabase,
  userId: string,
  hits: Map<string, number>,
): Promise<void> {
  if (hits.size === 0) return;
  try {
    const ids = [...hits.keys()];
    const { data, error } = await supabase
      .from("classification_rules")
      .select("id, hit_count")
      .eq("user_id", userId)
      .in("id", ids);
    if (error) throw error;
    const now = new Date().toISOString();
    await Promise.all(
      ((data ?? []) as { id: string; hit_count: number | null }[]).map((r) =>
        supabase
          .from("classification_rules")
          .update({ hit_count: (r.hit_count ?? 0) + (hits.get(r.id) ?? 0), last_hit_at: now } as never)
          .eq("id", r.id),
      ),
    );
  } catch (err) {
    console.error("bumpRuleHits error", err);
  }
}
