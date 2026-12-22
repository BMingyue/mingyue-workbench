import type {TrackingOverview, TrackingProduct} from './product-tracking-types';

export type ShareMode = 'product' | 'age' | 'category' | 'hot';

export const trackingCategory = (p: TrackingProduct) =>
  p.matchedPresetName || p.categoryName || p.platformCategoryName || '未分类';

export function beijingDay(timestamp: number) {
  return new Date(timestamp + 8 * 3600_000).toISOString().slice(0, 10);
}

export type FlowSnapshot = {
  _mall_id: string;
  _captured: string;
  time_dimension: number;
  _quality?: {fallback?: boolean};
  data?: {
    site_label?: string;
    overview_received_at?: string;
    result?: {orderPayOrderNum?: number; orderPayGoodsNum?: number};
  };
};

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// The flow overview counts payments. The orders dataset only contains fulfillment
// rows, so a gap cannot be attributed to a product or a particular order status.
export function todayPayments(rows: FlowSnapshot[], mall: string, day: string) {
  const row = rows.find(item => item._mall_id === mall && item.time_dimension === 0);
  if (!row?.data) return null;
  const time = Date.parse(row.data.overview_received_at || row._captured);
  const orders = row.data.result?.orderPayOrderNum;
  const units = row.data.result?.orderPayGoodsNum;
  if (!Number.isFinite(time) || beijingDay(time) !== day || !validCount(orders)) return null;
  return {
    orders, units: validCount(units) ? units : null,
    site: row.data.site_label || '站点未标注',
    time: new Date(time + 8 * 3600_000).toISOString().slice(11, 19),
    fallback: !!row._quality?.fallback,
  };
}

export function orderPercent(count: number, total: number) {
  if (!total) return '—';
  const percent = count / total * 100;
  if (count > 0 && percent < 0.1) return '<0.1%';
  if (count < total && percent >= 99.95) return '>99.9%';
  return Number(percent.toFixed(1)) + '%';
}

export function todaySales(overview: TrackingOverview) {
  const captured = Date.parse(overview.generatedAt);
  const date = beijingDay(Number.isFinite(captured) ? captured : Date.now());
  const items = overview.products.filter(product => product.todayOrders > 0)
    .sort((a, b) => b.todayOrders - a.todayOrders || a.spuId.localeCompare(b.spuId));
  const known = ordersOf(items);
  // Store totals include unpriced orders and rows without a valid SPU.
  const observed = overview.storeDailyPriceSeries?.find(day => day.date === date)?.observedOrderCount;
  const total = Math.max(known, observed ?? 0);
  return {date, items, total, unassigned: total - known, mismatch: observed != null && observed < known};
}

export function ordersOf(items: TrackingProduct[]) {
  return items.reduce((sum, product) => sum + product.todayOrders, 0);
}

export function groupOf(product: TrackingProduct, mode: ShareMode) {
  switch (mode) {
    case 'age':
      if (product.isNew) return '新品';
      return product.productAgeDays == null ? '上架日期未知' : '非新品';
    case 'hot': return product.isHot ? '爆品' : '非爆品';
    case 'category': return trackingCategory(product);
    case 'product': return product.spuId;
  }
}

export type ShareTile = {
  key: string;
  name: string;
  count: number;
  kind: 'product' | 'group' | 'unassigned' | 'rest';
  product?: TrackingProduct;
};

export function buildTiles(items: TrackingProduct[], mode: ShareMode, unassigned: number): ShareTile[] {
  const groups = new Map<string, ShareTile>();
  for (const product of items) {
    const key = groupOf(product, mode);
    const group = groups.get(key);
    if (group) {
      group.count += product.todayOrders;
    } else if (mode === 'product') {
      groups.set(key, {key: 'spu:' + key, name: product.title || 'SPU ' + key,
        count: product.todayOrders, kind: 'product', product});
    } else {
      groups.set(key, {key: 'group:' + key, name: key, count: product.todayOrders, kind: 'group'});
    }
  }
  const tiles = [...groups.values()];
  if (unassigned) {
    tiles.push({key: 'unassigned', name: '未匹配商品', count: unassigned, kind: 'unassigned'});
  }
  return tiles.sort((a, b) => b.count - a.count);
}

// Bisect the longest edge at the nearest half-weight boundary. No order is
// rounded to pixels or given a minimum visible area at another item's expense.
export type Rect = {x: number; y: number; width: number; height: number};
export function partition(tiles: ShareTile[], bounds: Rect): Rect[] {
  if (!tiles.length) return [];
  if (tiles.length === 1) return [bounds];
  const total = tiles.reduce((sum, tile) => sum + tile.count, 0);
  let split = 1;
  let first = tiles[0].count;
  while (split < tiles.length - 1) {
    const next = first + tiles[split].count;
    if (Math.abs(total - first * 2) <= Math.abs(total - next * 2)) break;
    first = next;
    split++;
  }
  const left = {...bounds};
  const right = {...bounds};
  const horizontal = bounds.width >= bounds.height;
  const length = horizontal ? 'width' : 'height';
  const offset = horizontal ? 'x' : 'y';
  left[length] *= first / total;
  right[length] -= left[length];
  right[offset] += left[length];
  return [...partition(tiles.slice(0, split), left), ...partition(tiles.slice(split), right)];
}
