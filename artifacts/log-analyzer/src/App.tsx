import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { ClerkProvider, SignIn, SignUp, useAuth, useClerk, useUser } from '@clerk/react';
import { publishableKeyFromHost } from '@clerk/react/internal';
import { shadcn } from '@clerk/themes';
import { ruRU } from '@clerk/localizations';
import {
  Activity, AlertTriangle, BarChart3, Bell, Check, ChevronLeft, ChevronRight,
  Clock3, FileUp, Filter, Layers3, ListFilter, LoaderCircle, LogOut, Search,
  Send, Server, Settings2, ShieldAlert, Trash2, Upload, X,
} from 'lucide-react';
import {
  getGetAnalyticsQueryKey, getGetEventStatsQueryKey, getListEventsQueryKey, getListNotificationsQueryKey,
  getGetTelegramStatusQueryKey, getListRulesQueryKey, useCreateRule, useDeleteRule, useGetEventStats,
  useGetTelegramStatus, useSendTelegramTest,
  useHealthCheck, useListEvents, useListNotifications, useListRules,
  useUpdateRule, useUploadLog,
} from '../../../lib/api-client-react/src/generated/api';
import type { AlertRule, AlertRuleInput, Event, IngestionResult, Notification } from '../../../lib/api-client-react/src/generated/api.schemas';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import AnalyticsPage from '@/pages/analytics';
import { Redirect, Route, Switch, Link, useLocation, Router as WouterRouter } from 'wouter';

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1 } } });
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
const clerkPublishableKey = publishableKeyFromHost(
  window.location.hostname,
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
);
const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;

if (!clerkPublishableKey) {
  throw new Error('Missing VITE_CLERK_PUBLISHABLE_KEY');
}

const clerkAppearance = {
  theme: shadcn,
  cssLayerName: 'clerk',
  options: {
    logoPlacement: 'inside' as const,
    logoLinkUrl: basePath || '/',
    logoImageUrl: `${window.location.origin}${basePath}/logo.svg`,
  },
  variables: {
    colorPrimary: '#0e0e0e',
    colorForeground: '#0e0e0e',
    colorMutedForeground: '#3d3d3a',
    colorDanger: '#c4121f',
    colorBackground: '#fdfdfb',
    colorInput: '#fdfdfb',
    colorInputForeground: '#0e0e0e',
    colorNeutral: '#0e0e0e',
    fontFamily: "'IBM Plex Sans', system-ui, sans-serif",
    fontSize: '1rem',
    borderRadius: '0.375rem',
  },
  elements: {
    rootBox: 'w-full flex justify-center',
    cardBox: 'bg-[#fdfdfb] rounded-md w-[460px] max-w-full overflow-hidden border-2 border-[#0e0e0e] !shadow-none',
    card: '!shadow-none !border-0 !bg-transparent !rounded-none',
    footer: '!shadow-none !border-0 !bg-transparent !rounded-none',
    headerTitle: 'text-[#0e0e0e] font-bold text-2xl',
    headerSubtitle: 'text-[#2b2b2b] text-base',
    socialButtonsBlockButton: 'border-[#0e0e0e] border-[1.5px]',
    socialButtonsBlockButtonText: 'text-[#0e0e0e] font-semibold text-[15px]',
    formFieldLabel: 'text-[#0e0e0e] font-semibold text-[15px]',
    formFieldInput: 'bg-[#fdfdfb] text-[#0e0e0e] border-[#9a9a94] text-[15px] h-11',
    formButtonPrimary: 'bg-[#0e0e0e] hover:bg-[#1238c9] text-[#fdfdfb] text-[15px] h-11 font-semibold',
    footerActionLink: 'text-[#1238c9] font-semibold text-[15px]',
    footerActionText: 'text-[#2b2b2b] text-[15px]',
    dividerText: 'text-[#2b2b2b] text-sm',
    dividerLine: 'bg-[#d6d6d0]',
    identityPreviewEditButton: 'text-[#1238c9]',
    formFieldSuccessText: 'text-[#0b7a3e]',
    alertText: 'text-[#0e0e0e]',
    alert: 'border-[#c4121f]',
    otpCodeFieldInput: 'border-[#0e0e0e] text-[#0e0e0e]',
    logoBox: 'h-11',
    logoImage: 'h-11 w-11',
  },
};

// The two-column account dialog must not inherit the narrow sign-in card.
const accountProfileAppearance = {
  elements: {
    rootBox: 'account-profile-root',
    cardBox: 'account-profile-card',
  },
};

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath) ? path.slice(basePath.length) || '/' : path;
}

const levelNames: Record<string, string> = {
  critical: 'Критический', error: 'Ошибка', warning: 'Предупреждение',
  info: 'Информация', debug: 'Отладка', unknown: 'Неизвестно',
};
const levels = ['critical', 'error', 'warning', 'info', 'debug', 'unknown'] as const;
const dateTime = (value?: string | null) => value
  ? new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'medium' }).format(new Date(value))
  : '—';
const compactNumber = (value = 0) => new Intl.NumberFormat('ru-RU').format(value);
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Не удалось выполнить запрос';

