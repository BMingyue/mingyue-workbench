'use client';

import {useEffect, useMemo, useRef, useState} from 'react';
import {ArrowLeft, ChevronDown, RotateCw, Search} from 'lucide-react';
import {sanitizeImageList} from './product-image-preview';
import type {TrackingOverview, TrackingProduct} from './product-tracking-types';
import {
  beijingDay, buildTiles, groupOf, orderPercent, ordersOf, partition, todayPayments, todaySales, trackingCategory,
  type FlowSnapshot, type ShareMode, type ShareTile,
} from './order-share';

const tones = ['jade', 'lake', 'gold', 'plum', 'pine', 'clay', 'iris'];
const toneOf = (tile: ShareTile, index: number) => {
  if (tile.kind === 'rest' || tile.kind === 'unassigned') return 'quiet';
  if (tile.key === 'group:新品' || tile.key === 'group:爆品') return 'jade';
  if (tile.key === 'group:非新品' || tile.key === 'group:非爆品') return 'lake';
  if (tile.key === 'group:上架日期未知') return 'quiet';
  return tones[index % tones.length];
};

function TileImage({product}: {product: TrackingProduct}) {
  const src = sanitizeImageList(product.images)[0];
  return src ? <img src={src} loading="lazy" referrerPolicy="no-referrer" alt=""
    onError={event => { event.currentTarget.hidden = true; }}/> : null;
}

function ShareMap({tiles, base, total, select}: {
  tiles: ShareTile[];
  base: number;
  total: number;
  select: (tile: ShareTile) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({width: 920, height: 270});
  const [pointed, setPointed] = useState('');
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const {width, height} = entry.contentRect;
      if (width && height) setSize({width, height});
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const layout = useMemo(() => partition(tiles, {x: 0, y: 0, ...size}), [tiles, size]);
  const focused = tiles.find(tile => tile.key === pointed) ?? tiles[0];
  const description = (tile: ShareTile) => [
    tile.name, tile.product && 'SPU ' + tile.product.spuId, tile.count + ' 单',
    base !== total && '组内 ' + orderPercent(tile.count, base), '全店 ' + orderPercent(tile.count, total),
  ].filter(Boolean).join(' · ');
  return <>
    <div className="share-map" ref={frame} role="group" aria-label="单量矩形树图">
      {tiles.map((tile, index) => {
        const rect = layout[index];
        const small = rect.width < 102 || rect.height < 85;
        const actionable = tile.kind === 'product' || tile.kind === 'group';
        const label = description(tile);
        return <button type="button" className="share-tile" data-tone={toneOf(tile, index)}
          key={tile.key} data-share-key={tile.key} data-orders={tile.count}
          aria-label={label} title={label} aria-disabled={!actionable}
          onMouseEnter={() => setPointed(tile.key)} onFocus={() => setPointed(tile.key)}
          onClick={() => {setPointed(tile.key); if (actionable) select(tile);}}
          style={{
            left: rect.x / size.width * 100 + '%', top: rect.y / size.height * 100 + '%',
            width: rect.width / size.width * 100 + '%', height: rect.height / size.height * 100 + '%',
          }}>
          <span className="share-block" data-small={small}>
            {rect.width >= 60 && rect.height >= 42 ? <>
              <span className="share-title">{tile.name}</span>
              {tile.product && rect.width >= 135 && rect.height >= 101 &&
                <span className="share-id">SPU {tile.product.spuId}</span>}
              <strong>{orderPercent(tile.count, base)}</strong>
              {rect.height >= 88 && <span>{tile.count} 单</span>}
            </> : rect.width >= 28 && rect.height >= 24 && (
              <span className="share-mini">{orderPercent(tile.count, base)}</span>
            )}
            {tile.product && rect.width >= 162 && rect.height >= 110 && <TileImage product={tile.product}/>}
          </span>
        </button>;
      })}
    </div>
    {tiles.length <= 6 && tiles.some(tile => tile.kind === 'group') ?
      <div className="share-legend" role="group" aria-label="分类明细">
        {tiles.map((tile, index) => <button key={tile.key} type="button"
          data-tone={toneOf(tile, index)} disabled={tile.kind !== 'group'}
          title={description(tile)} onClick={() => select(tile)}>
          <i aria-hidden="true"/><span>{tile.name}</span>
          <b>{tile.count} 单 · {orderPercent(tile.count, total)}</b>
        </button>)}
      </div> :
    <div className="share-caption">
      <span title={description(focused)}>{focused.name}</span>
      <b>{focused.count} 单 · {base !== total && '组内 ' + orderPercent(focused.count, base) + ' · '}全店 {orderPercent(focused.count, total)}</b>
      {focused.product && <button type="button" onClick={() => select(focused)}>查看单品 →</button>}
      {focused.kind === 'group' && <button type="button" onClick={() => select(focused)}>查看组内单品 →</button>}
    </div>}
  </>;
}

function matches(product: TrackingProduct, query: string) {
  return [product.spuId, product.title, ...(product.skcIds || []), ...(product.skuIds || []), ...(product.skuCodes || [])]
    .some(value => value?.toLocaleLowerCase().includes(query));
}

function PaymentSummary({overview, day, fulfilled}: {
  overview: TrackingOverview;
  day: string;
  fulfilled: number | null;
}) {
  const [payment, setPayment] = useState<ReturnType<typeof todayPayments>>(null);
  const [status, setStatus] = useState('正在读取流量报表…');
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      const query = new URLSearchParams({dataset: 'flow', mall_id: overview.mallId});
      try {
        const response = await fetch('/api/collector/state?' + query, {
          signal: controller.signal, cache: 'no-store',
        });
        if (!response.ok) throw Error();
        const snapshot = await response.json() as {records?: {flow?: FlowSnapshot[]}};
        if (controller.signal.aborted) return;
        setPayment(todayPayments(snapshot.records?.flow || [], overview.mallId, day));
        setStatus('暂无今日支付报表，可同步支付与订单');
      } catch {
        if (controller.signal.aborted) return;
        setPayment(null);
        setStatus('支付报表读取失败，请刷新重试');
      }
    }
    void read();
    return () => controller.abort();
  }, [overview, day]);

  const gap = payment && fulfilled !== null ? payment.orders - fulfilled : null;
  return <div className="share-payment" role="group" aria-label="今日平台支付">
    <h2>今日平台支付</h2>
    {payment ? <>
      <strong className="payment-orders">{payment.orders} <small>单</small></strong>
      {payment.units !== null && <span className="payment-units">{payment.units} 件</span>}
      <span>{payment.site} · 北京时间 {payment.time} {payment.fallback ? '上次有效报表' : '流量报表'}</span>
    </> : <span>{status}</span>}
    {gap !== null && gap !== 0 && <span className="payment-gap">比履约明细{gap > 0 ? '多' : '少'} {Math.abs(gap)} 单</span>}
  </div>;
}

