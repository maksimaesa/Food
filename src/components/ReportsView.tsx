import React, { useMemo, useRef, useState } from 'react';
import { Download, FileSpreadsheet, RotateCcw, Upload } from 'lucide-react';
import { exportWriteOffsToCsv } from '../lib/storage';
import { fetchCloudDatabase, getSyncRoomId, pushCloudDatabase } from '../lib/teamSync';
import { formatDateShortRu, formatQty, formatRub, roundMoney } from '../lib/utils';
import type { AppDatabase, WriteOff } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface ReportsViewProps {
  database: AppDatabase;
  onImportDatabase: (db: AppDatabase) => void;
  onResetDatabase: () => void;
}

type PeriodFilter = 'today' | '7d' | '30d' | 'all';

export const ReportsView: React.FC<ReportsViewProps> = ({
  database,
  onImportDatabase,
  onResetDatabase,
}) => {
  const [period, setPeriod] = useState<PeriodFilter>('30d');
  const [confirmReset, setConfirmReset] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filteredWriteOffs = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return database.writeOffs.filter((w) => {
      if (period === 'all') return true;
      const t = new Date(w.createdAt).getTime();
      if (period === 'today') return t >= startOfToday;
      const days = period === '7d' ? 7 : 30;
      return t >= startOfToday - (days - 1) * 86400000;
    });
  }, [database.writeOffs, period]);

  const metrics = useMemo(() => {
    const totalSpent = roundMoney(filteredWriteOffs.reduce((sum, w) => sum + w.totalAmount, 0));
    const totalStaffMeals = filteredWriteOffs.reduce((sum, w) => sum + (w.staffCount || 0), 0);
    const avgPerPerson = totalStaffMeals > 0 ? roundMoney(totalSpent / totalStaffMeals) : 0;

    const byDayMap = new Map<string, number>();
    const byCategoryMap = new Map<string, number>();
    const byProductMap = new Map<string, { name: string; unit: string; qty: number; sum: number }>();

    for (const doc of filteredWriteOffs) {
      byDayMap.set(doc.dateKey, roundMoney((byDayMap.get(doc.dateKey) ?? 0) + doc.totalAmount));
      for (const item of doc.items) {
        byCategoryMap.set(item.category, roundMoney((byCategoryMap.get(item.category) ?? 0) + item.total));
        const key = `${item.productName}__${item.unit}`;
        const prev = byProductMap.get(key) ?? { name: item.productName, unit: item.unit, qty: 0, sum: 0 };
        prev.qty += item.quantity;
        prev.sum = roundMoney(prev.sum + item.total);
        byProductMap.set(key, prev);
      }
    }

    const dailySeries = Array.from(byDayMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-10)
      .map(([dateKey, amount]) => ({ dateKey, amount }));

    const categoryBreakdown = Array.from(byCategoryMap.entries())
      .map(([category, amount]) => ({
        category,
        amount,
        share: totalSpent > 0 ? Math.round((amount / totalSpent) * 100) : 0,
      }))
      .sort((a, b) => b.amount - a.amount);

    const topProducts = Array.from(byProductMap.values())
      .sort((a, b) => b.sum - a.sum)
      .slice(0, 6);

    const maxDaily = dailySeries.reduce((m, d) => Math.max(m, d.amount), 0);

    return {
      totalSpent,
      docsCount: filteredWriteOffs.length,
      totalStaffMeals,
      avgPerPerson,
      dailySeries,
      maxDaily,
      categoryBreakdown,
      topProducts,
    };
  }, [filteredWriteOffs]);

  const handleDownloadCsv = () => {
    const target: WriteOff[] = filteredWriteOffs;
    if (target.length === 0) {
      setFeedback({ type: 'err', text: 'За выбранный период нет списаний для экспорта.' });
      return;
    }
    const csv = exportWriteOffsToCsv(target);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `spisaniya-pitanie-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setFeedback({ type: 'ok', text: 'Таблица CSV сохранена на устройство.' });
  };

  const handleDownloadBackup = () => {
    const json = JSON.stringify(database, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `staff-kitchen-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setFeedback({ type: 'ok', text: 'Резервная копия JSON скачана.' });
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<AppDatabase>;
      if (!parsed || !Array.isArray(parsed.products) || !Array.isArray(parsed.writeOffs)) {
        setFeedback({ type: 'err', text: 'Файл не похож на резервную копию ОАО СмоRRик кухня.' });
        return;
      }
      onImportDatabase({
        version: parsed.version ?? 1,
        products: parsed.products,
        writeOffs: parsed.writeOffs,
        requests: Array.isArray(parsed.requests) ? parsed.requests : [],
        ocrLogs: Array.isArray(parsed.ocrLogs) ? parsed.ocrLogs : [],
        users: Array.isArray(parsed.users) ? parsed.users : [],
      });
      setFeedback({ type: 'ok', text: `Восстановлено позиций: ${parsed.products.length}, списаний: ${parsed.writeOffs.length}.` });
    } catch {
      setFeedback({ type: 'err', text: 'Ошибка чтения JSON-файла.' });
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">Отчёт по затратам</h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Аналитика питания персонала, выгрузка в Excel и локальное хранилище
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 self-start sm:self-auto">
          {(
            [
              ['today', 'Сегодня'],
              ['7d', '7 дней'],
              ['30d', '30 дней'],
              ['all', 'Всё время'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setPeriod(id)}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                period === id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* 4-column KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="text-xs font-medium text-slate-500">Затраты за период</div>
          <div className="mt-1.5 font-num text-xl sm:text-2xl font-bold text-slate-900">
            {formatRub(metrics.totalSpent)}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="text-xs font-medium text-slate-500">Проведено списаний</div>
          <div className="mt-1.5 font-num text-xl sm:text-2xl font-bold text-slate-900">
            {metrics.docsCount}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="text-xs font-medium text-slate-500">Порций (чел.-смен)</div>
          <div className="mt-1.5 font-num text-xl sm:text-2xl font-bold text-slate-900">
            {metrics.totalStaffMeals}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4">
          <div className="text-xs font-medium text-slate-500">Среднее на 1 чел.</div>
          <div className="mt-1.5 font-num text-xl sm:text-2xl font-bold text-teal-700">
            {formatRub(metrics.avgPerPerson)}
          </div>
        </div>
      </div>

      {/* Charts & Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5">
          <h2 className="text-sm font-bold text-slate-900">Расходы по дням</h2>
          {metrics.dailySeries.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              За выбранный период списаний пока нет. Проведите первое списание на вкладке «Списание».
            </div>
          ) : (
            <div className="mt-4 space-y-2.5">
              {metrics.dailySeries.map((day) => {
                const pct = metrics.maxDaily > 0 ? Math.max(6, Math.round((day.amount / metrics.maxDaily) * 100)) : 0;
                return (
                  <div key={day.dateKey} className="grid grid-cols-[74px_1fr_88px] items-center gap-3 text-xs">
                    <span className="text-slate-600 font-medium truncate">{formatDateShortRu(day.dateKey)}</span>
                    <div className="h-3 rounded-md bg-slate-100 overflow-hidden">
                      <div
                        className="h-full rounded-md bg-teal-700 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="font-num font-semibold text-slate-900 text-right">{formatRub(day.amount)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5">
          <h2 className="text-sm font-bold text-slate-900">По категориям</h2>
          {metrics.categoryBreakdown.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">Нет данных по категориям.</div>
          ) : (
            <div className="mt-4 space-y-3">
              {metrics.categoryBreakdown.map((cat) => (
                <div key={cat.category} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700">{cat.category}</span>
                    <span className="font-num text-slate-900 font-semibold">
                      {formatRub(cat.amount)} · {cat.share}%
                    </span>
                  </div>
                  <div className="h-2 rounded-md bg-slate-100 overflow-hidden">
                    <div className="h-full rounded-md bg-slate-800" style={{ width: `${cat.share}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Top Products */}
      {metrics.topProducts.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5">
          <h2 className="text-sm font-bold text-slate-900 mb-3">Основные затраты по продуктам</h2>
          <div className="divide-y divide-slate-100">
            {metrics.topProducts.map((p, idx) => (
              <div key={idx} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <div className="font-medium text-slate-900 truncate">{p.name}</div>
                  <div className="text-xs text-slate-500 font-num">
                    Расход: {formatQty(p.qty)} {p.unit}
                  </div>
                </div>
                <div className="font-num font-bold text-slate-900 shrink-0">{formatRub(p.sum)}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Local Storage, Team Sync & Backup */}
      <div className="bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 space-y-4">
        <div>
          <h2 className="text-sm font-bold text-slate-900">Онлайн-синхронизация команды</h2>
          <p className="text-xs text-slate-500 mt-1">
            Все новые продукты, цены из накладных и подтверждённые заявки автоматически появляются у всех сотрудников в реальном времени — обновлять страницу вручную не нужно.
          </p>
        </div>

        <div className="rounded-xl bg-teal-50/60 border border-teal-200 p-3.5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-teal-900 space-y-0.5">
              <div className="font-bold">Автоматический обмен данными включён</div>
              <div className="text-[11px] text-teal-800">
                Отправьте сотрудникам обычную ссылку на приложение — после регистрации их экран сразу подключится к вашей общей базе.
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const roomId = getSyncRoomId();
                  const inviteUrl =
                    roomId === 'smorrik-kitchen-irkutsk'
                      ? `${window.location.origin}${window.location.pathname}`
                      : `${window.location.origin}${window.location.pathname}?group=${encodeURIComponent(roomId)}`;
                  navigator.clipboard.writeText(inviteUrl).then(() => {
                    setFeedback({ type: 'ok', text: 'Ссылка для сотрудников скопирована! Просто отправьте её в мессенджер.' });
                  }).catch(() => {
                    setFeedback({ type: 'err', text: `Ссылка: ${inviteUrl}` });
                  });
                }}
                className="min-h-[40px] px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-xs font-semibold shadow-xs transition-colors cursor-pointer"
              >
                Скопировать ссылку для сотрудников
              </button>

              <button
                type="button"
                onClick={async () => {
                  const roomId = getSyncRoomId();
                  setFeedback({ type: 'ok', text: 'Синхронизация с сервером...' });
                  const success = await pushCloudDatabase(roomId, database);
                  const remote = await fetchCloudDatabase(roomId);
                  if (remote && Array.isArray(remote.products)) {
                    onImportDatabase(remote);
                    setFeedback({ type: 'ok', text: `База синхронизирована! Позиций: ${remote.products.length}, списаний: ${remote.writeOffs.length}.` });
                  } else if (success) {
                    setFeedback({ type: 'ok', text: 'Данные отправлены на сервер.' });
                  } else {
                    setFeedback({ type: 'err', text: 'Не удалось подключиться к серверу синхронизации.' });
                  }
                }}
                className="min-h-[40px] px-3.5 py-2 bg-white hover:bg-teal-100 text-teal-900 border border-teal-300 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
              >
                Принудительно обновить
              </button>
            </div>
          </div>
        </div>

        <div>
          <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">Локальное хранилище и бэкап</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            В базе на устройстве: {database.products.length} продуктов, {database.writeOffs.length} списаний, {database.ocrLogs.length} сканов.
          </p>
        </div>

        {feedback && (
          <div
            className={`rounded-xl px-3.5 py-2.5 text-xs font-medium border ${
              feedback.type === 'ok'
                ? 'bg-teal-50 border-teal-200 text-teal-900'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <button
            type="button"
            onClick={handleDownloadCsv}
            className="min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4 text-teal-700 shrink-0" />
            <span>Экспорт в CSV (Excel)</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadBackup}
            className="min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
          >
            <Download className="w-4 h-4 text-slate-700 shrink-0" />
            <span>Скачать копию JSON</span>
          </button>

          <a
            href="/api/download-source"
            download="smorrik-kitchen-source.zip"
            className="min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs sm:text-sm font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer"
          >
            <Download className="w-4 h-4 text-amber-700 shrink-0" />
            <span>Скачать весь код (.ZIP)</span>
          </a>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
          >
            <Upload className="w-4 h-4 text-slate-700 shrink-0" />
            <span>Загрузить копию JSON</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleImportJson}
            className="hidden"
          />
        </div>

        <PWAInstallButton variant="card" />

        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-slate-500">Сбросить локальную базу к начальному справочнику</span>
          {confirmReset ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onResetDatabase();
                  setConfirmReset(false);
                  setFeedback({ type: 'ok', text: 'База сброшена к начальному состоянию.' });
                }}
                className="min-h-[40px] px-3 rounded-lg bg-rose-600 text-xs font-semibold text-white hover:bg-rose-700 cursor-pointer"
              >
                Подтвердить сброс
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="min-h-[40px] px-3 rounded-lg bg-slate-100 text-xs font-semibold text-slate-700 hover:bg-slate-200 cursor-pointer"
              >
                Отмена
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Сбросить базу</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