function Notice({ children, tone = 'success', onClose }: { children: ReactNode; tone?: 'success' | 'error'; onClose?: () => void }) {
  return <div className={`notice ${tone}`} role="status" data-testid={`notice-${tone}`}>
    {tone === 'success' ? <Check size={16} /> : <AlertTriangle size={16} />}
    <span>{children}</span>{onClose && <button className="icon-button" onClick={onClose} aria-label="Закрыть" data-testid="button-dismiss-notice"><X size={15} /></button>}
  </div>;
}

function QueryState({ loading, error, retry, label = 'Загружаем данные' }: { loading: boolean; error?: unknown; retry?: () => void; label?: string }) {
  if (loading) return <div className="state-box" data-testid="state-loading"><div className="skeleton-line wide" /><div className="skeleton-line" /><span>{label}</span></div>;
  if (error) return <div className="state-box state-error" data-testid="state-error"><AlertTriangle size={20} /><b>Не удалось загрузить данные</b><span>{errorText(error)}</span>{retry && <button className="btn btn-quiet" onClick={retry} data-testid="button-retry">Повторить</button>}</div>;
  return null;
}

function AppShell({ children, title, eyebrow }: { children: ReactNode; title: string; eyebrow: string }) {
  const [path] = useLocation();
  const health = useHealthCheck();
  const { user } = useUser();
  const { signOut, openUserProfile } = useClerk();
  const displayName = user?.fullName?.trim() || 'Укажите ФИО';
  const navigation = [
    { href: '/dashboard', label: 'Обзор событий', icon: Layers3, test: 'link-dashboard' },
    { href: '/rules', label: 'Правила оповещений', icon: ShieldAlert, test: 'link-rules' },
    { href: '/analytics', label: 'Аналитика и отчёты', icon: BarChart3, test: 'link-analytics' },
    { href: '/notifications', label: 'История доставок', icon: Bell, test: 'link-notifications' },
  ];
  return <div className="app-shell md:flex">
    <aside className="sidebar md:sticky md:top-0 md:h-screen md:w-[248px] md:shrink-0 md:flex md:flex-col">
      <div className="brand">
        <div className="brand-mark"><Activity size={18} strokeWidth={2.5} /></div>
        <div><strong>Анализатор логов</strong><small>локальная консоль</small></div>
      </div>
      <div className="workspace-label">Разделы</div>
      <nav className="sidebar-nav">
        {navigation.map(({ href, label, icon: Icon, test }) => <Link href={href} key={href} className={`sidebar-link ${path === href ? 'active' : ''}`} data-testid={test}><Icon size={17} /><span>{label}</span>{path === href && <span className="nav-current" />}</Link>)}
      </nav>
      <div className="sidebar-bottom">
        <div className="health-card">
          <span className={`health-dot ${health.data?.status === 'ok' ? 'online' : health.isError ? 'offline' : ''}`} />
          <div><b>{health.isLoading ? 'Проверяем сервис' : health.data?.status === 'ok' ? 'Сервис активен' : health.isError ? 'Нет связи с API' : 'Сервис готов'}</b><small>состояние анализатора</small></div>
          <button className="health-refresh" title="Обновить статус" onClick={() => health.refetch()} data-testid="button-refresh-health"><Activity size={14} /></button>
        </div>
        <div className="sidebar-note"><Server size={15} /><span>Файлы обрабатываются локально</span></div>
      </div>
    </aside>
    <main className="content flex-1">
      <header className="topbar">
        <button type="button" className="user-profile-button" onClick={() => openUserProfile({ appearance: accountProfileAppearance })} aria-label={`Настройки профиля: ${displayName}`} data-testid="button-user-profile">
          <Settings2 size={17} aria-hidden="true" /><span data-testid="text-user-full-name">{displayName}</span>
        </button>
        <div className="topbar-right"><span className="mono date-now">{new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium' }).format(new Date())}</span><button className="signout-button" onClick={() => void signOut({ redirectUrl: basePath || '/' })} data-testid="button-sign-out"><LogOut size={15} /> Выйти</button></div>
      </header>
      <div className="page-wrap">
        <div className="page-heading"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1></div><div className="header-status"><span className="green-pulse" /> Локально</div></div>
        {children}
        <footer className="page-footer"><span>Анализатор логов<span className="footer-sep">·</span>локальный режим</span><span>Telegram отправляет уведомления только после настройки и только по сработавшим правилам</span></footer>
      </div>
    </main>
  </div>;
}

function Dashboard() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [level, setLevel] = useState('');
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [uploadResult, setUploadResult] = useState<IngestionResult | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [expanded, setExpanded] = useState<number | null>(null);
  const params = useMemo(() => ({
    page, pageSize: 25, ...(level ? { level: level as typeof levels[number] } : {}),
    ...(source.trim() ? { source: source.trim() } : {}), ...(search.trim() ? { search: search.trim() } : {}),
    ...(from ? { from: new Date(from).toISOString() } : {}), ...(to ? { to: new Date(to).toISOString() } : {}),
  }), [page, level, source, search, from, to]);
  const statsParams = useMemo(() => ({
    ...(from ? { from: new Date(from).toISOString() } : {}), ...(to ? { to: new Date(to).toISOString() } : {}),
  }), [from, to]);
  const events = useListEvents(params);
  const stats = useGetEventStats(statsParams);
  const upload = useUploadLog();
  const invalidateData = () => {
    queryClient.invalidateQueries({ queryKey: getListEventsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetEventStatsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetAnalyticsQueryKey() });
  };
  const handleUpload = (file?: File) => {
    if (!file) return;
    setUploadError(''); setUploadResult(null);
    upload.mutate({ data: file, params: { fileName: file.name } }, {
      onSuccess: (result) => { setUploadResult(result); invalidateData(); },
      onError: (error) => setUploadError(errorText(error)),
    });
  };
  const totalPages = Math.max(1, Math.ceil((events.data?.total ?? 0) / (events.data?.pageSize ?? 25)));
  const statRows = stats.data ? [
    ['Критические', stats.data.critical, 'critical'], ['Ошибки', stats.data.error, 'error'],
    ['Предупреждения', stats.data.warning, 'warning'], ['Информация', stats.data.info, 'info'],
    ['Отладка', stats.data.debug, 'debug'], ['Неизвестно', stats.data.unknown, 'unknown'],
  ] as const : [];
  const setFilter = (setter: (v: string) => void) => (value: string) => { setter(value); setPage(1); };
  return <AppShell title="Обзор событий" eyebrow="Раздел 1 · события">
    <section className="overview-strip">
      <div className="overview-total"><div className="stat-label">Всего событий</div><div className="total-value" data-testid="text-total-events">{stats.isLoading ? '—' : compactNumber(stats.data?.total)}</div><div className="overview-meta"><Activity size={13} /> <span>в текущем наборе логов</span></div></div>
      <div className="overview-breakdown">
        <div className="breakdown-heading"><span>Распределение по уровню</span><span className="mono">{stats.data?.total ? `${compactNumber(stats.data.total)} записей` : 'нет данных'}</span></div>
        <QueryState loading={stats.isLoading} error={stats.error} retry={() => stats.refetch()} label="Считаем события" />
        {!stats.isLoading && !stats.error && <div className="level-bars">{statRows.map(([name, value, key]) => <div className="level-bar-row" key={key}><span className={`severity severity-${key}`}>{name}</span><div className="bar-track"><div className={`bar-fill bar-${key}`} style={{ width: `${stats.data?.total ? Math.max(value ? 2 : 0, value / stats.data.total * 100) : 0}%` }} /></div><span className="bar-count mono">{compactNumber(value)}</span></div>)}</div>}
      </div>
      <div className="latest-box"><div className="stat-label">Последнее событие</div><Clock3 size={18} /><strong data-testid="text-latest-event">{dateTime(stats.data?.latestAt)}</strong><small>по времени журнала</small></div>
    </section>

    <section className="upload-panel panel">
      <div className="upload-icon"><FileUp size={21} /></div>
      <div className="upload-copy"><h2>Добавить журнал</h2><p>Загрузите .log, .txt или экспорт сервера для разбора событий.</p></div>
      <label className={`btn btn-primary upload-button ${upload.isPending ? 'disabled' : ''}`} data-testid="button-upload-log">
        {upload.isPending ? <LoaderCircle size={16} className="spin" /> : <Upload size={16} />}{upload.isPending ? 'Разбираем файл' : 'Выбрать файл'}
        <input type="file" accept=".log,.txt,.out,.json,text/plain" className="sr-only" disabled={upload.isPending} data-testid="input-log-file" onChange={(event) => handleUpload(event.target.files?.[0])} />
      </label>
    </section>
    {uploadError && <Notice tone="error" onClose={() => setUploadError('')}>Ошибка загрузки: {uploadError}</Notice>}
    {uploadResult && <IngestionSummary result={uploadResult} onDismiss={() => setUploadResult(null)} />}

    <section className="panel events-panel">
      <div className="section-head"><div><div className="section-kicker">Поток данных</div><h2>События журнала</h2></div><div className="result-count mono" data-testid="text-event-result-count">{compactNumber(events.data?.total ?? 0)} результатов</div></div>
      <div className="filters" data-testid="event-filters">
        <div className="filter-search"><Search size={15} /><input value={search} onChange={(e) => setFilter(setSearch)(e.target.value)} placeholder="Поиск по тексту события" data-testid="input-filter-search" /></div>
        <div className="filter-control"><ListFilter size={14} /><select value={level} onChange={(e) => setFilter(setLevel)(e.target.value)} aria-label="Уровень события" data-testid="select-filter-level"><option value="">Все уровни</option>{levels.map((item) => <option value={item} key={item}>{levelNames[item]}</option>)}</select></div>
        <div className="filter-control"><Server size={14} /><input value={source} onChange={(e) => setFilter(setSource)(e.target.value)} placeholder="Источник" aria-label="Источник" data-testid="input-filter-source" /></div>
        <div className="filter-dates"><label>С <input type="datetime-local" value={from} onChange={(e) => setFilter(setFrom)(e.target.value)} aria-label="Дата с" data-testid="input-filter-from" /></label><label>По <input type="datetime-local" value={to} onChange={(e) => setFilter(setTo)(e.target.value)} aria-label="Дата по" data-testid="input-filter-to" /></label></div>
        {(search || level || source || from || to) && <button className="clear-filters" onClick={() => { setSearch(''); setLevel(''); setSource(''); setFrom(''); setTo(''); setPage(1); }} data-testid="button-clear-filters"><X size={14} /> Сбросить</button>}
      </div>
      <QueryState loading={events.isLoading} error={events.error} retry={() => events.refetch()} label="Читаем события" />
      {!events.isLoading && !events.error && <EventsTable events={events.data?.items ?? []} expanded={expanded} setExpanded={setExpanded} />}
      {!events.isLoading && !events.error && <div className="pagination">
        <span className="pagination-caption">Страница <b>{events.data?.page ?? page}</b> из <b>{totalPages}</b><span className="pagination-total"> · {compactNumber(events.data?.total ?? 0)} событий</span></span>
        <div className="pagination-actions"><button className="page-button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} aria-label="Предыдущая страница" data-testid="button-events-prev"><ChevronLeft size={16} /></button><button className="page-button" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} aria-label="Следующая страница" data-testid="button-events-next"><ChevronRight size={16} /></button></div>
      </div>}
    </section>
  </AppShell>;
}

