'use client';
import {OrderSharePanel} from './order-share-panel';
import {trackingCategory as categoryOf} from './order-share';
import {Fold} from './task-controls';

import {batchSearchHint, batchSearchPlaceholder, handleBatchSearchPaste, matchesBatchSearch, parseBatchSearchQuery, skuSearchFields} from './batch-search';
import {useCallback, useEffect, useMemo, useRef, useState, type FormEvent} from 'react';
import {Button} from '@/components/ui/button';
import {Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import {CategorySelect, matchesCategory, useCategoryFilter} from './category-filter';
import {BatchSelectionTools, useBatchSelection} from './batch-selection';
import CollectorProgress, {collectionPercent, FullCollectionButton, isCollecting, useCollectorControl, wakeCollector} from './collector-progress';
import {MingyueNumber, MingyueSkeleton, mingyueToast} from './mingyue-motion';
import {openProductImagePreview, ProductTitlePreview, sanitizeImageList} from './product-image-preview';
import ProductTrackingDetail from './product-tracking-detail';
import type {TrackingMark, TrackingOverview, TrackingProduct, TrackingSettings, TrackingStage} from './product-tracking-types';

const views = {
  all: '全部单品', hot: '爆品跟踪', new: '新品全程监控', declining: '下跌预警', marked: '已手动打标或置顶',
} as const;
const stages: Record<TrackingStage, string> = {
  new: '新品待破零', no_orders: '尚未观察到出单', cold_start: '冷启动', growing: '爬坡', hot: '爆品', declining: '下跌预警',
};
const sortOptions = {
  orders: '按出单量', gmv: '按销售额 GMV', age: '最新上架', drop: '跌幅最大',
} as const;
const datePresets = {today: '今日', yesterday: '昨日', week: '近7天', fortnight: '近14天', month: '近30天', all: '全部已采'} as const;
type DatePreset = keyof typeof datePresets;
type TrackingDates = {startDate: string; endDate: string};
const dayMs = 86_400_000;
const beijingDate = (offset: number, now: number) => new Date(now + 8 * 3600_000 + offset * dayMs).toISOString().slice(0, 10);
const sourceLabels: Record<string, string> = {site_join: '加站日', product_create: '创建日', activity_history: '最早活动日'};
const rowKey = (p: TrackingProduct) => p.spuId;
const copyFields = [{label: 'SPU', value: rowKey}, {label: 'SKC', value: (p: TrackingProduct) => p.skcIds}];
const columns = [...copyFields, {label: '类目', value: categoryOf}, {label: '生命周期', value: (p: TrackingProduct) => p.trackingStageLabel}];
const money = (value: number | null | undefined) => value == null ? '—' : '¥' + value.toFixed(2);
const reason = (e: unknown) => e instanceof Error ? e.message : '请求失败，请重试';
const rangeOrders = (p: TrackingProduct): number => p.rangeOrders ?? p.orders7d ?? 0;
const rangeUnits = (p: TrackingProduct): number => p.rangeUnits ?? p.units7d ?? rangeOrders(p);
const rangeGmv = (p: TrackingProduct): number => p.rangeGmv ?? p.gmv7d ?? 0;

async function post<T>(path: string, payload: object): Promise<T> {
  const response = await fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Workbench': 'local'}, body: JSON.stringify(payload)});
  const result = await response.json() as T & {success?: boolean; error?: string};
  if (!response.ok || result.success === false) throw Error(result.error || '请求失败，请重试');
  return result;
}

function priceDelta(amount: number | null, pct: number | null) {
  if (amount == null) return <span className="track-badge">暂无环比</span>;
  const sign = amount > 0 ? '+' : amount < 0 ? '−' : '';
  return <span className="track-badge" data-tone={amount > 0 ? 'gold' : amount < 0 ? 'jade' : undefined}>
    {sign}{money(Math.abs(amount))}{pct != null && '（' + sign + Math.abs(pct) + '%）'}
  </span>;
}

function HistoryPriceTooltip({active, payload}: {active?: boolean; payload?: Array<{payload?: TrackingOverview['storeDailyPriceSeries'][number]}>}) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;
  return <div className="tt-ads-tooltip tracking-chart-tooltip">
    <strong>{row.date}</strong>
    <dl>
      <div><dt>真实订单均出单价</dt><dd>{money(row.avgOrderPrice)}</dd></div>
      <div><dt>全域申报价均单价</dt><dd>{money(row.adsAvgOrderPrice)}</dd></div>
      <div><dt>已观察订单</dt><dd>{row.observedOrderCount ?? '—'}</dd></div>
      <div><dt>有供货价 / 出单款</dt><dd>{row.orderCount ?? '—'} / {row.activeSpuCount ?? '—'}</dd></div>
    </dl>
  </div>;
}

