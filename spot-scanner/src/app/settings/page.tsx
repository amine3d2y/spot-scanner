import SettingsForm from "@/components/SettingsForm";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const s = await getSettings().catch(() => null);
  return (
    <section className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">الإعدادات</h1>
        <p className="mt-1 text-sm text-mute">
          الفريم الرئيسي <span className="num">4H</span> والتأكيد <span className="num">1H</span> ثابتان في الكواشف ولا يُعدَّلان من هنا. التطبيق بلا مصادقة، فلا تشارك الرابط.
        </p>
      </div>
      {!s ? (
        <p className="rounded-lg border border-dashed border-line p-6 text-sm text-down">تعذّر تحميل الإعدادات (تحقق من اتصال قاعدة البيانات).</p>
      ) : (
        <SettingsForm initial={{
          minQuoteVolume: s.minQuoteVolume, minRr: s.minRr, minConfidenceAlert: s.minConfidenceAlert, dailyAiCap: s.dailyAiCap,
          signalExpiryDays: s.signalExpiryDays, cooldownMinutes: s.cooldownMinutes, moversIntervalMinutes: s.moversIntervalMinutes,
          telegramEnabled: s.telegramEnabled, alertsEnabled: s.alertsEnabled,
          scanTopN: s.scanTopN, scanConcurrency: s.scanConcurrency,
          freeModeEnabled: s.freeModeEnabled, prefilterLevel: s.prefilterLevel, freeDailyAiCap: s.freeDailyAiCap, freeChartBars: s.freeChartBars,
          freeDefaultRecheckCandles: s.freeDefaultRecheckCandles, freeMaxRecheckCandles: s.freeMaxRecheckCandles,
          moversAiReview: s.moversAiReview,
          fillModel: s.fillModel, feePct: s.feePct, slippagePct: s.slippagePct,
        }} />
      )}
    </section>
  );
}