function IngestionSummary({ result, onDismiss }: { result: IngestionResult; onDismiss: () => void }) {
  const hasIssues = result.errorCount > 0 || result.issues.length > 0;
  return <section className={`ingestion-summary ${hasIssues ? 'has-issues' : ''}`} data-testid="ingestion-summary">
    <div className="ingestion-top"><div className={`ingestion-mark ${hasIssues ? 'issue' : ''}`}>{hasIssues ? <AlertTriangle size={17} /> : <Check size={17} />}</div><div className="ingestion-title"><b>{hasIssues ? 'Файл обработан с замечаниями' : 'Файл успешно разобран'}</b><span className="mono">{result.fileName}</span></div><button className="icon-button" onClick={onDismiss} aria-label="Закрыть результат" data-testid="button-dismiss-ingestion"><X size={16} /></button></div>
    <div className="ingestion-metrics"><div><strong>{compactNumber(result.totalLines)}</strong><span>строк в файле</span></div><div><strong>{compactNumber(result.parsedCount)}</strong><span>событий найдено</span></div><div><strong className={result.errorCount ? 'text-danger' : ''}>{compactNumber(result.errorCount)}</strong><span>ошибок разбора</span></div><div><strong>{compactNumber(result.alertCount)}</strong><span>сработало правил</span></div></div>
    {!!result.issues.length && <details className="parse-issues" open><summary data-testid="text-parse-issues">Проблемные строки · {result.issues.length}</summary><div className="issues-list">{result.issues.slice(0, 8).map((issue, index) => <div key={`${issue.lineNumber}-${index}`}><span className="mono">строка {issue.lineNumber}</span><span>{issue.reason}</span></div>)}</div></details>}
  </section>;
}