function StoreDailyPriceHistory({overview}: {overview: TrackingOverview}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const series = overview.storeDailyPriceSeries || [];
  const [isOpen, setIsOpen] = useState(false);
  const [preset, setPreset] = useState<'7'|'14'|'30'|'90'|'all'>('30');
  const [onlyPrices, setOnlyPrices] = useState(true);
  const [selected, setSelected] = useState('');
  const ordered = useMemo(() => [...series].sort((a, b) => a.date.localeCompare(b.date)), [series]);
  const pricedRows = useMemo(
    () => ordered.filter(row => row.avgOrderPrice != null || row.adsAvgOrderPrice != null),
    [ordered],
  );
  const latest = pricedRows.at(-1)?.date || ordered.at(-1)?.date || '';
  const visible = useMemo(() => {
    const source = onlyPrices ? pricedRows : ordered;
    if (preset === 'all') return source;
    return source.slice(-Number(preset));
  }, [ordered, pricedRows, onlyPrices, preset]);
  const priorByDate = useMemo(() => {
    const map = new Map<string, {avgOrderPrice: number | null; adsAvgOrderPrice: number | null}>();
    let prevReal: number | null = null;
    let prevAds: number | null = null;
    for (const row of ordered) {
      map.set(row.date, {avgOrderPrice: prevReal, adsAvgOrderPrice: prevAds});
      if (row.avgOrderPrice != null) prevReal = row.avgOrderPrice;
      if (row.adsAvgOrderPrice != null) prevAds = row.adsAvgOrderPrice;
    }
    return map;
  }, [ordered]);
  const activeDate = selected || latest;
  const active = ordered.find(row => row.date === activeDate);
  const prior = active ? priorByDate.get(active.date) : undefined;
  const change = (value: number | null | undefined, previous: number | null | undefined) => {
    if (value == null || previous == null) return null;
    const amount = Math.round((value - previous) * 100) / 100;
    const pct = previous ? Math.round(((value - previous) / previous) * 10000) / 100 : null;
    return {amount, pct};
  };
  const dayAverage = (days: number, field: 'avgOrderPrice'|'adsAvgOrderPrice') => {
    const rows = ordered.filter(row => row.date <= activeDate && row[field] != null).slice(-days);
    return rows.length ? rows.reduce((sum, row) => sum + Number(row[field]), 0) / rows.length : null;
  };
  const open = () => {
    setIsOpen(true);
    if (dialogRef.current && !dialogRef.current.open) dialogRef.current.showModal();
  };
  const close = () => {
    dialogRef.current?.close();
    setIsOpen(false);
  };
  const selectDate = (date: string) => {
    setSelected(date);
    if (date && ordered.some(row => row.date === date) && !visible.some(row => row.date === date)) setPreset('all');
  };
  const realChange = active ? change(active.avgOrderPrice, prior?.avgOrderPrice) : null;
  const adsChange = active ? change(active.adsAvgOrderPrice, prior?.adsAvgOrderPrice) : null;
  const totalCount = onlyPrices ? pricedRows.length : ordered.length;
  const compactDelta = (delta: {amount: number; pct: number | null} | null) => {
    if (!delta) return null;
    const sign = delta.amount > 0 ? '+' : delta.amount < 0 ? '−' : '';
    const tone = delta.amount > 0 ? 'gold' : delta.amount < 0 ? 'jade' : undefined;
    return <span className="tracking-history-delta" data-tone={tone}>
      {sign}{money(Math.abs(delta.amount))}
    </span>;
  };
  return <>
    <button type="button" className="tracking-history-entry" onClick={open}>
      查看历史出单价 <small>已记录 {pricedRows.length || series.length} 天</small>
    </button>
    <dialog ref={dialogRef} className="tracking-history-dialog" aria-labelledby="tracking-history-title"
      onClose={event => { if (!event.currentTarget.open) setIsOpen(false); }}
      onClick={event => {if (event.target === event.currentTarget) close();}}>
      {isOpen && <div className="tracking-history-shell">
        <div className="tracking-history-header">
          <div><h2 id="tracking-history-title">全店每日出单价历史</h2><p>北京时间 · 已采集 {pricedRows.length} 天有效出单价记录（点击图表或表格切换任意日期）</p></div>
          <button type="button" aria-label="关闭历史出单价" onClick={close}>×</button>
        </div>
        <div className="tracking-history-toolbar">
          <div className="tracking-history-presets" role="group" aria-label="历史出单价时间范围">
            {(['7','14','30','90','all'] as const).map(value => <button key={value} type="button"
              aria-pressed={preset === value} onClick={() => setPreset(value)}>
              {value === 'all' ? `全部已采（${totalCount} 天）` : `近 ${value} 天`}
            </button>)}
          </div>
          <label>查看指定日期 <input type="date" aria-label="查看指定日期出单价" value={selected}
            onChange={event => selectDate(event.target.value)}/></label>
          <label className="tracking-history-check"><input type="checkbox" checked={onlyPrices}
            onChange={event => setOnlyPrices(event.target.checked)}/>仅看有出单价日期</label>
        </div>
        {!active ? <p className="tracking-history-empty" role="status">
          {selected ? `该日期（${selected}）暂无采集到的出单价记录。` : '该店暂无每日出单价记录。'}
        </p> : <section className="tracking-history-detail" aria-label="所选日期单日明细">
          <h3>{active.date} 单日明细</h3>
          <div className="tracking-history-measures">
            <article><h4>真实订单均出单价</h4>
              <div className="tracking-history-value"><strong>{money(active.avgOrderPrice)}</strong>
                {realChange && priceDelta(realChange.amount, realChange.pct)}</div>
              <small>最低～最高 {active.minOrderPrice == null && active.maxOrderPrice == null ? '—' : `${money(active.minOrderPrice)} ～ ${money(active.maxOrderPrice)}`} · 有供货价 {active.orderCount ?? '—'} 单 / 观察 {active.observedOrderCount ?? '—'} 单 · {active.unitCount ?? '—'} 件 · {active.activeSpuCount ?? '—'} 款</small>
            </article>
            <article><h4>全域申报价均单价</h4>
              <div className="tracking-history-value"><strong>{money(active.adsAvgOrderPrice)}</strong>
                {adsChange && priceDelta(adsChange.amount, adsChange.pct)}</div>
              <small>全域订单 {active.adsOrderCount ?? '—'} · 全域销售额 {money(active.adsSalesAmount)}</small>
            </article>
          </div>
          <small className="tracking-history-ref">截至 {active.date} 参考均值 · 真实近7日 {money(dayAverage(7, 'avgOrderPrice'))} · 真实近30日 {money(dayAverage(30, 'avgOrderPrice'))} · 全域近7日 {money(dayAverage(7, 'adsAvgOrderPrice'))}</small>
        </section>}
        <div className="tracking-history-chart" aria-label="每日出单价趋势图">
          {visible.length ? <ResponsiveContainer width="100%" height={250}><ComposedChart data={visible} margin={{top: 8, right: 6, bottom: 6, left: 0}} onClick={event => {
            const date = ((event as any)?.activePayload?.[0]?.payload as {date?: string} | undefined)?.date;
            if (date) selectDate(date);
          }}>
            <CartesianGrid vertical={false} stroke="var(--moon-hairline)" strokeDasharray="3 4"/>
            <XAxis dataKey="date" tickFormatter={value => String(value).slice(5)} minTickGap={20} stroke="var(--ink-muted)"/>
            <YAxis yAxisId="price" tickFormatter={value => '¥' + value} width={52} stroke="var(--ink-muted)"/>
            <YAxis yAxisId="count" orientation="right" allowDecimals={false} width={38} stroke="var(--ink-muted)"/>
            <Tooltip content={<HistoryPriceTooltip />} cursor={{fill: 'var(--celadon-soft)'}}/>
            <Legend/>
            <Bar yAxisId="count" dataKey="observedOrderCount" name="已观察订单数" maxBarSize={24} radius={[4, 4, 0, 0]}
              fill="var(--ink-muted)" fillOpacity={0.32} isAnimationActive={false} cursor="pointer"/>
            <Line yAxisId="price" type="monotone" dataKey="avgOrderPrice" name="真实订单均出单价" stroke="var(--celadon)"
              strokeWidth={2.2} isAnimationActive={false} dot={{r: 2.5}}/>
            <Line yAxisId="price" type="monotone" dataKey="adsAvgOrderPrice" name="全域申报价均单价" stroke="var(--patrol-amber)"
              strokeWidth={2.2} strokeDasharray="5 3" isAnimationActive={false} dot={{r: 2.5}}/>
          </ComposedChart></ResponsiveContainer> : <p role="status">当前时间范围暂无采集到的出单价记录</p>}
        </div>
        <div className="tracking-history-table-wrap">
          <table><thead><tr><th>日期</th><th>真实订单均出单价</th><th>单价区间</th><th>订单 / 件数 / 出单款数</th><th>全域申报价均单价</th><th>全域单数</th></tr></thead>
            <tbody>{[...visible].reverse().map(row => {
              const rowPrior = priorByDate.get(row.date);
              const rowRealDelta = change(row.avgOrderPrice, rowPrior?.avgOrderPrice);
              const rowAdsDelta = change(row.adsAvgOrderPrice, rowPrior?.adsAvgOrderPrice);
              return <tr key={row.date} data-selected={row.date === activeDate} onClick={() => selectDate(row.date)}>
                <td>{row.date}</td>
                <td>{money(row.avgOrderPrice)} {compactDelta(rowRealDelta)}</td>
                <td>{row.minOrderPrice == null && row.maxOrderPrice == null ? '—' : `${money(row.minOrderPrice)} ～ ${money(row.maxOrderPrice)}`}</td>
                <td>{row.orderCount ?? '—'} / {row.unitCount ?? '—'} / {row.activeSpuCount ?? '—'}</td>
                <td>{money(row.adsAvgOrderPrice)} {compactDelta(rowAdsDelta)}</td>
                <td>{row.adsOrderCount ?? '—'}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </div>}
    </dialog>
  </>;
}

function Summary({overview}: {overview: TrackingOverview}) {
  const {products, storePriceSummary: price, declineWindowCoverage: coverage} = overview;
  const hot = products.filter(p => p.isHot);
  const fresh = products.filter(p => p.isNew);
  const sold = fresh.filter(p => p.totalOrders > 0).length;
  return <div className="tracking-metrics">
    <section className="tracking-paper tracking-price" aria-label="全店每日出单价">
      <div className="tracking-price-title"><h3>全店每日出单价</h3><StoreDailyPriceHistory overview={overview}/></div>
      <div><span title="已定价订单的供货成交额 ÷ 对应件数">真实订单均出单价</span><strong>今日 {money(price.todayAvgOrderPrice)}</strong>{priceDelta(price.changeAmount, price.changePct)}</div>
      <small>昨日 {money(price.yesterdayAvgOrderPrice)} · 近7日 {money(price.avgOrderPrice7d)}</small>
      <div><span title="全域推广日报净成交额 ÷ 对应订单数">全域申报价均单价</span><strong>今日 {money(price.adsTodayAvgOrderPrice)}</strong>{priceDelta(price.adsChangeAmount, price.adsChangePct)}</div>
      <small>昨日 {money(price.adsYesterdayAvgOrderPrice)} · 近7日 {money(price.adsAvgOrderPrice7d)}</small>
    </section>
    <section className="tracking-paper"><h3>当前爆品数</h3><MingyueNumber className="tracking-total" as="strong" value={hot.length}/>
      <small>自动命中 {hot.filter(p => p.hotSource === 'auto').length} · 手动打标 {hot.filter(p => p.hotSource === 'manual').length}</small></section>
    <section className="tracking-paper"><h3>新品全程跟踪</h3><MingyueNumber className="tracking-total" as="strong" value={fresh.length}/>
      <small>已破零 {sold} 款 · 破零率 {fresh.length ? Math.round(sold / fresh.length * 100) + '%' : '—'}</small></section>
    <section className="tracking-paper"><h3>下跌预警</h3><MingyueNumber className="tracking-total" as="strong" value={products.filter(p => p.decline.warning).length}/>
      <small>{coverage.ready ? '近 10 天完整订单已覆盖' : '近 10 天完整订单已覆盖 ' + coverage.verifiedDays + '/10 天，补采后自动精准检测下跌'}</small></section>
  </div>;
}

const rules: {key: keyof TrackingSettings; label: string; min: number; max: number; step?: string}[] = [
  {key: 'new_product_days', label: '新品跟踪天数', min: 7, max: 180},
  {key: 'hot_avg7d_orders', label: '爆品近7日日均订单数', min: 0.5, max: 1000, step: 'any'},
  {key: 'hot_peak_day_orders', label: '爆品单日峰值订单数', min: 1, max: 5000},
  {key: 'decline_drop_pct', label: '下跌预警跌幅（%）', min: 10, max: 90},
  {key: 'decline_min_baseline', label: '下跌检测最低日均基数', min: 0.5, max: 500, step: 'any'},
  {key: 'low_stock_threshold', label: '店铺可售低库存阈值（件）', min: 1, max: 500},
  {key: 'activity_low_stock_threshold', label: '已出单活动低库存阈值（件）', min: 1, max: 500},
];
function RuleSettings({mall, settings, onSaved}: {mall: string; settings: TrackingSettings; onSaved: () => void}) {
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const patch = Object.fromEntries(rules.map(({key}) => [key, Number(form.get(key))]));
    setBusy(true);
    try {
      await post('/api/tracking/settings', {mall_id: mall, settings: patch});
      onSaved();
      mingyueToast({title: '本店追踪规则已保存', description: '店铺 ' + mall, tone: 'jade'});
    } catch (e) {
      mingyueToast({title: '规则保存失败', description: reason(e), tone: 'cinnabar'});
    } finally { setBusy(false); }
  }
  return <details className="tracking-rules"><summary>规则与阈值设置</summary>
    <form onSubmit={save} key={JSON.stringify(settings)}>
      {rules.map(rule => <label key={rule.key}>{rule.label}
        <input name={rule.key} type="number" defaultValue={settings[rule.key] ?? (rule.key === 'activity_low_stock_threshold' ? 10 : undefined)}
          disabled={busy} required min={rule.min} max={rule.max} step={rule.step || 1}/>
      </label>)}
      <Button type="submit" disabled={busy}>{busy ? '保存中…' : '保存规则'}</Button>
    </form>
  </details>;
}

function OrderCollection({mall, clientId, onUpdated}: {mall: string; clientId?: string; onUpdated: () => void}) {
  const control = useCollectorControl();
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<{command_id: string; status: string; message: string} | null>(null);
  const shopCommands: Record<string, any>[] = (control?.commands || []).filter((c: Record<string, any>) => c.mall_id === mall);
  const includesOrders = (command: Record<string, any>) => command.kind === 'orders' ||
    command.kind === 'full_sync' && (command.stages?.includes('orders') ||
      command.progress_state?.stages?.some((stage: Record<string, any>) => stage.key === 'orders'));
  const orders = shopCommands.filter(includesOrders);
  const submittedTask = shopCommands.find(c => c.id === submitted?.command_id);
  const task = orders.find(isCollecting) || orders[0] || submittedTask;
  const blockingTask = shopCommands.find(c => !includesOrders(c) && c.status === 'running');
  const blockingProgress = blockingTask?.progress_state;
  const blockingLabel = blockingProgress?.stage_label || blockingProgress?.stages?.[0]?.label || '采集任务';
  const blockingPercent = Math.round(collectionPercent(blockingTask));
  const completed = orders.find(c => c.status === 'finished' || c.status === 'partial' &&
    (c.kind === 'orders' || c.progress_state?.stages?.some((stage: Record<string, any>) =>
      stage.key === 'orders' && stage.status === 'finished')));
  const flowCompleted = shopCommands.find(command =>
    command.kind === 'flow' && command.status === 'finished' ||
    ['finished', 'partial'].includes(command.status) && command.progress_state?.stages?.some(
      (stage: Record<string, any>) => stage.key === 'flow' && stage.status === 'finished'));
  const completeId = [completed?.id, flowCompleted?.id].filter(Boolean).join('|');
  const lastComplete = useRef(completeId);
  useEffect(() => {
    if (completeId && lastComplete.current !== completeId) onUpdated();
    lastComplete.current = completeId;
  }, [completeId, onUpdated]);

  async function collect(days: number | 'payment') {
    setSubmitting(true);
    const now = Date.now();
    try {
      const result = await post<NonNullable<typeof submitted>>('/api/collector/collect-now', {
        mall_id: mall, ...(clientId ? {client_id: clientId} : {}),
        ...(days === 'payment' ? {task_type: 'full_sync', stages: ['flow', 'orders']} : {
          task_type: 'orders', start_date: beijingDate(1 - days, now), end_date: beijingDate(0, now),
        }),
      });
      setSubmitted(result);
      wakeCollector();
      mingyueToast({title: result.message || '订单采集请求已提交', tone: 'jade'});
    } catch (e) {
      mingyueToast({title: '订单采集提交失败', description: reason(e), tone: 'cinnabar'});
    } finally { setSubmitting(false); }
  }
  return <section aria-label="订单与出单价同步" className="tracking-collection">
    <div className="tracking-actions">
      <Button size="sm" disabled={submitting || shopCommands.some(c => !c.scheduled && isCollecting(c))}
        title="同步本店流量报表和订单明细" onClick={() => collect('payment')}>同步支付与订单</Button>
      <FullCollectionButton mall={mall} clientId={clientId} disabled={submitting}/>
      <Button variant="outline" size="sm" disabled={submitting || Boolean(task && isCollecting(task))}
        onClick={() => collect(7)}>同步近7日订单与出单价</Button>
      <details className="order-history-actions">
        <summary>补采历史订单</summary>
        {[30, 60, 90].map(days => <Button key={days} variant="outline" size="sm"
          disabled={submitting || Boolean(task && isCollecting(task))} onClick={() => collect(days)}>
          补采近{days}天
        </Button>)}
      </details>
    </div>
    {submitted && !submittedTask && <small role="status">{submitted.message || '已提交，正在读取采集进度…'}</small>}
    {submittedTask && !includesOrders(submittedTask) && <small role="status">本店已有其他采集任务，完成后可再次提交订单采集。</small>}
    {task?.status === 'queued' && blockingTask && <>
      <p className="tracking-collection-blocker" role="status">
        当前浏览器正在{blockingTask.scheduled && '后台'}执行<strong>「{blockingLabel}（{blockingPercent}%）」</strong>。完成后将自动开始订单采集。
        如需优先采集订单，可点下方的「取消任务」中止当前任务。
      </p>
      <CollectorProgress key={blockingTask.id} task={blockingTask}/>
    </>}
    {task && <CollectorProgress key={task.id} task={task}/>}
  </section>;
}

function recentDates(days: number, endOffset = 0): TrackingDates {
  const now = Date.now();
  return {startDate: beijingDate(endOffset - days + 1, now), endDate: beijingDate(endOffset, now)};
}

function dateRangeError({startDate, endDate}: TrackingDates) {
  if (!startDate || !endDate) return '请选择开始日期和结束日期。';
  if (startDate > endDate) return '开始日期不能晚于结束日期';
  if (Date.parse(endDate) - Date.parse(startDate) >= 366 * dayMs) return '统计区间最多为 366 天。';
  return '';
}

function TrackingDateFilter({overview, pending, onDates}: {
  overview: TrackingOverview; pending: boolean; onDates: (dates: TrackingDates) => void;
}) {
  const [draft, setDraft] = useState<{dates: TrackingDates; preset?: DatePreset} | null>(null);
  const range = overview.dateRange;
  const dates = draft?.dates ?? range ?? recentDates(7);
  const preset = draft ? draft.preset : !range || range.isDefault ? 'week' : undefined;
  const invalid = draft ? dateRangeError(dates) : '';
  const {orderStartDate, orderEndDate} = overview.storePriceSummary;
  const availableStart = range?.availableStartDate ?? orderStartDate;
  const availableEnd = range?.availableEndDate ?? orderEndDate;

  function selectDates(nextDates: TrackingDates, nextPreset?: DatePreset) {
    setDraft({dates: nextDates, preset: nextPreset});
    if (!dateRangeError(nextDates)) onDates(nextDates);
  }

  function selectPreset(key: DatePreset) {
    if (key === 'all') {
      if (orderStartDate && orderEndDate) selectDates({startDate: orderStartDate, endDate: orderEndDate}, key);
      return;
    }
    const days = {today: 1, yesterday: 1, week: 7, fortnight: 14, month: 30};
    selectDates(recentDates(days[key], key === 'yesterday' ? -1 : 0), key);
  }

  return <section className="tracking-date-filter" aria-label="时间筛选">
    <div className="tracking-date-presets" role="group" aria-label="快捷统计区间">
      {(Object.keys(datePresets) as DatePreset[]).map(key => <Button key={key} size="sm"
        variant={preset === key ? 'default' : 'outline'} aria-pressed={preset === key}
        disabled={key === 'all' && (!orderStartDate || !orderEndDate)} onClick={() => selectPreset(key)}>{datePresets[key]}</Button>)}
    </div>
    <div className="tracking-date-inputs">
      <label>开始日期<input type="date" aria-label="追踪开始日期" aria-invalid={Boolean(invalid)}
        aria-describedby={invalid ? 'tracking-date-error' : undefined} value={dates.startDate}
        onChange={e => selectDates({startDate: e.target.value, endDate: dates.endDate})}/></label>
      <span>至</span>
      <label>结束日期<input type="date" aria-label="追踪结束日期" aria-invalid={Boolean(invalid)}
        aria-describedby={invalid ? 'tracking-date-error' : undefined} value={dates.endDate}
        onChange={e => selectDates({startDate: dates.startDate, endDate: e.target.value})}/></label>
    </div>
    <div className="tracking-date-summary" role="status">
      {invalid && <small id="tracking-date-error" className="tracking-date-error">{invalid}</small>}
      {pending && <small>正在按所选时间统计…</small>}
      {range && <p>统计区间 <strong>{range.startDate}</strong> 至 <strong>{range.endDate}</strong><span>（{range.days} 天）</span>
        <span> · 合计 <strong>{range.totalOrders}</strong> 单</span>
        <span> · 销售额 <strong>{money(range.totalGmv)}</strong></span>
      </p>}
      {(!availableStart || !availableEnd || dates.startDate && dates.startDate < availableStart) && <small>
        {availableStart && availableEnd ? '本地已采订单范围 ' + availableStart + ' 至 ' + availableEnd + '。' : '本地暂无已采订单。'}
        可点击上方「补采近30/60/90天」补齐历史订单。
      </small>}
    </div>
  </section>;
}

function Sparkline({product}: {product: TrackingProduct}) {
  const values = (product.sparkline || []).map(point => point.orders);
  const max = Math.max(1, ...values);
  const points = values.map((value, index) => (2 + index * 96 / Math.max(1, values.length - 1)) + ',' + (22 - value / max * 19)).join(' ');
  return <svg className="tracking-sparkline" role="img" aria-label="近14天出单趋势" viewBox="0 0 100 26">
    <title>{(product.sparkline || []).map(day => day.date + ' · ' + day.orders + '单').join('，') || '暂无订单趋势'}</title>
    <path d="M2 23 H98" stroke="var(--border-strong)"/>
    <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round"/>
  </svg>;
}

type MarkPatch = Partial<Pick<TrackingMark, 'tag_mode' | 'pinned'>>;
interface RowProps {
  product: TrackingProduct; selected: boolean; toggle: (checked: boolean) => void;
  onMark: (patch: MarkPatch, message: string) => Promise<void>; open: () => void; threshold: number;
}
function ProductRow({product: p, selected, toggle, onMark, open, threshold}: RowProps) {
  const [saving, setSaving] = useState(false);
  const orders = rangeOrders(p);
  const units = rangeUnits(p);
  const average = p.rangeAvgOrderPrice === undefined ? p.avgOrderPrice7d ?? null : p.rangeAvgOrderPrice;
  async function change(patch: MarkPatch, message: string) {
    setSaving(true);
    try { await onMark(patch, message); } finally { setSaving(false); }
  }
  const previewImages = sanitizeImageList(p.images);
  const productTitle = p.title || 'SPU ' + p.spuId;
  return <article className="tracking-row" data-spu={p.spuId} data-hot={p.isHot || undefined} aria-label={'单品 ' + p.spuId}>
    <div className="tracking-identity">
      <input type="checkbox" aria-label={'选择 SPU ' + p.spuId} checked={selected} onChange={e => toggle(e.target.checked)}/>
      {previewImages[0] && (
        <button
          type="button"
          className="product-thumb-preview-btn"
          style={{width: 56, height: 56}}
          title="点击查看商品大图"
          aria-label={`查看 ${productTitle} 大图`}
          onClick={() => openProductImagePreview({title: productTitle, spuId: p.spuId, images: previewImages})}
        >
          <img src={previewImages[0]} alt="" loading="lazy" width="56" height="56" referrerPolicy="no-referrer"/>
        </button>
      )}
      <div><strong><ProductTitlePreview title={productTitle} spuId={p.spuId} images={previewImages}/></strong>
        <small>SPU {p.spuId} · SKC {p.skcIds?.join(' / ') || '—'}</small>
        <small>{categoryOf(p)} · {p.productAgeDays == null ? '上架日期待同步' : '上架 ' + p.productAgeDays + ' 天'}
          {p.productAgeDate && '（' + (sourceLabels[p.productAgeSource || ''] || '记录日期') + ' ' + p.productAgeDate + '）'}</small>
      </div>
    </div>
    <div className="tracking-signals">
      <span className="track-badge" data-tone={p.trackingStage === 'declining' || p.trackingStage === 'hot' ? 'red' : 'jade'}>
        {p.trackingStageLabel}{p.trackingStage === 'hot' && (p.hotSource === 'manual' ? ' · 手动' : ' · 自动')}
      </span>
      {p.isHot && p.trackingStage !== 'hot' && <span className="track-badge" data-tone="red">爆品 · {p.hotSource === 'manual' ? '手动' : '自动'}</span>}
      {p.mark.tag_mode === 'watch' && <span className="track-badge" data-tone="gold">重点盯盘</span>}
      {p.mark.tag_mode === 'exclude_hot' && <span className="track-badge">已排除爆品</span>}
      {p.mark.pinned && <span className="track-badge">已置顶</span>}
      {p.mark.custom_label && <span className="track-badge">{p.mark.custom_label}</span>}
    </div>
    <div className="tracking-row-data">
      <div><span>区间出单 <b>{orders} 单</b>{units !== orders && ' · ' + units + ' 件'}</span>
        <small>今日 {p.todayOrders} · 昨日 {p.yesterdayOrders} · 峰值 {p.peakDayOrders} 单</small></div>
      <div><span>区间销售额 (GMV) <b>{orders > 0 && p.rangePricedOrders === 0 ? '待补价' : money(rangeGmv(p))}</b></span>
        <small>{average == null ? '最新均价 ' + money(p.latestOrderPrice) : '区间均价 ' + money(average)}</small></div>
      <div><Sparkline product={p}/><small>近14天出单趋势</small></div>
      <div><span>最低可售库存 {p.minAvailableStock ?? '—'}</span>
        {p.hasLowStock && <small className="track-stock-low">店铺库存 &lt; {p.stockThreshold ?? threshold}</small>}
        {p.hasLowActivityStock && <small className="track-stock-low">活动库存 &lt; {p.activityStockThreshold ?? p.stockThreshold ?? threshold}</small>}
      </div>
    </div>
    {p.mark.note && <p className="tracking-note" title={p.mark.note}>跟进备注 · {p.mark.note}</p>}
    <div className="tracking-actions">
      <Button size="sm" variant="outline" disabled={saving} onClick={() => change({tag_mode: p.isHot ? 'exclude_hot' : 'force_hot'}, p.isHot ? '已取消爆品' : '已标为爆品')}>
        {p.isHot ? '取消爆品' : '标为爆品'}</Button>
      <Button size="sm" variant="outline" disabled={saving} aria-pressed={p.mark.tag_mode === 'watch'}
        onClick={() => change({tag_mode: p.mark.tag_mode === 'watch' ? 'auto' : 'watch'}, p.mark.tag_mode === 'watch' ? '已取消盯盘' : '已设为重点盯盘')}>{p.mark.tag_mode === 'watch' ? '取消盯盘' : '重点盯盘'}</Button>
      <Button size="sm" variant="outline" disabled={saving} aria-pressed={p.mark.pinned}
        onClick={() => change({pinned: !p.mark.pinned}, p.mark.pinned ? '已取消置顶' : '已置顶')}>{p.mark.pinned ? '取消置顶' : '置顶'}</Button>
      <Button size="sm" onClick={open}>全程监控</Button>
    </div>
  </article>;
}

function TrackingList({overview, pending, onDates, open, onMark}: {
  overview: TrackingOverview; open: (spu: string) => void;
  pending: boolean; onDates: (dates: TrackingDates) => void;
  onMark: (spu: string, patch: MarkPatch, message: string) => Promise<void>;
}) {
  const [view, setView] = useState<keyof typeof views>('all');
  const [stage, setStage] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [sort, setSort] = useState<keyof typeof sortOptions>('orders');
  const [search, setSearch] = useState('');
  const categories = useMemo(() => [...new Set(overview.products.map(categoryOf))].sort((a, b) => a.localeCompare(b, 'zh')), [overview.products]);
  const [category, setCategory] = useCategoryFilter(categories);
  const query = useMemo(() => parseBatchSearchQuery(search), [search]);
  const rows = useMemo(() => {
    return overview.products.filter(p => {
      if (view === 'hot' && !p.isHot || view === 'new' && !p.isNew || view === 'declining' && !p.decline.warning) return false;
      if (view === 'marked' && p.mark.tag_mode === 'auto' && !p.mark.pinned && !p.mark.note && !p.mark.custom_label) return false;
      if (stage && p.trackingStage !== stage || !matchesCategory(category, categoryOf(p))) return false;
      if (lowOnly && !p.hasLowStock && !p.hasLowActivityStock) return false;
      return matchesBatchSearch(query,[p.spuId,...(p.skcIds||[]),...skuSearchFields(p),p.title,
        p.categoryName,p.platformCategoryName,p.matchedPresetName,p.mark.note,p.mark.custom_label]);
    }).sort((a, b) => {
      let difference = 0;
      switch (sort) {
        case 'orders': difference = rangeOrders(b) - rangeOrders(a) || rangeGmv(b) - rangeGmv(a) || rangeUnits(b) - rangeUnits(a); break;
        case 'gmv': difference = rangeGmv(b) - rangeGmv(a) || rangeOrders(b) - rangeOrders(a) || rangeUnits(b) - rangeUnits(a); break;
        case 'drop': difference = (b.decline.dropPct ?? -Infinity) - (a.decline.dropPct ?? -Infinity); break;
        case 'age': difference = (a.productAgeDays ?? Infinity) - (b.productAgeDays ?? Infinity); break;
      }
      return difference || a.spuId.localeCompare(b.spuId);
    });
  }, [overview.products, view, stage, category, lowOnly, sort, query]);
  const selection = useBatchSelection(rows, JSON.stringify([
    overview.mallId, overview.dateRange?.startDate, overview.dateRange?.endDate, view, stage, category, lowOnly, sort, search,
  ]), rowKey);
  return <section className="tracking-list" aria-label="单品追踪列表">
    <div className="tracking-views" role="group" aria-label="追踪视图">
      {(Object.keys(views) as (keyof typeof views)[]).map(key => <Button key={key} size="sm" variant={view === key ? 'default' : 'outline'}
        aria-pressed={view === key} onClick={() => setView(key)}>{views[key]}</Button>)}
    </div>
    <TrackingDateFilter overview={overview} pending={pending} onDates={onDates}/>
    <div className="tracking-filters">
      <label className="tracking-search">搜索<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder={batchSearchPlaceholder} onPaste={event => handleBatchSearchPaste(event, search, setSearch)}/></label>{batchSearchHint(query) && <small className="panelnote" role="status">{batchSearchHint(query)}</small>}
      <Button size="sm" variant={lowOnly ? 'default' : 'outline'} aria-pressed={lowOnly} onClick={() => setLowOnly(!lowOnly)}>仅看低库存（店铺 &lt; {overview.settings.low_stock_threshold} · 活动 &lt; {overview.settings.activity_low_stock_threshold ?? overview.settings.low_stock_threshold}）</Button>
    </div>
    <Fold title="排序与分类" hint={[
      sortOptions[sort], stage ? stages[stage as TrackingStage] : '全部阶段',
      category.values.length ? (category.mode === 'exclude' ? '排除 ' : '仅看 ') + category.values.join('、') : '全部类目',
    ].join(' · ')}>
    <div className="tracking-sort" role="group" aria-label="排序方式">
      <span>排序方式</span>
      {(Object.keys(sortOptions) as (keyof typeof sortOptions)[]).map(key => <Button key={key} size="sm"
        variant={sort === key ? 'default' : 'outline'} aria-pressed={sort === key} onClick={() => setSort(key)}>{sortOptions[key]}</Button>)}
    </div>
    <div className="tracking-filters">
      <label>生命周期<select value={stage} onChange={e => setStage(e.target.value)}><option value="">全部阶段</option>
        {Object.entries(stages).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
      <CategorySelect label="单品类目" filter={category} onChange={setCategory} allLabel="全部类目"
        options={categories.map(label => ({value: label, label}))}/>
    </div>
    </Fold>
    <BatchSelectionTools selection={selection} total={rows.length} label="单品追踪" columns={columns} copyFields={copyFields}/>
    {selection.pageRows.map(product => <ProductRow key={product.spuId} product={product} selected={selection.isSelected(product)}
      toggle={checked => selection.toggle(product, checked)} onMark={(patch, message) => onMark(product.spuId, patch, message)}
      open={() => open(product.spuId)} threshold={overview.settings.low_stock_threshold}/>)}
    {!rows.length && <p className="panelnote">{overview.products.length ? '没有符合当前筛选条件的单品。' : '当前店铺暂无追踪商品，请同步在售商品或补采订单。'}</p>}
  </section>;
}

interface TrackingProps {
  mall: string;
  clientId?: string;
  focusSpu?: string;
  onFocusConsumed?: () => void;
}

export default function ProductTracking(props: TrackingProps) {
  return <ShopTracking key={props.mall} {...props}/>;
}

function ShopTracking({mall, clientId, focusSpu, onFocusConsumed}: TrackingProps) {
  const [overview, setOverview] = useState<TrackingOverview | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [spu, setSpu] = useState('');
  const active = useRef<AbortController | null>(null);
  const requestedDates = useRef<TrackingDates | null>(null);
  const mounted = useRef(false);
  const reload = useCallback(async () => {
    if (!mall || !mounted.current) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setError('');
    const query = new URLSearchParams({mall_id: mall});
    if (requestedDates.current) {
      query.set('start_date', requestedDates.current.startDate);
      query.set('end_date', requestedDates.current.endDate);
    }
    try {
      const response = await fetch('/api/tracking/overview?' + query, {cache: 'no-store', signal: controller.signal});
      const data = await response.json() as TrackingOverview & {error?: string};
      if (!response.ok || !data.success || data.mallId !== mall || !Array.isArray(data.products)) throw Error(data.error || '追踪数据暂不可用');
      if (!controller.signal.aborted) setOverview(data);
    } catch (e) {
      if (!controller.signal.aborted) setError(reason(e));
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }, [mall]);
  useEffect(() => {
    mounted.current = true;
    void reload();
    return () => { mounted.current = false; active.current?.abort(); };
  }, [reload]);
  useEffect(() => {
    if (focusSpu && mall) {
      setSpu(focusSpu);
      onFocusConsumed?.();
    }
  }, [focusSpu, mall, onFocusConsumed]);
  function selectDates(dates: TrackingDates) {
    requestedDates.current = dates;
    setPending(true);
    void reload();
  }
  async function mark(id: string, patch: MarkPatch, message: string) {
    try {
      await post('/api/tracking/mark', {mall_id: mall, spu_id: id, ...patch});
      if (mounted.current) {
        mingyueToast({title: message, description: 'SPU ' + id, tone: 'jade'});
        await reload();
      }
    } catch (e) {
      if (mounted.current) mingyueToast({title: '标记未保存', description: reason(e), tone: 'cinnabar'});
    }
  }
  return <div className="product-tracking" aria-label="单品追踪">
    {!mall ? <p className="panelnote">请选择店铺以查看单品追踪。</p> : <>
      {error && <div className="tracking-error" role="alert">{error}<Button size="sm" variant="outline" onClick={reload}>重新加载</Button></div>}
      {!overview && !error && <div className="tracking-loading" role="status" aria-label="正在读取单品追踪"><MingyueSkeleton/><MingyueSkeleton/><MingyueSkeleton/></div>}
      {overview?.mallId === mall && <Summary overview={overview}/>}
      {overview?.mallId === mall && <OrderSharePanel overview={overview} open={setSpu} reload={reload}/>}
      <OrderCollection mall={mall} clientId={clientId} onUpdated={reload}/>
      {overview?.mallId === mall && <>
        <RuleSettings mall={mall} settings={overview.settings} onSaved={reload}/>
        <TrackingList key={overview.mallId} overview={overview} pending={pending} onDates={selectDates} open={setSpu} onMark={mark}/>
      </>}
      {spu && <ProductTrackingDetail key={spu} mall={mall} spuId={spu} onClose={() => setSpu('')} onSaved={reload}/>}
    </>}
  </div>;
}
