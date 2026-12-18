"use client";
import { useState } from "react";
import { ALERT_TYPES, FREE_CHART_BARS, FREE_DAILY_AI_CAP_MAX, FREE_RECHECK, PREFILTER_LEVELS, SCAN_CONCURRENCY_MAX, SCAN_TOP_N_MAX, settingsPatchSchema } from "@/lib/settings-schema";

export interface SettingsValues {
  minQuoteVolume: number; minRr: number; minConfidenceAlert: number; dailyAiCap: number; signalExpiryDays: number;
  cooldownMinutes: number; moversIntervalMinutes: number; telegramEnabled: boolean; alertsEnabled: Record<string, boolean>;
  // Outcome execution model. Optional so older callers keep compiling; the form falls back to the defaults.
  fillModel?: "MID" | "TOUCH"; feePct?: number; slippagePct?: number;
  scanTopN?: number; scanConcurrency?: number;
  moversAiReview?: boolean;
  freeModeEnabled?: boolean; prefilterLevel?: PrefilterLevel;
  freeDailyAiCap?: number; freeChartBars?: number; freeDefaultRecheckCandles?: number; freeMaxRecheckCandles?: number;
}

type PrefilterLevel = (typeof PREFILTER_LEVELS)[number];
const PREFILTER_LABEL: Record<PrefilterLevel, string> = { OFF: "OFF — بلا فلتر", LOOSE: "LOOSE — فلتر خفيف", STRICT: "STRICT — فلتر صارم" };
const FREE_FIELDS: Array<{ key: "freeDailyAiCap" | "freeChartBars" | "freeDefaultRecheckCandles" | "freeMaxRecheckCandles"; label: string; hint: string; fallback: number; min: number; max: number }> = [
  { key: "freeDailyAiCap", label: "الحد اليومي لاستدعاءات التحليل الحر", hint: "منفصل عن حد المراجعة. من 0 إلى 500.", fallback: 60, min: 0, max: FREE_DAILY_AI_CAP_MAX },
  { key: "freeChartBars", label: "عدد الشموع في صورة التحليل الحر", hint: "من 40 إلى 150.", fallback: 80, ...FREE_CHART_BARS },
  { key: "freeDefaultRecheckCandles", label: "إعادة الفحص الافتراضية (شموع 4H)", hint: "تُستعمل إن لم يحدد النموذج موعداً. لا تتجاوز الحد الأقصى.", fallback: 2, ...FREE_RECHECK },
  { key: "freeMaxRecheckCandles", label: "أقصى إعادة فحص (شموع 4H)", hint: "أطول مدة تُترك فيها العملة دون تحليل. من 1 إلى 6.", fallback: 6, ...FREE_RECHECK },
];

const NUM_FIELDS: Array<{ key: keyof SettingsValues; label: string; hint: string; step?: number }> = [
  { key: "minQuoteVolume", label: "أدنى حجم تداول 24س (USDT)", hint: "العملات الأقل من هذا الحجم تُستبعد من كل المسح.", step: 100_000 },
  { key: "minRr", label: "أدنى عائد/مخاطرة (RR)", hint: "الإعدادات الأقل منه ترفضها الأكواد قبل الذكاء الاصطناعي.", step: 0.1 },
  { key: "minConfidenceAlert", label: "أدنى ثقة لتنبيه الإشارة", hint: "من 0 إلى 100. إشارات BUY_ZONE فقط." },
  { key: "dailyAiCap", label: "الحد اليومي لاستدعاءات الذكاء الاصطناعي", hint: "صفر يوقف التحليل. إعادة المحاولة تُحسب." },
  { key: "signalExpiryDays", label: "صلاحية الإشارة (أيام)", hint: "بعدها تصبح منتهية (EXPIRED)." },
  { key: "cooldownMinutes", label: "فترة الهدوء بين التنبيهات (دقائق)", hint: "لنفس العملة ونفس النوع." },
  { key: "moversIntervalMinutes", label: "فاصل مسح الصاعدة (دقائق)", hint: "يُطبَّق بعد الدورة الحالية بلا إعادة تشغيل." },
];
const COVERAGE_FIELDS: Array<{ key: "scanTopN" | "scanConcurrency"; label: string; hint: string; fallback: number; max: number }> = [
  { key: "scanTopN", label: "عدد العملات في مسح 4H", hint: "الأعلى حجماً من العملات التي تجاوزت حد السيولة. من 1 إلى 600.", fallback: 150, max: SCAN_TOP_N_MAX },
  { key: "scanConcurrency", label: "طلبات Binance المتزامنة أثناء المسح", hint: "من 1 إلى 20. خفّضه إن كثرت العملات الفاشلة.", fallback: 10, max: SCAN_CONCURRENCY_MAX },
];
const COST_FIELDS: Array<{ key: "feePct" | "slippagePct"; label: string; hint: string; fallback: number }> = [
  { key: "feePct", label: "الرسوم لكل جهة (%)", hint: "تُخصم من R عند الدخول وعند كل خروج. من 0 إلى 1.", fallback: 0.1 },
  { key: "slippagePct", label: "الانزلاق لكل جهة (%)", hint: "تُخصم من R بالطريقة نفسها. من 0 إلى 1.", fallback: 0.05 },
];
const ALERT_LABEL: Record<string, string> = {
  NEW_SIGNAL: "إشارة جديدة", ENTRY_ZONE: "وصول منطقة الدخول", TARGET_HIT: "تحقق هدف", STOP_HIT: "ضرب الوقف",
  NEW_MOVER: "عملة صاعدة", REGIME_CHANGE: "تغيّر حالة السوق",
};