function EventsTable({ events, expanded, setExpanded }: { events: Event[]; expanded: number | null; setExpanded: (id: number | null) => void }) {
  if (!events.length) return <div className="empty-state" data-testid="empty-events"><div className="empty-symbol"><Filter size={22} /></div><b>События не найдены</b><span>Измените фильтры или загрузите журнал, чтобы начать разбор.</span></div>;
  return <div className="table-scroll scrollbar"><table className="data-table events-table"><thead><tr><th>Время</th><th>Уровень</th><th>Источник</th><th>Сообщение</th><th>Файл / строка</th><th><span className="sr-only">Подробнее</span></th></tr></thead><tbody>{events.map((event) => <EventRow event={event} key={event.id} open={expanded === event.id} onToggle={() => setExpanded(expanded === event.id ? null : event.id)} />)}</tbody></table></div>;
}

function EventRow({ event, open, onToggle }: { event: Event; open: boolean; onToggle: () => void }) {
  return <>
    <tr className={`event-row ${open ? 'row-open' : ''}`} onClick={onToggle} data-testid={`row-event-${event.id}`}>
      <td className="mono timestamp-cell">{dateTime(event.timestamp)}</td><td><span className={`severity severity-${event.level}`}>{levelNames[event.level] ?? event.level}</span></td>
      <td className="source-cell" data-testid={`text-event-source-${event.id}`}>{event.source || '—'}</td><td className="message-cell" title={event.message} data-testid={`text-event-message-${event.id}`}>{event.message}</td><td className="file-cell mono">{event.fileName}<small>стр. {event.lineNumber}</small></td><td><button className="row-expand" aria-label="Подробности события" data-testid={`button-expand-event-${event.id}`}>{open ? '−' : '+'}</button></td>
    </tr>
    {open && <tr className="event-detail"><td colSpan={6}><div><span>Полный текст события</span><pre data-testid={`text-event-detail-${event.id}`}>{event.message}</pre></div></td></tr>}
  </>;
}

