import { useMemo, useState } from 'react';
import { AlertTriangle, Download, FileSpreadsheet, FileText, LoaderCircle, RotateCcw } from 'lucide-react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { getExportReportUrl, getGetAnalyticsQueryKey, useGetAnalytics } from '@workspace/api-client-react';
import type { Analytics, GetAnalyticsParams, LogLevel } from '@workspace/api-client-react';

const levelOrder: LogLevel[] = ['critical', 'error', 'warning', 'info', 'debug', 'unknown'];
const levelNames: Record<LogLevel, string> = {
  critical: 'Критический', error: 'Ошибка', warning: 'Предупреждение', info: 'Информация', debug: 'Отладка', unknown: 'Неизвестно',
};
const num = (v: number) => new Intl.NumberFormat('ru-RU').format(v);
const utcFmt = (iso: string, withTime: boolean) => new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
}).format(new Date(iso));
const localFmt = (iso: string) => new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'medium' }).format(new Date(iso));
const errText = (e: unknown) => {
  if (e && typeof e === 'object') {
    const data = (e as { data?: { error?: string } }).data;
    if (data?.error) return data.error;
  }
  return e instanceof Error ? e.message : 'Не удалось выполнить запрос';
};

type Filters = { from: string; to: string; level: string; source: string; search: string };
const empty: Filters = { from: '', to: '', level: '', source: '', search: '' };
const validDate = (value: string) => !value || Number.isFinite(new Date(value).getTime());

function toParams(f: Filters): GetAnalyticsParams {
  return {
    ...(f.from && validDate(f.from) ? { from: new Date(f.from).toISOString() } : {}),
    ...(f.to && validDate(f.to) ? { to: new Date(f.to).toISOString() } : {}),
    ...(f.level ? { level: f.level as LogLevel } : {}),
    ...(f.source.trim() ? { source: f.source.trim() } : {}),
    ...(f.search.trim() ? { search: f.search.trim() } : {}),
  };
}

function describePeriod(f: Filters) {
  if (!validDate(f.from) || !validDate(f.to)) return 'исправьте дату периода';
  if (!f.from && !f.to) return 'весь период';
  return `${f.from ? `с ${localFmt(new Date(f.from).toISOString())}` : 'с начала'} ${f.to ? `по ${localFmt(new Date(f.to).toISOString())}` : 'по настоящее время'}`;
}

function ChartTooltip({ active, payload, label, unit, labelFormat }: { active?: boolean; payload?: { value?: number | string }[]; label?: string | number; unit: string; labelFormat?: (l: string | number) => string }) {
  if (!active || !payload?.length || label === undefined) return null;
  const value = Number(payload[0]?.value ?? 0);
  return <div className="chart-tooltip"><div>{labelFormat ? labelFormat(label) : String(label)}</div><b>{num(value)} {unit}</b></div>;
}