export default function SettingsForm({ initial }: { initial: SettingsValues }) {
  const [v, setV] = useState<SettingsValues>(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    const parsed = settingsPatchSchema.safeParse(v);
    if (!parsed.success) { setMsg({ ok: false, text: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("؛ ") }); return; }
    setBusy(true);
    try {
      const res = await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(parsed.data) });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      setMsg(res.ok ? { ok: true, text: "حُفظت الإعدادات. يلتقطها العامل في دورته القادمة." } : { ok: false, text: j.error ?? "فشل الحفظ" });
    } catch { setMsg({ ok: false, text: "تعذّر الاتصال بالخادم" }); }
    finally { setBusy(false); }
  }

  return (
    <form onSubmit={save} className="space-y-6">
      <fieldset className="grid gap-4 rounded-lg border border-line bg-panel p-4 sm:grid-cols-2">
        <legend className="px-2 text-sm font-medium">المسح والتحليل</legend>
        {NUM_FIELDS.map((f) => (
          <label key={f.key} className="block text-sm">
            <span className="block">{f.label}</span>
            <input
              type="number" inputMode="decimal" step={f.step ?? 1} dir="ltr" required
              value={Number.isFinite(v[f.key] as number) ? (v[f.key] as number) : ""}
              onChange={(e) => setV({ ...v, [f.key]: e.target.value === "" ? NaN : Number(e.target.value) })}
              className="num mt-1 w-full rounded-md border border-line bg-raised px-3 py-2 text-ink focus:border-amber focus:outline-none"
            />
            <span className="mt-1 block text-xs text-mute">{f.hint}</span>
          </label>
        ))}
        {COVERAGE_FIELDS.map((f) => (
          <label key={f.key} className="block text-sm">
            <span className="block">{f.label}</span>
            <input
              type="number" inputMode="numeric" step={1} min={1} max={f.max} dir="ltr" required
              value={Number.isFinite(v[f.key] ?? f.fallback) ? (v[f.key] ?? f.fallback) : ""}
              onChange={(e) => setV({ ...v, [f.key]: e.target.value === "" ? NaN : Number(e.target.value) })}
              className="num mt-1 w-full rounded-md border border-line bg-raised px-3 py-2 text-ink focus:border-amber focus:outline-none"
            />
            <span className="mt-1 block text-xs text-mute">{f.hint}</span>
          </label>
        ))}
      </fieldset>

      <fieldset className="grid gap-4 rounded-lg border border-line bg-panel p-4">
        <legend className="px-2 text-sm font-medium">العملات الصاعدة</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.moversAiReview ?? false} onChange={(e) => setV({ ...v, moversAiReview: e.target.checked })} className="h-4 w-4 accent-amber" />
          مراجعة خطط مراقبة العملات الصاعدة بالذكاء الاصطناعي
        </label>
        <p className="text-xs leading-6 text-mute">معطّلة افتراضياً. الخطة تُحسب بالكود دائماً؛ عند التفعيل يراجعها النموذج بالمسار نفسه ويُحتسب استهلاكه من الحد اليومي لاستدعاءات الذكاء الاصطناعي.</p>
      </fieldset>

      <fieldset className="grid gap-4 rounded-lg border border-line bg-panel p-4 sm:grid-cols-2">
        <legend className="px-2 text-sm font-medium">نموذج تقييم النتائج</legend>
        <label className="block text-sm sm:col-span-2">
          <span className="block">نموذج الدخول</span>
          <select
            value={v.fillModel ?? "MID"} onChange={(e) => setV({ ...v, fillModel: e.target.value as "MID" | "TOUCH" })}
            className="mt-1 w-full rounded-md border border-line bg-raised px-3 py-2 text-ink focus:border-amber focus:outline-none"
          >
            <option value="MID">MID — الدخول عند وصول السعر لمنتصف المنطقة (الأدق)</option>
            <option value="TOUCH">TOUCH — الدخول بلمس أي جزء من المنطقة (متفائل، للمقارنة)</option>
          </select>
          <span className="mt-1 block text-xs text-mute">يؤثر على الإشارات الجديدة والمفتوحة. لإعادة حساب كل التاريخ شغّل npm run outcomes:recompute.</span>
        </label>
        {COST_FIELDS.map((f) => (
          <label key={f.key} className="block text-sm">
            <span className="block">{f.label}</span>
            <input
              type="number" inputMode="decimal" step={0.01} min={0} max={1} dir="ltr" required
              value={Number.isFinite(v[f.key] ?? f.fallback) ? (v[f.key] ?? f.fallback) : ""}
              onChange={(e) => setV({ ...v, [f.key]: e.target.value === "" ? NaN : Number(e.target.value) })}
              className="num mt-1 w-full rounded-md border border-line bg-raised px-3 py-2 text-ink focus:border-amber focus:outline-none"
            />
            <span className="mt-1 block text-xs text-mute">{f.hint}</span>
          </label>
        ))}
      </fieldset>

      <fieldset className="grid gap-4 rounded-lg border border-line bg-panel p-4 sm:grid-cols-2">
        <legend className="px-2 text-sm font-medium">التحليل الحر (تجريبي)</legend>
        <p className="text-xs leading-6 text-warn sm:col-span-2">وضع التحليل الحر تجريبي: يُقيَّم بنتائجه الحية فقط</p>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={v.freeModeEnabled ?? false} onChange={(e) => setV({ ...v, freeModeEnabled: e.target.checked })} className="h-4 w-4 accent-amber" />
          تفعيل وضع التحليل الحر
        </label>
        <label className="block text-sm sm:col-span-2">
          <span className="block">الفلتر المسبق</span>
          <select
            value={v.prefilterLevel ?? "LOOSE"} onChange={(e) => setV({ ...v, prefilterLevel: e.target.value as PrefilterLevel })}
            className="mt-1 w-full rounded-md border border-line bg-raised px-3 py-2 text-ink focus:border-amber focus:outline-none"
          >
            {PREFILTER_LEVELS.map((l) => <option key={l} value={l}>{PREFILTER_LABEL[l]}</option>)}
          </select>
        </label>
        {FREE_FIELDS.map((f) => (
          <label key={f.key} className="block text-sm">
            <span className="block">{f.label}</span>
            <input
              type="number" inputMode="numeric" step={1} min={f.min} max={f.max} dir="ltr" required
              value={Number.isFinite(v[f.key] ?? f.fallback) ? (v[f.key] ?? f.fallback) : ""}
              onChange={(e) => setV({ ...v, [f.key]: e.target.value === "" ? NaN : Number(e.target.value) })}
              className="num mt-1 w-full rounded-md border border-line bg-raised px-3 py-2 text-ink focus:border-amber focus:outline-none"
            />
            <span className="mt-1 block text-xs text-mute">{f.hint}</span>
          </label>
        ))}
      </fieldset>

      <fieldset className="rounded-lg border border-line bg-panel p-4">
        <legend className="px-2 text-sm font-medium">التنبيهات</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {ALERT_TYPES.map((t) => (
            <label key={t} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={v.alertsEnabled[t] !== false} onChange={(e) => setV({ ...v, alertsEnabled: { ...v.alertsEnabled, [t]: e.target.checked } })} className="h-4 w-4 accent-amber" />
              {ALERT_LABEL[t]}
            </label>
          ))}
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={v.telegramEnabled} onChange={(e) => setV({ ...v, telegramEnabled: e.target.checked })} className="h-4 w-4 accent-amber" />
            إرسال التنبيهات إلى تيليجرام (يتطلب ضبط التوكن على العامل)
          </label>
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy} className="rounded-md bg-amber px-5 py-2 text-sm font-semibold text-bg disabled:opacity-50">
          {busy ? "جارٍ الحفظ…" : "حفظ"}
        </button>
        {msg && <p role={msg.ok ? "status" : "alert"} className={"text-sm " + (msg.ok ? "text-up" : "text-down")}>{msg.text}</p>}
      </div>
    </form>
  );
}