type RuleForm = { name: string; enabled: boolean; minLevel: typeof levels[number]; sourceContains: string; messageContains: string; threshold: number; windowSeconds: number; dedupeSeconds: number; priority: number };
const emptyRule: RuleForm = { name: '', enabled: true, minLevel: 'error', sourceContains: '', messageContains: '', threshold: 1, windowSeconds: 60, dedupeSeconds: 300, priority: 3 };

function RulesPage() {
  const queryClient = useQueryClient();
  const rules = useListRules();
  const create = useCreateRule();
  const update = useUpdateRule();
  const remove = useDeleteRule();
  const [form, setForm] = useState<RuleForm>(emptyRule);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const busy = create.isPending || update.isPending;
  const refresh = () => queryClient.invalidateQueries({ queryKey: getListRulesQueryKey() });
  const startEdit = (rule: AlertRule) => {
    setEditingId(rule.id); setForm({ name: rule.name, enabled: rule.enabled, minLevel: rule.minLevel, sourceContains: rule.sourceContains ?? '', messageContains: rule.messageContains ?? '', threshold: rule.threshold, windowSeconds: rule.windowSeconds, dedupeSeconds: rule.dedupeSeconds, priority: rule.priority }); setShowForm(true); setActionError('');
  };
  const openNew = () => { setEditingId(null); setForm(emptyRule); setShowForm(true); setActionError(''); };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setActionError('');
    const payload: AlertRuleInput = { ...form, name: form.name.trim(), sourceContains: form.sourceContains.trim() || null, messageContains: form.messageContains.trim() || null, threshold: Number(form.threshold), windowSeconds: Number(form.windowSeconds), dedupeSeconds: Number(form.dedupeSeconds), priority: Number(form.priority) };
    const callbacks = { onSuccess: () => { refresh(); setShowForm(false); setNotice(editingId ? 'Правило обновлено' : 'Новое правило добавлено'); }, onError: (error: unknown) => setActionError(errorText(error)) };
    if (editingId !== null) update.mutate({ id: editingId, data: payload }, callbacks);
    else create.mutate({ data: payload }, callbacks);
  };
  const toggleRule = (rule: AlertRule) => {
    update.mutate({ id: rule.id, data: { enabled: !rule.enabled } }, { onSuccess: () => { refresh(); setNotice(rule.enabled ? 'Правило приостановлено' : 'Правило включено'); }, onError: (error) => setActionError(errorText(error)) });
  };
  const deleteRule = (rule: AlertRule) => {
    if (!window.confirm(`Удалить правило «${rule.name}»?`)) return;
    remove.mutate({ id: rule.id }, { onSuccess: () => { refresh(); setNotice('Правило удалено'); }, onError: (error) => setActionError(errorText(error)) });
  };
  const field = (key: keyof RuleForm, value: string | number | boolean) => setForm((current) => ({ ...current, [key]: value }));
  return <AppShell title="Правила оповещений" eyebrow="Раздел 2 · снижение шума">
    <div className="rules-intro"><div><p>Определите, какие повторяющиеся события требуют внимания. Условия применяются локально при разборе.</p></div><button className="btn btn-primary" onClick={openNew} data-testid="button-create-rule"><span>+</span> Новое правило</button></div>
    {notice && <Notice onClose={() => setNotice('')}>{notice}</Notice>}
    {actionError && <Notice tone="error" onClose={() => setActionError('')}>{actionError}</Notice>}
    <section className="rule-summary-row"><div className="panel mini-summary"><div className="mini-icon"><ShieldAlert size={18} /></div><div><span>Всего правил</span><b data-testid="text-rule-total">{rules.data?.length ?? '—'}</b></div></div><div className="panel mini-summary"><div className="mini-icon mini-green"><Check size={18} /></div><div><span>Активные</span><b data-testid="text-rule-enabled">{rules.data?.filter((item) => item.enabled).length ?? '—'}</b></div></div><div className="panel mini-summary"><div className="mini-icon mini-amber"><Settings2 size={18} /></div><div><span>Подавление дублей</span><b>Включено</b></div></div></section>
    {showForm && <section className="panel rule-form-panel" data-testid="rule-form">
      <div className="section-head"><div><div className="section-kicker">{editingId ? 'Изменение конфигурации' : 'Новая конфигурация'}</div><h2>{editingId ? 'Редактирование правила' : 'Создать правило'}</h2></div><button className="icon-button" onClick={() => setShowForm(false)} aria-label="Закрыть форму" data-testid="button-close-rule-form"><X size={18} /></button></div>
      <form onSubmit={submit} className="rule-form">
        <label className="form-field form-wide"><span>Название правила</span><input className="field" required maxLength={100} value={form.name} onChange={(e) => field('name', e.target.value)} placeholder="Например, повторные ошибки авторизации" data-testid="input-rule-name" /></label>
        <label className="form-field"><span>Минимальный уровень</span><select className="field" value={form.minLevel} onChange={(e) => field('minLevel', e.target.value)} data-testid="select-rule-level">{levels.map((item) => <option value={item} key={item}>{levelNames[item]}</option>)}</select></label>
        <label className="form-field"><span>Приоритет <small>от 1 до 5</small></span><input className="field" type="number" min="1" max="5" value={form.priority} onChange={(e) => field('priority', e.target.value)} data-testid="input-rule-priority" /></label>
        <label className="form-field"><span>Источник содержит</span><input className="field" value={form.sourceContains} onChange={(e) => field('sourceContains', e.target.value)} placeholder="auth-service" data-testid="input-rule-source" /></label>
        <label className="form-field"><span>Текст содержит</span><input className="field" value={form.messageContains} onChange={(e) => field('messageContains', e.target.value)} placeholder="connection refused" data-testid="input-rule-message" /></label>
        <label className="form-field"><span>Порог событий</span><input className="field" type="number" min="1" max="100000" required value={form.threshold} onChange={(e) => field('threshold', e.target.value)} data-testid="input-rule-threshold" /></label>
        <label className="form-field"><span>Окно наблюдения <small>секунд</small></span><input className="field" type="number" min="1" max="604800" required value={form.windowSeconds} onChange={(e) => field('windowSeconds', e.target.value)} data-testid="input-rule-window" /></label>
        <label className="form-field"><span>Подавление повторов <small>секунд</small></span><input className="field" type="number" min="0" max="604800" required value={form.dedupeSeconds} onChange={(e) => field('dedupeSeconds', e.target.value)} data-testid="input-rule-dedupe" /></label>
        <label className="toggle-label"><input type="checkbox" checked={form.enabled} onChange={(e) => field('enabled', e.target.checked)} data-testid="checkbox-rule-enabled" /><span className="toggle-track" /><span>Правило активно сразу после сохранения</span></label>
        {actionError && <div className="form-error" data-testid="text-rule-error">{actionError}</div>}
        <div className="form-actions"><button type="button" className="btn btn-quiet" onClick={() => setShowForm(false)} data-testid="button-cancel-rule">Отмена</button><button className="btn btn-primary" disabled={busy} data-testid="button-save-rule">{busy && <LoaderCircle className="spin" size={15} />}{busy ? 'Сохраняем…' : editingId ? 'Сохранить изменения' : 'Создать правило'}</button></div>
      </form>
    </section>}
    <section className="panel rules-list-panel"><div className="section-head"><div><div className="section-kicker">Условия и действия</div><h2>Настроенные правила</h2></div><span className="result-count mono">{rules.data?.length ?? 0} правил</span></div>
      <QueryState loading={rules.isLoading} error={rules.error} retry={() => rules.refetch()} label="Загружаем правила" />
      {!rules.isLoading && !rules.error && (rules.data?.length ? <div className="rules-list">{rules.data.map((rule) => <RuleCard key={rule.id} rule={rule} onEdit={() => startEdit(rule)} onToggle={() => toggleRule(rule)} onDelete={() => deleteRule(rule)} pending={update.isPending || remove.isPending} />)}</div> : <div className="empty-state" data-testid="empty-rules"><div className="empty-symbol"><ShieldAlert size={22} /></div><b>Пока нет правил</b><span>Добавьте первое правило, чтобы отслеживать важные события и подавлять повторы.</span><button className="btn btn-primary" onClick={openNew} data-testid="button-create-first-rule">Создать правило</button></div>)}
    </section>
  </AppShell>;
}