const limit = 24;
type Props = {overview: TrackingOverview; open: (spu: string) => void; reload: () => void};

export function OrderSharePanel({overview, open, reload}: Props) {
  const [mode, setMode] = useState<ShareMode>('product');
  const [group, setGroup] = useState('');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(true);
  const [picked, setPicked] = useState('');
  const [clock, setClock] = useState(() => Date.now());
  const sales = useMemo(() => todaySales(overview), [overview]);
  const {total, items, date, unassigned} = sales;
  const fresh = ordersOf(items.filter(item => item.isNew));
  const hot = ordersOf(items.filter(item => item.isHot));
  const query = search.trim().toLocaleLowerCase();
  const inGroup = Boolean(group && !query);
  const scope = useMemo(() => {
    if (query) {
      const exact = overview.products.find(product => product.spuId === query);
      if (exact) return [exact];
      return overview.products.filter(product => matches(product, query))
        .sort((a, b) => b.todayOrders - a.todayOrders);
    }
    if (group) return items.filter(product => groupOf(product, mode) === group);
    return items;
  }, [group, items, mode, overview.products, query]);
  const selection = query && picked ? scope.find(product => product.spuId === picked) : undefined;
  const scopeCount = selection?.todayOrders ?? ordersOf(scope);
  const base = inGroup ? scopeCount : total;
  const allTiles = useMemo(() => {
    const selected = selection ? [selection] : scope;
    return buildTiles(selected.filter(product => product.todayOrders > 0),
      query || group ? 'product' : mode, query || group ? 0 : unassigned);
  }, [mode, scope, selection, unassigned, query, group]);
  const tiles = useMemo(() => {
    const visible = allTiles.slice(0, limit);
    const remainder = base - visible.reduce((sum, tile) => sum + tile.count, 0);
    if (remainder > 0) visible.push({
      key: 'rest', kind: 'rest', count: remainder,
      name: query ? '其余订单' : '其他 ' + (allTiles.length - limit) + ' 项',
    });
    return visible;
  }, [base, allTiles, query]);

  useEffect(() => {
    function checkDay() {
      if (document.hidden) return;
      const now = Date.now();
      if (beijingDay(clock) !== beijingDay(now)) setClock(now);
      if (beijingDay(now) > date && beijingDay(clock) === date) reload();
    }
    const timer = window.setInterval(checkDay, 60_000);
    document.addEventListener('visibilitychange', checkDay);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', checkDay);
    };
  }, [date, clock, reload]);

  function choose(next: ShareMode) {
    setMode(next);
    setGroup('');
    setSearch('');
    setPicked('');
  }
  function select(tile: ShareTile) {
    if (tile.product) open(tile.product.spuId);
    if (tile.kind === 'group') setGroup(tile.name);
  }
  const options = [
    {id: 'product', label: '单品'},
    {id: 'age', label: '新品占比', count: fresh},
    {id: 'hot', label: '爆品占比', count: hot},
    {id: 'category', label: '按类目'},
  ] as const;
  const stale = date !== beijingDay(clock);
  return <section className="order-share" aria-label="今日单量占比">
    <PaymentSummary key={beijingDay(clock)} day={beijingDay(clock)} overview={overview}
      fulfilled={stale || !total ? null : total}/>
    <div className="share-head">
      <h2>履约单品占比</h2>
      <span className="share-total">{stale || !total ? '—' : total} <small>单</small></span>
      <span>{!stale && items.length > 0 && items.length + ' 款出单 · '}北京时间 {date.slice(5)}</span>
      <button type="button" className="share-refresh" title="重新读取本机支付报表和履约明细" aria-label="刷新单量占比" onClick={reload}><RotateCw size={14}/></button>
      <button type="button" className="share-collapse" aria-expanded={expanded} aria-controls="share-body"
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起占比图' : '展开占比图'}<ChevronDown size={15}/></button>
    </div>
    <div id="share-body" hidden={!expanded}>
      <p className="share-basis">占比按已采集的待发货、已发货和已签收子单计算。处理中、取消及采集时间差都可能影响两项单量。</p>
      {stale ? <p>已跨日，等待读取今日数据。<button type="button" onClick={reload}>刷新单量</button></p> :
      !total ? <p>暂无今日履约明细。可在下方同步支付与订单。</p> : <>
        <div className="share-controls">
          <div role="group" aria-label="单量分类">
            {options.map(option => <button key={option.id} type="button"
              aria-pressed={!query && mode === option.id} onClick={() => choose(option.id)}>
              {option.label}{'count' in option && <b>{orderPercent(option.count, total)}</b>}
            </button>)}
          </div>
          <label><Search aria-hidden="true" size={15}/>
            <input type="search" value={search} placeholder="搜商品名、SPU 或货号" aria-label="查找单品占比"
              onChange={event => {setSearch(event.target.value); setPicked(''); setGroup('');}}/>
          </label>
        </div>
        {query ? <div className="share-context">
          {scope.length > 1 && <select aria-label="匹配的单品" value={picked} onChange={event => setPicked(event.target.value)}>
            <option value="">全部匹配（{scope.length} 款）</option>
            {scope.map(product => <option key={product.spuId} value={product.spuId}>
              {product.spuId} · {product.todayOrders} 单 · {product.title}
            </option>)}
          </select>}
          <span role="status">{scope.length
            ? `${selection ? '所选单品' : '匹配 ' + scope.length + ' 款'} · ${scopeCount} 单 · 占全店 ${orderPercent(scopeCount, total)}`
            : '未找到匹配商品'}</span>
          <button type="button" onClick={() => choose(mode)}>清除查找</button>
        </div> : inGroup ? <div className="share-context">
          <button type="button" onClick={() => setGroup('')}><ArrowLeft size={15}/>返回全店</button>
          <strong>{group} · {scopeCount} 单 · 占全店 {orderPercent(scopeCount, total)}</strong>
          <span>图内显示组内占比</span>
        </div> : null}
        {inGroup && !scopeCount && <p>当前分组已无出单商品，可返回全店重新选择。</p>}
        {allTiles.length > 0 && <ShareMap tiles={tiles} base={base} total={total} select={select}/>}
        {!query && mode === 'age' && <small>新品按上架不超过 {overview.settings.new_product_days} 天统计，上架日期未知的商品单独列出。</small>}
        {sales.mismatch && <small role="status">全店汇总与单品合计不一致，暂按单品合计展示。</small>}
        {allTiles.length > 1 && expanded && <details className="share-list">
          <summary>单量明细（{allTiles.length} 项）{allTiles.length > limit && ' · 图中仅单列前 24 项'}</summary>
          <div>
            {allTiles.map(tile => <button key={tile.key} type="button" disabled={tile.kind === 'unassigned'}
              onClick={() => select(tile)}>
              <span>{tile.product && trackingCategory(tile.product) + ' · SPU ' + tile.product.spuId + ' · '}{tile.name}</span>
              <span>{tile.count} 单</span><span>{inGroup && '组内 ' + orderPercent(tile.count, base) + ' · '}全店 {orderPercent(tile.count, total)}</span>
            </button>)}
          </div>
        </details>}
      </>}
    </div>
  </section>;
}