export default function AnalyticsPage() {
  const [filters, setFilters] = useState<Filters>(empty);
  const [busy, setBusy] = useState<'' | 'csv' | 'html'>('');
  const [exportError, setExportError] = useState('');
  const [exportDone, setExportDone] = useState('');
  const invalidDates = !validDate(filters.from) || !validDate(filters.to);
  const invalidRange = invalidDates || (!!filters.from && !!filters.to && new Date(filters.from) > new Date(filters.to));
  const params = useMemo(() => toParams(filters), [filters]);
  const analytics = useGetAnalytics(params, { query: { enabled: !invalidRange, queryKey: getGetAnalyticsQueryKey(params), staleTime: 30_000 } });
  const set = (k: keyof Filters) => (v: string) => {
    setFilters((c) => ({ ...c, [k]: v }));
    setExportDone(''); setExportError('');
  };
  const reset = () => {
    setFilters(empty); setExportDone(''); setExportError('');
  };
  const dirty = Object.values(filters).some(Boolean);

  const download = async (format: 'csv' | 'html') => {
    if (invalidRange || busy) return;
    setBusy(format); setExportError(''); setExportDone('');
    try {
      const res = await fetch(getExportReportUrl({ ...params, format }), { credentials: 'same-origin' });
      if (!res.ok) {
        let message = `Ошибка ${res.status}`;
        try { const body = await res.json() as { error?: string }; if (body.error) message = body.error; } catch { /* non-JSON body */ }
        throw new Error(message);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') ?? '';
      const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const name = match ? decodeURIComponent(match[1]) : `log-report-${stamp}.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportDone(`Файл подготовлен к скачиванию: ${name}`);
    } catch (e) {
      setExportError(errText(e));
    } finally {
      setBusy('');
    }
  };

  return <>
    <section className="panel report-filters" data-testid="analytics-filters">
      <div className="report-filter-grid">
        <label className="form-field"><span>Начало периода <small>местное время</small></span><input className="field" type="datetime-local" value={filters.from} onChange={(e) => set('from')(e.target.value)} aria-invalid={invalidRange} data-testid="input-analytics-from" /></label>
        <label className="form-field"><span>Конец периода <small>местное время</small></span><input className="field" type="datetime-local" value={filters.to} onChange={(e) => set('to')(e.target.value)} aria-invalid={invalidRange} data-testid="input-analytics-to" /></label>
        <label className="form-field"><span>Уровень</span><select className="field" value={filters.level} onChange={(e) => set('level')(e.target.value)} data-testid="select-analytics-level"><option value="">Все уровни</option>{levelOrder.map((l) => <option key={l} value={l}>{levelNames[l]}</option>)}</select></label>
        <label className="form-field"><span>Источник содержит</span><input className="field" maxLength={500} value={filters.source} onChange={(e) => set('source')(e.target.value)} placeholder="например, nginx" data-testid="input-analytics-source" /></label>
        <label className="form-field"><span>Текст содержит</span><input className="field" maxLength={1000} value={filters.search} onChange={(e) => set('search')(e.target.value)} placeholder="например, timeout" data-testid="input-analytics-search" /></label>
      </div>
      {invalidRange && <div className="form-error" role="alert" style={{ marginTop: 12 }} data-testid="text-analytics-range-error">{invalidDates ? 'Указана некорректная дата.' : 'Начало периода позже его конца.'} Исправьте даты, чтобы построить отчёт.</div>}
      <div className="report-actions">
        <button className="btn btn-quiet" onClick={reset} disabled={!dirty} data-testid="button-analytics-reset"><RotateCcw size={16} /> Сбросить фильтры</button>
        <span className="report-hint">Отчёт: {describePeriod(filters)}</span>
        <span className="spacer" />
        <button className="btn btn-quiet" onClick={() => void download('csv')} disabled={invalidRange || !!busy} data-testid="button-export-csv">{busy === 'csv' ? <LoaderCircle size={16} className="spin" /> : <FileSpreadsheet size={16} />}События CSV</button>
        <button className="btn btn-primary" onClick={() => void download('html')} disabled={invalidRange || !!busy} data-testid="button-export-html">{busy === 'html' ? <LoaderCircle size={16} className="spin" /> : <FileText size={16} />}Отчёт HTML</button>
      </div>
    </section>
    {exportError && <div className="notice error" role="alert" data-testid="notice-export-error"><AlertTriangle size={16} /><span>Экспорт не выполнен: {exportError}</span></div>}
    {exportDone && <div className="notice" role="status" data-testid="notice-export-done"><Download size={16} /><span>{exportDone}</span></div>}

    {invalidRange ? null : analytics.isLoading ? <div className="panel" style={{ padding: '0 20px' }} data-testid="state-loading"><div className="state-box"><div className="skeleton-line wide" /><div className="skeleton-line" /><div className="skeleton-line wide" /><span>Собираем агрегаты по всем подходящим событиям</span></div></div>
      : analytics.error ? <div className="panel state-box state-error" data-testid="state-error"><AlertTriangle size={22} /><b>Не удалось построить аналитику</b><span>{errText(analytics.error)}</span><button className="btn btn-quiet" onClick={() => analytics.refetch()} data-testid="button-retry-analytics">Повторить</button></div>
      : analytics.data ? <Report data={analytics.data} filters={filters} refreshing={analytics.isFetching} /> : null}
  </>;
}

function Report({ data, filters, refreshing }: { data: Analytics; filters: Filters; refreshing: boolean }) {
  const { stats } = data;
  const hourly = data.granularity === 'hour';
  const days = data.bucketDays || 1;
  const unitWord = hourly ? 'час' : days === 1 ? 'сутки' : `${days} дн.`;
  const bucketText = hourly ? 'по часам, UTC' : days === 1 ? 'по дням, UTC' : `интервалы по ${days} дн., UTC`;
  const severity = levelOrder.map((l) => ({ key: l, name: levelNames[l], count: stats[l] }));
  const timeline = data.timeline.map((b) => ({ t: new Date(b.timestamp).getTime(), iso: b.timestamp, count: b.count }));
  const sources = data.sources;
  const peak = timeline.reduce<{ iso: string; count: number } | null>((m, b) => (!m || b.count > m.count ? b : m), null);
  const severe = stats.critical + stats.error;
  const tickTime = (v: number) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: '2-digit', month: '2-digit', ...(hourly ? { hour: '2-digit', minute: '2-digit' } : {}) }).format(new Date(v));
  const srcAxisWidth = Math.min(160, Math.max(90, ...sources.map((s) => s.name.length * 8.2)));

  if (stats.total === 0) return <div className="panel empty-state" data-testid="empty-analytics"><div className="empty-symbol"><FileText size={22} /></div><b>Нет событий для отчёта</b><span>По выбранным условиям ({describePeriod(filters)}) событий не найдено. Расширьте период или сбросьте фильтры.</span></div>;

  return <div aria-busy={refreshing}>
    <section className="report-summary" data-testid="analytics-summary">
      <div><span>Событий в отчёте</span><strong data-testid="text-analytics-total">{num(stats.total)}</strong></div>
      <div><span>Критические и ошибки</span><strong>{num(severe)} <small style={{ fontSize: 15 }}>({(severe / stats.total * 100).toFixed(1).replace('.', ',')}%)</small></strong></div>
      <div><span>Различных источников</span><strong data-testid="text-analytics-sources">{num(data.sourceTotal)}</strong></div>
      <div><span>Пик за {unitWord} (UTC)</span><strong className="small">{peak ? <>{num(peak.count)} событий<br />{utcFmt(peak.iso, hourly)}</> : '—'}</strong></div>
    </section>

    <div className="chart-grid">
      <section className="panel chart-panel" data-testid="chart-severity">
        <h2>События по уровню важности</h2>
        <p className="chart-sub">Количество событий каждого уровня, шт. Период: {describePeriod(filters)}.</p>
        <div style={{ height: 300 }} role="img" aria-label={`Столбчатая диаграмма: ${severity.map((s) => `${s.name} ${s.count}`).join(', ')}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={severity} margin={{ top: 16, right: 8, left: 0, bottom: 8 }}>
              <CartesianGrid vertical={false} stroke="#e1e1dc" />
              <XAxis dataKey="name" type="category" interval={0} tick={{ fontSize: 12, fill: '#0e0e0e' }} angle={-20} textAnchor="end" height={62} />
              <YAxis type="number" domain={[0, 'auto']} allowDecimals={false} tick={{ fontSize: 13, fill: '#0e0e0e' }} tickFormatter={(v: number) => num(v)} width={56} label={{ value: 'событий, шт.', angle: -90, position: 'insideLeft', fontSize: 13, fill: '#2b2b2b', dy: 40 }} />
              <Tooltip cursor={{ fill: '#0e0e0e0d' }} content={<ChartTooltip unit="событий" />} />
              <Bar dataKey="count" fill="#154C75" isAnimationActive={false} label={{ position: 'top', fontSize: 13, fill: '#0e0e0e', formatter: (v: number) => num(v) }} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <DataTable caption="Таблица: уровни" head={['Уровень', 'Событий', 'Доля']} rows={severity.map((s) => [s.name, num(s.count), `${(stats.total ? s.count / stats.total * 100 : 0).toFixed(1).replace('.', ',')}%`])} />
      </section>

      <section className="panel chart-panel" data-testid="chart-sources">
        <h2>Источники с наибольшим числом событий</h2>
        <p className="chart-sub">Рейтинг по количеству событий, шт. Показаны {sources.length} из {num(data.sourceTotal)} источников{data.sourceTotal > sources.length ? ' (топ-10)' : ''}.</p>
        {sources.length ? <div style={{ height: Math.max(220, sources.length * 34 + 40) }} role="img" aria-label={`Горизонтальная диаграмма источников: ${sources.map((s) => `${s.name} ${s.count}`).join(', ')}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={sources} layout="vertical" margin={{ top: 4, right: 56, left: 4, bottom: 18 }}>
              <CartesianGrid horizontal={false} stroke="#e1e1dc" />
              <XAxis type="number" domain={[0, 'auto']} allowDecimals={false} tick={{ fontSize: 13, fill: '#0e0e0e' }} tickFormatter={(v: number) => num(v)} label={{ value: 'событий, шт.', position: 'insideBottom', offset: -10, fontSize: 13, fill: '#2b2b2b' }} />
              <YAxis type="category" dataKey="name" width={srcAxisWidth} interval={0} tick={{ fontSize: 13, fill: '#0e0e0e' }} tickFormatter={(v: string) => (v.length > 30 ? `${v.slice(0, 29)}…` : v || '(без источника)')} />
              <Tooltip cursor={{ fill: '#0e0e0e0d' }} content={<ChartTooltip unit="событий" />} />
              <Bar dataKey="count" fill="#154C75" isAnimationActive={false} label={{ position: 'right', fontSize: 13, fill: '#0e0e0e', formatter: (v: number) => num(v) }} />
            </BarChart>
          </ResponsiveContainer>
        </div> : <p className="chart-sub">У подходящих событий нет источников.</p>}
        <p className="chart-foot">Длинные имена сокращены на оси; полные названия — в подсказке и таблице.</p>
        <DataTable caption="Таблица: источники" head={['Источник', 'Событий']} rows={sources.map((s) => [s.name || '(без источника)', num(s.count)])} />
      </section>

      <section className="panel chart-panel wide" data-testid="chart-timeline">
        <h2>Динамика событий во времени</h2>
        <p className="chart-sub">Число событий в интервале, шт. Группировка: {bucketText}{!hourly && days > 1 ? ' (диапазон очень длинный, поэтому интервалы укрупнены; все события учтены)' : ''}. Ось времени — UTC, интервалы пропорциональны реальному времени; пустые интервалы равны нулю.</p>
        <div style={{ height: 320 }} role="img" aria-label={`Линейный график: ${timeline.length} интервалов, пик ${peak ? peak.count : 0}`}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={timeline} margin={{ top: 12, right: 24, left: 0, bottom: 24 }}>
              <CartesianGrid vertical={false} stroke="#e1e1dc" />
              <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={tickTime} tick={{ fontSize: 13, fill: '#0e0e0e' }} minTickGap={28} label={{ value: hourly ? 'дата и час, UTC' : days === 1 ? 'дата, UTC' : `начало интервала ${days} дн., UTC`, position: 'insideBottom', offset: -14, fontSize: 13, fill: '#2b2b2b' }} />
              <YAxis type="number" domain={[0, 'auto']} allowDecimals={false} tick={{ fontSize: 13, fill: '#0e0e0e' }} tickFormatter={(v: number) => num(v)} width={56} label={{ value: `событий / ${unitWord}`, angle: -90, position: 'insideLeft', fontSize: 13, fill: '#2b2b2b', dy: 50 }} />
              <Tooltip content={<ChartTooltip unit="событий" labelFormat={(l) => `${utcFmt(new Date(Number(l)).toISOString(), hourly)} UTC`} />} />
              <Area type="linear" dataKey="count" stroke="#154C75" fill="#1F74AD" fillOpacity={1} strokeWidth={2.5} dot={timeline.length < 10 ? { r: 3, fill: '#154C75' } : false} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
        <p className="chart-foot">Интервалов: {num(timeline.length)} ({bucketText}) · Сформировано {localFmt(data.generatedAt)}</p>
        <DataTable caption="Таблица: динамика по интервалам" head={[hourly ? 'Час (UTC)' : days === 1 ? 'День (UTC)' : `Начало интервала ${days} дн. (UTC)`, 'Событий']} rows={timeline.map((b) => [utcFmt(b.iso, hourly), num(b.count)])} />
      </section>
    </div>
  </div>;
}

function DataTable({ caption, head, rows }: { caption: string; head: string[]; rows: string[][] }) {
  return <details className="chart-table"><summary>{caption} ({rows.length} строк)</summary><div className="table-scroll scrollbar"><table className="data-table"><thead><tr>{head.map((h, i) => <th key={h} className={i ? 'num' : ''}>{h}</th>)}</tr></thead><tbody>{rows.map((r, ri) => <tr key={ri}>{r.map((c, ci) => <td key={ci} className={ci ? 'num' : ''}>{c}</td>)}</tr>)}</tbody></table></div></details>;
}