function RuleCard({ rule, onEdit, onToggle, onDelete, pending }: { rule: AlertRule; onEdit: () => void; onToggle: () => void; onDelete: () => void; pending: boolean }) {
  return <article className={`rule-card ${rule.enabled ? '' : 'rule-disabled'}`} data-testid={`card-rule-${rule.id}`}>
    <div className="rule-indicator"><span className={rule.enabled ? 'rule-dot active' : 'rule-dot'} /></div>
    <div className="rule-main"><div className="rule-title-row"><h3 data-testid={`text-rule-name-${rule.id}`}>{rule.name}</h3><span className={`priority priority-${rule.priority}`}>P{rule.priority}</span><span className={`rule-state ${rule.enabled ? 'enabled' : ''}`} data-testid={`status-rule-${rule.id}`}>{rule.enabled ? 'Активно' : 'Отключено'}</span></div>
      <div className="rule-conditions"><span className={`severity severity-${rule.minLevel}`}>от {levelNames[rule.minLevel]?.toLowerCase()}</span>{rule.sourceContains && <span>источник: <b>{rule.sourceContains}</b></span>}{rule.messageContains && <span>текст: <b>{rule.messageContains}</b></span>}</div>
      <div className="rule-meta mono"><span>{rule.threshold} событий / {rule.windowSeconds} сек.</span><span>пауза {rule.dedupeSeconds} сек.</span></div>
    </div>
    <div className="rule-actions"><button className={`switch ${rule.enabled ? 'on' : ''}`} onClick={onToggle} disabled={pending} role="switch" aria-checked={rule.enabled} aria-label={rule.enabled ? 'Отключить правило' : 'Включить правило'} data-testid={`button-toggle-rule-${rule.id}`}><span /></button><button className="rule-action" onClick={onEdit} aria-label="Редактировать правило" data-testid={`button-edit-rule-${rule.id}`}><Settings2 size={16} /></button><button className="rule-action delete-action" onClick={onDelete} disabled={pending} aria-label="Удалить правило" data-testid={`button-delete-rule-${rule.id}`}><Trash2 size={16} /></button></div>
  </article>;
}

function NotificationsPage() {
  const [page, setPage] = useState(1);
  const params = useMemo(() => ({ page, pageSize: 20 }), [page]);
  const notifications = useListNotifications(params);
  const telegram = useGetTelegramStatus();
  const testTelegram = useSendTelegramTest();
  const [telegramNotice, setTelegramNotice] = useState('');
  const [telegramError, setTelegramError] = useState('');
  const runTelegramTest = () => {
    setTelegramNotice('');
    setTelegramError('');
    testTelegram.mutate(undefined, {
      onSuccess: () => setTelegramNotice('Тестовое сообщение отправлено в Telegram'),
      onError: (error) => setTelegramError(errorText(error)),
    });
  };
  const totalPages = Math.max(1, Math.ceil((notifications.data?.total ?? 0) / (notifications.data?.pageSize ?? 20)));
  return <AppShell title="История доставок" eyebrow="Раздел 4 · каналы оповещений">
    <div className="notifications-intro"><p>Журнал результатов отправки уведомлений по сработавшим правилам.</p><div className="delivery-legend"><span><i className="status-dot sent" />Отправлено</span><span><i className="status-dot queued" />В очереди</span><span><i className="status-dot failed" />Ошибка</span></div></div>
    <section className="panel telegram-settings" data-testid="telegram-settings">
      <div className="telegram-status-mark"><Send size={17} /></div>
      <div className="telegram-settings-copy">
        <b>Telegram</b>
        <span>{telegram.isLoading ? 'Проверяем настройки…' : telegram.data?.configured ? 'Бот настроен. Можно отправить тестовое сообщение.' : 'Добавьте TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID в Secrets при тестировании.'}</span>
      </div>
      <button className="btn btn-quiet" disabled={!telegram.data?.configured || testTelegram.isPending} onClick={runTelegramTest} data-testid="button-test-telegram">
        {testTelegram.isPending ? <LoaderCircle size={15} className="spin" /> : <Send size={15} />}
        {testTelegram.isPending ? 'Отправляем…' : 'Тестовое сообщение'}
      </button>
    </section>
    {telegramNotice && <Notice onClose={() => setTelegramNotice('')}>{telegramNotice}</Notice>}
    {telegramError && <Notice tone="error" onClose={() => setTelegramError('')}>{telegramError}</Notice>}
    <section className="panel notification-panel"><div className="section-head"><div><div className="section-kicker">История событий</div><h2>Последние уведомления</h2></div><span className="result-count mono" data-testid="text-notification-total">{compactNumber(notifications.data?.total ?? 0)} записей</span></div>
      <QueryState loading={notifications.isLoading} error={notifications.error} retry={() => notifications.refetch()} label="Загружаем историю" />
      {!notifications.isLoading && !notifications.error && (notifications.data?.items.length ? <div className="table-scroll scrollbar"><table className="data-table notification-table"><thead><tr><th>Создано</th><th>Правило</th><th>Сообщение</th><th>Событий</th><th>Статус</th><th>Доставлено</th></tr></thead><tbody>{notifications.data.items.map((item) => <NotificationRow item={item} key={item.id} />)}</tbody></table></div> : <div className="empty-state" data-testid="empty-notifications"><div className="empty-symbol"><Bell size={22} /></div><b>Доставок пока нет</b><span>Здесь появятся результаты, когда правило оповещения сработает.</span></div>)}
      {!notifications.isLoading && !notifications.error && !!notifications.data?.items.length && <div className="pagination"><span className="pagination-caption">Страница <b>{notifications.data.page}</b> из <b>{totalPages}</b><span className="pagination-total"> · {compactNumber(notifications.data.total)} доставок</span></span><div className="pagination-actions"><button className="page-button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} aria-label="Предыдущая страница" data-testid="button-notifications-prev"><ChevronLeft size={16} /></button><button className="page-button" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} aria-label="Следующая страница" data-testid="button-notifications-next"><ChevronRight size={16} /></button></div></div>}
    </section>
  </AppShell>;
}

function NotificationRow({ item }: { item: Notification }) {
  const statusLabels: Record<string, string> = { queued: 'В очереди', sent: 'Отправлено', failed: 'Ошибка', skipped: 'Пропущено' };
  const ruleName = item.ruleName.replace(/^\[ДЕМО\]\s*/u, '');
  const message = item.message.replace(/^\[ДЕМО\]\s*/u, '');
  return <tr data-testid={`row-notification-${item.id}`}><td className="mono timestamp-cell">{dateTime(item.createdAt)}</td><td className="notification-rule">{ruleName}</td><td className="notification-message"><span>{message}</span>{item.error && <small className="notification-error" data-testid={`text-notification-error-${item.id}`}>{item.error}</small>}</td><td className="mono event-count">{compactNumber(item.eventCount)}</td><td><span className={`delivery-status ${item.status}`} data-testid={`status-notification-${item.id}`}><i />{statusLabels[item.status] ?? item.status}</span></td><td className="mono timestamp-cell">{dateTime(item.sentAt)}</td></tr>;
}

function AnalyticsShell() {
  return <AppShell title="Аналитика и отчёты" eyebrow="Раздел 3 · отчёт для анализа"><AnalyticsPage /></AppShell>;
}

function AuthLoading() {
  return <div className="auth-loading"><span className="green-pulse" /> Проверяем сессию…</div>;
}

function LandingPage() {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded) return <AuthLoading />;
  if (isSignedIn) return <Redirect to="/dashboard" />;
  return <main className="auth-landing">
    <div className="landing-card">
      <div className="brand landing-brand"><div className="brand-mark"><Activity size={18} strokeWidth={2.5} /></div><div><strong>Анализатор логов</strong><small>локальная консоль</small></div></div>
      <div className="landing-kicker"><span className="green-pulse" /> Локальный анализ журналов</div>
      <h1>Журналы сервера —<br />в читаемые факты.</h1>
      <p>Загрузите журнал, отфильтруйте события, настройте правила оповещений и выгрузите отчёт с диаграммами для анализа.</p>
      <ul className="landing-list"><li><Check size={18} /> Разбор .log и .txt с указанием проблемных строк</li><li><Check size={18} /> Сводка по уровням, источникам и времени (UTC)</li><li><Check size={18} /> Экспорт событий в CSV и отчёта в HTML</li></ul>
      <div className="landing-actions">
        <Link href="/sign-in" className="btn btn-primary">Войти</Link>
        <Link href="/sign-up" className="btn btn-quiet">Создать аккаунт</Link>
      </div>
      <div className="landing-foot"><ShieldAlert size={15} /> Доступ к журналам — после входа в систему</div>
    </div>
  </main>;
}

function SignInPage() {
  return <main className="auth-page"><SignIn routing="path" path={`${basePath}/sign-in`} signUpUrl={`${basePath}/sign-up`} /></main>;
}

function SignUpPage() {
  return <main className="auth-page"><SignUp routing="path" path={`${basePath}/sign-up`} signInUrl={`${basePath}/sign-in`} /></main>;
}

function ProtectedPage({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded) return <AuthLoading />;
  if (!isSignedIn) return <Redirect to="/" />;
  return <>{children}</>;
}

function ClerkQueryCacheInvalidator() {
  const { addListener } = useClerk();
  const client = useQueryClient();
  const userId = useRef<string | null | undefined>(undefined);
  useEffect(() => addListener(({ user }) => {
    const nextId = user?.id ?? null;
    if (userId.current !== undefined && userId.current !== nextId) client.clear();
    userId.current = nextId;
  }), [addListener, client]);
  return null;
}

function Router() {
  const [location] = useLocation();
  const [, setLocation] = useLocation();
  return <ClerkProvider
    publishableKey={clerkPublishableKey}
    proxyUrl={clerkProxyUrl}
    appearance={clerkAppearance}
    signInUrl={`${basePath}/sign-in`}
    signUpUrl={`${basePath}/sign-up`}
    localization={{
      ...ruRU,
      userProfile: {
        ...ruRU.userProfile,
        navbar: {
          ...ruRU.userProfile?.navbar,
          title: 'Настройки аккаунта',
          description: 'Управление профилем и безопасностью',
          account: 'Профиль',
          security: 'Безопасность',
        },
        start: {
          ...ruRU.userProfile?.start,
          headerTitle__account: 'Данные профиля',
          headerTitle__security: 'Безопасность',
        },
      },
      signIn: {
        ...ruRU.signIn,
        start: { ...ruRU.signIn?.start, title: 'Вход в анализатор логов', subtitle: 'Войдите, чтобы открыть анализатор' },
      },
      signUp: {
        ...ruRU.signUp,
        start: { ...ruRU.signUp?.start, title: 'Создать аккаунт', subtitle: 'Зарегистрируйтесь для доступа к анализатору' },
      },
    }}
    routerPush={(to) => setLocation(stripBase(to))}
    routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
  >
    <QueryClientProvider client={queryClient}>
      <ClerkQueryCacheInvalidator />
      <ErrorBoundary resetKey={location}><Switch>
        <Route path="/" component={LandingPage} />
        <Route path="/sign-in/*?" component={SignInPage} />
        <Route path="/sign-up/*?" component={SignUpPage} />
        <Route path="/dashboard">{() => <ProtectedPage><Dashboard /></ProtectedPage>}</Route>
        <Route path="/rules">{() => <ProtectedPage><RulesPage /></ProtectedPage>}</Route>
        <Route path="/analytics">{() => <ProtectedPage><AnalyticsShell /></ProtectedPage>}</Route>
        <Route path="/notifications">{() => <ProtectedPage><NotificationsPage /></ProtectedPage>}</Route>
        <Route component={NotFound} />
      </Switch></ErrorBoundary>
    </QueryClientProvider>
  </ClerkProvider>;
}

function App() {
  return <TooltipProvider><WouterRouter base={basePath}><Router /></WouterRouter><Toaster /></TooltipProvider>;
}

export default App;
