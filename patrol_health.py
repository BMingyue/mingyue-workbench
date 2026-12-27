"""Local patrol alerts; product truth comes exclusively from product_operations."""
import hashlib
import json
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import product_operations
import collector

SHANGHAI = ZoneInfo('Asia/Shanghai')
NEW_LAUNCH_WINDOW_DAYS = 7
NEW_LAUNCH_ACCEL_GRACE_DAYS = 2
NEW_LAUNCH_NON_ACTIVITY_TIERS = {'bare_only', 'mixed_to_bare', 'below_bare'}
EXPIRY_DEFAULT_WINDOW_HOURS = 72
EXPIRY_MAX_WINDOW_HOURS = 168
EXPIRY_SEAMLESS_GAP_HOURS = 12
SHOP_BADGE_LABELS = {'customer_service':'客服中心 / 消费者咨询', 'cancellations':'取消订单',
                     'refunds':'退货 / 退款', 'order_center':'订单管理'}
SHOP_BADGE_FRESH_MINUTES = 5
STRATEGY_REASON_LABELS = {"eligible_not_enrolled": "可报活动未报名",
                          "needs_price_adjustment": "待调价对齐"}


def init(db):
    db.executescript('''
    CREATE TABLE IF NOT EXISTS patrol_alert_clears(
      mall_id TEXT NOT NULL, alert_key TEXT NOT NULL, spu_id TEXT NOT NULL,
      kind TEXT NOT NULL, cleared_at TEXT NOT NULL, note TEXT NOT NULL,
      PRIMARY KEY(mall_id,alert_key));
    CREATE TABLE IF NOT EXISTS patrol_window_actions(
      id INTEGER PRIMARY KEY, mall_id TEXT NOT NULL, window_date TEXT NOT NULL,
      window_slot TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL,
      note TEXT NOT NULL, payload TEXT NOT NULL);
    ''')


def _mall(value):
    mall = str(value or '').strip()
    if not re.fullmatch(r'\d{1,40}', mall):
        raise ValueError('请选择有效店铺')
    return mall


def windows_for(now_shanghai=None):
    now = now_shanghai or datetime.now(SHANGHAI)
    if now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    now = now.astimezone(SHANGHAI)
    slot = 'morning' if 9 <= now.hour < 12 else 'afternoon' if 14 <= now.hour < 18 else ''
    return {'active': bool(slot), 'slot': slot, 'date': now.date().isoformat(),
            'timezone': 'Asia/Shanghai', 'now': now.isoformat(),
            'schedule': ['09:00–12:00', '14:00–18:00']}


def resolve_traffic_attention(product):
    """Resolve the latest official badge for patrol, including stale evidence."""
    status = product.get('trafficAttentionStatus')
    freshness = product.get('trafficAttentionFreshness') or {}
    if status in {'attention', 'clear'} and freshness.get('stale') is False:
        return status, False

    # The product view records the latest badge observation time even when
    # stale. Replay the strict resolver at that time to validate the same
    # batch, including explicit unknowns and conflicting SKU observations.
    latest = product_operations._time(freshness.get('captured'))
    if status != 'unknown' or freshness.get('stale') is not True or latest is None:
        return 'unknown', False

    rows = product.get('accelerators') or []
    result = product_operations.traffic_attention_state(rows, now=latest)
    if (result['status'] == 'unknown'
            or product_operations._time(result['freshness']['captured']) != latest):
        return 'unknown', False
    fields = ('trafficAttention', 'flowLimitStatus', 'trafficAttentionSource', 'trafficAttentionLabel')
    if any(row.get('siteName') == '美国站' and any(field in row for field in fields)
           and product_operations._time(row.get('_captured')) == latest
           and row.get('sourceUrl') != 'https://agentseller-us.temu.com/main/flux-analysis'
           for row in rows):
        return 'unknown', False
    return result['status'], True


def _product_skc_ids(product):
    return list(product.get('skcIds') or sorted({
        skc for sku in (product.get('skus') or [])
        if (skc := str(sku.get('skcId') or '').strip())
    }))


def _product_sku_fields(product):
    return {field: sorted({str(sku[key]) for sku in (product.get('skus') or []) if sku.get(key)})
            for field, key in (('skuIds', 'skuId'), ('skuCodes', 'skuCode'))}


def _product_category_fields(product):
    matched_preset = str(product.get('matchedPresetName') or '').strip()
    category_name = str(product.get('categoryName') or '').strip()
    platform_category_name = str(product.get('platformCategoryName') or '').strip()
    return {
        'matchedPresetName': matched_preset,
        'categoryName': category_name,
        'platformCategoryName': platform_category_name,
        'categoryLabel': matched_preset or category_name or platform_category_name or '未分类',
    }


def _product_alert_details(product, boost, from_stale):
    images = [url for url in (product.get('images') or []) if isinstance(url, str) and url.startswith('https://')]
    strategy = product.get('strategy') or {}
    return {k: product.get(k) for k in (
        'spuId', 'title', 'tags', 'activityStatus', 'acceleratorStatus', 'saleStatus', 'priceTier', 'priceTierLabel',
        'minDeclaredPrice', 'maxDeclaredPrice')} | _product_category_fields(product) | {
        'skcIds': _product_skc_ids(product),
        **_product_sku_fields(product),
        'acceleratorResolved': boost, 'acceleratorFromStale': from_stale,
        'imageUrl': images[0] if images else '', 'images': images[:3],
        'activityNames': product.get('activityNames') or [],
        'activitySoldOut': product.get('activitySoldOut') is True,
        'soldOutActivityNames': list(product.get('soldOutActivityNames') or []),
        'acceleratorStatusLabel': '流量长期加速中' if product.get('longTermBoost') else product_operations.BOOST_LABELS.get(boost, '待确认'),
        'activityStatusLabel': product.get('activityStatusLabel') or '',
        'saleStatusLabel': product.get('saleStatusLabel') or '',
        'minActivityPrice': strategy.get('minActivityPrice'), 'maxActivityPrice': strategy.get('maxActivityPrice'),
        'strategySummary': strategy.get('summary', '')}


def _prune_resolved_clears(connect, mall, kind, active_keys_by_spu, resolved_spus):
    """Delete cleared keys that are confirmed resolved or superseded so recurrence re-alerts."""
    if not active_keys_by_spu and not resolved_spus:
        return
    try:
        with connect() as db:
            rows = list(db.execute(
                'SELECT alert_key, spu_id FROM patrol_alert_clears WHERE mall_id=? AND kind=?',
                (mall, kind)))
            stale_keys = [
                key for key, spu in rows
                if (spu in active_keys_by_spu and key not in active_keys_by_spu[spu])
                or (spu in resolved_spus and spu not in active_keys_by_spu)
            ]
            if stale_keys:
                db.executemany(
                    'DELETE FROM patrol_alert_clears WHERE mall_id=? AND kind=? AND alert_key=?',
                    [(mall, kind, key) for key in stale_keys])
    except sqlite3.OperationalError:
        # Read-only DB connections (e.g. diagnostics) skip pruning safely.
        pass


HOT_TRAFFIC = '爆品流量待关注（疑似平台调价单）'
HOT_DECLINE = '爆品单量下降'
HOT_ACTIVITY_STOCK = '爆品活动库存不足'
HOT_REASON_ORDER = (HOT_TRAFFIC, HOT_DECLINE, HOT_ACTIVITY_STOCK)


def _hot_alert(product, attention):
    reasons, summary, details = [], [], {}
    if attention:
        reasons.append(HOT_TRAFFIC)
        summary.append('流量待关注，疑似平台调价单')
    decline = product.get('decline') or {}
    if decline.get('warning') is True:
        reasons.append(HOT_DECLINE)
        recent, baseline, drop = (decline.get(key) for key in ('recentAvg', 'baselineAvg', 'dropPct'))
        text = f'近3天日均 {recent:.1f} 笔，较前7天日均 {baseline:.1f} 笔下降 {round(drop)}%' if (
            recent is not None and baseline is not None and drop is not None) else HOT_DECLINE
        details['hotDeclineText'] = text
        summary.append(text)
    if product.get('hasLowActivityStock') is True:
        reasons.append(HOT_ACTIVITY_STOCK)
        rows = product.get('lowActivityStockSkus') or []
        lowest = min((row['remainingStock'] for row in rows if row.get('remainingStock') is not None), default=None)
        activity_threshold = product.get('activityStockThreshold', product.get('stockThreshold', 10))
        text = f"活动剩余库存不足 {activity_threshold} 件"
        if lowest == 0:
            text = f'活动库存已售罄（{len(rows)} 个规格，剩 0 件）'
        elif lowest is not None:
            text += f'（{len(rows)} 个规格，最低剩 {lowest} 件）'
        details['hotActivityStockText'] = text
        summary.append(text)
    return reasons, details | {'hotAlertSummary': '；'.join(summary)}


def _launch_ages(product, today):
    join_date = collector.parse_site_join_date(product.get('siteJoinDate'))
    created_date = collector.parse_site_join_date(product.get('productCreatedDate'))
    join_age = max(0, (today - join_date).days) if join_date else None
    created_age = max(0, (today - created_date).days) if created_date else None
    return join_age, created_age


def health_anomalies(connect, mall_id, data=None, now=None):
    mall = _mall(mall_id)
    data = data if data is not None else product_operations.state(connect, mall)
    now = now or datetime.now(SHANGHAI)
    if now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    today = now.astimezone(SHANGHAI).date()
    raw_items = []
    active_keys_by_spu = {}
    resolved_spus = {p['spuId'] for p in (data.get('trash') or []) if p.get('spuId')}
    for product in data['products']:
        if product.get('saleStatus') != 'on_sale':
            continue
        # The explicit official badge has its own queue, including after a
        # manual clear. Unknown evidence must not hide ordinary health alerts.
        attention = resolve_traffic_attention(product)[0] == 'attention'
        is_hot = product.get('isHot') is True
        long_term = product.get('longTermBoost') is True or product_operations.resolve_long_term_boost(product)[0]
        if attention and not is_hot and not long_term:
            continue
        activity = product.get('activityStatus')
        sold_out = product.get('activitySoldOut') is True
        only_scheduled = product.get('activityOnlyScheduled') is True
        has_live = product.get('hasLiveActivity', activity == 'enrolled')
        boost, from_stale = product_operations.resolve_effective_accelerator(product)
        join_age, _ = _launch_ages(product, today)
        strategy = product.get('strategy') or {}
        hot_reasons, hot_details = _hot_alert(product, attention) if is_hot else ([], {})
        reasons = list(hot_reasons)
        if activity == 'enrolled' and not attention and not long_term:
            if not has_live and sold_out:
                if boost == 'enabled':
                    reasons.append('无活动却有加速器')
                reasons.append('活动库存已售罄（仅待生效场次）')
            elif not has_live:
                if boost == 'enabled':
                    reasons.append('活动未生效却有加速器' if only_scheduled else '无活动却有加速器')
            elif product.get('fluxNewProductPending') is not True:
                if boost == 'unknown':
                    reasons.append('加速器状态无法确认')
                elif boost != 'enabled':
                    in_accelerator_grace = (
                        not is_hot
                        and join_age is not None
                        and 0 <= join_age <= NEW_LAUNCH_ACCEL_GRACE_DAYS
                        and activity == 'enrolled'
                        and has_live
                        and not sold_out
                        and boost == 'disabled'
                        and not from_stale
                    )
                    if not in_accelerator_grace:
                        reasons.append('有活动无加速器')
            if product.get('activityFreshness', {}).get('stale'):
                reasons.append('活动记录过期/可能误报')
            if has_live and strategy.get('presetMatched'):
                if product.get('priceTier') not in {'missing_price', 'unmatched'}:
                    if strategy.get('hasActivityBelowBare'):
                        reasons.append('活动价低于裸跑底线')
                    if boost not in {'enabled', 'unknown'} and not strategy.get('enrolledMatchesAllowedTier'):
                        reasons.append('不该报活动却已报名')
                if boost == 'enabled' and strategy.get('minActivityPrice') is not None:
                    if strategy.get('hasBoostPriceBelowFloorOrActivity'):
                        reasons.append('加速器申报价异常（低于活动价或底线）')
                    elif strategy.get('hasBoostPriceSpreadTooWide'):
                        reasons.append('加速器未压价到位')
        elif not long_term and not attention and activity == 'none':
            if boost == 'enabled':
                reasons.append('无活动却有加速器')
            if sold_out:
                reasons.append('活动库存已售罄')
        if not reasons:
            if (activity in {'none', 'enrolled'}
                    and not product.get('activityFreshness', {}).get('stale')
                    and boost in {'enabled', 'disabled'} and not from_stale):
                resolved_spus.add(product['spuId'])
            continue
        identity = [product['spuId'], activity, boost, from_stale, reasons]
        key = 'health:' + hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
        active_keys_by_spu.setdefault(product['spuId'], set()).add(key)
        hot_fields = {'isHot': True, 'hotReasons': hot_reasons, **hot_details} if hot_reasons else {}
        raw_items.append((key, _product_alert_details(product, boost, from_stale) | hot_fields | {
            'alertKey': key, 'kind': 'health', 'reasons': reasons, 'adsStatus': 'not_available',
            'priority': 'hot' if hot_reasons else 'normal'}))
    _prune_resolved_clears(connect, mall, 'health', active_keys_by_spu, resolved_spus)
    with connect() as db:
        cleared = {row[0] for row in db.execute(
            "SELECT alert_key FROM patrol_alert_clears WHERE mall_id=? AND kind='health'", (mall,))}
    items = [item | {'cleared': key in cleared} for key, item in raw_items]

    def priority(item):
        if item['cleared']:
            return (3, 0, item['spuId'])
        if item['priority'] == 'hot':
            return (0, HOT_REASON_ORDER.index(item['hotReasons'][0]), item['spuId'])
        if item.get('activitySoldOut') is True:
            return (1, 0 if item.get('acceleratorResolved') == 'enabled' else 1, item['spuId'])
        return (2, 0, item['spuId'])

    return sorted(items, key=priority)


def strategy_monitoring(connect, mall_id, data=None):
    mall = _mall(mall_id)
    data = data if data is not None else product_operations.state(connect, mall)
    by_spu = {}
    healthy_spus = set()
    resolved_spus = {p['spuId'] for p in (data.get('trash') or []) if p.get('spuId')}
    for product in data['products']:
        strategy = product.get('strategy') or {}
        if product.get('saleStatus') != 'on_sale':
            continue
        spu = product['spuId']
        if product_operations.resolve_long_term_boost(product)[0]:
            resolved_spus.add(spu)
            continue
        if not strategy.get('presetMatched'):
            continue
        if strategy.get('dualBoostHealthy'):
            healthy_spus.add(spu)
        activity = product.get('activityStatus')
        boost, from_stale = product_operations.resolve_effective_accelerator(product)
        categories = []
        if activity == 'none' and boost != 'enabled' and strategy.get('eligibleForActivity') is True:
            categories.append('eligible_not_enrolled')
        if product.get('needsPriceAdjustment') is True and activity != 'enrolled':
            categories.append('needs_price_adjustment')
        if categories:
            if spu not in by_spu:
                details = _product_alert_details(product, boost, from_stale) | {'categories': set()}
                # Keep the original preset value in the existing alert identity.
                by_spu[spu] = (details, product.get('matchedPresetName'))
            by_spu[spu][0]['categories'].update(categories)
        elif (activity in {'none', 'enrolled'}
              and not product.get('activityFreshness', {}).get('stale')
              and boost in {'enabled', 'disabled'} and not from_stale):
            resolved_spus.add(spu)

    raw_items = []
    active_keys_by_spu = {}
    counts = dict.fromkeys(STRATEGY_REASON_LABELS, 0)
    for spu, (item, original_preset_name) in by_spu.items():
        categories = [key for key in STRATEGY_REASON_LABELS if key in item['categories']]
        identity = [spu, categories, item['minDeclaredPrice'], item['maxDeclaredPrice'], original_preset_name]
        key = 'strategy:' + hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
        active_keys_by_spu.setdefault(spu, set()).add(key)
        raw_items.append((key, item | {'alertKey': key, 'kind': 'strategy', 'categories': categories,
                                       'reasons': [STRATEGY_REASON_LABELS[category] for category in categories]}))
        for category in categories:
            counts[category] += 1
    _prune_resolved_clears(connect, mall, 'strategy', active_keys_by_spu, resolved_spus)
    with connect() as db:
        cleared = {row[0] for row in db.execute(
            "SELECT alert_key FROM patrol_alert_clears WHERE mall_id=? AND kind='strategy'", (mall,))}
    items = [item | {'cleared': key in cleared} for key, item in raw_items]
    return {'items': items, 'unclearedCount': sum(not item['cleared'] for item in items),
            'counts': counts, 'dualBoostHealthyCount': len(healthy_spus)}


def long_term_boost_monitoring(connect, mall_id, data=None):
    mall = _mall(mall_id)
    data = data if data is not None else product_operations.state(connect, mall)
    items = []
    scopes = {
        'none': ('no_activity', '无活动已豁免'),
        'enrolled': ('enrolled', '已报活动'),
    }
    for product in data['products']:
        if product.get('saleStatus') != 'on_sale':
            continue
        long_term, _, days, end = product_operations.resolve_long_term_boost(product)
        if not long_term:
            continue
        scope, reason = scopes.get(product.get('activityStatus'), ('other', '活动状态待确认'))
        boost, from_stale = product_operations.resolve_effective_accelerator(product)
        items.append(_product_alert_details(product, boost, from_stale) | {
            'alertKey': 'long_term_boost:' + product['spuId'], 'kind': 'long_term_boost',
            'cleared': False, 'longTermBoost': True, 'acceleratorStatusLabel': '流量长期加速中',
            'exemptScope': scope, 'exemptReason': reason, 'reasons': [reason],
            'flowGrowDays': days, 'flowGrowEndTime': end, 'isHot': product.get('isHot') is True,
        })
    items.sort(key=lambda row: (row['exemptScope'] != 'no_activity', not row['isHot'], row['spuId']))
    return {
        'items': items, 'totalCount': len(items),
        'exemptedNoActivityCount': sum(item['exemptScope'] == 'no_activity' for item in items),
        'withActivityCount': sum(item['exemptScope'] == 'enrolled' for item in items),
        'otherActivityCount': sum(item['exemptScope'] == 'other' for item in items),
    }


def inventory_alerts(connect, mall_id, data=None):
    mall = _mall(mall_id)
    data = product_operations.state(connect, mall) if data is None else data
    if data.get('mallId', mall) != mall:
        raise ValueError('库存数据与当前店铺不一致')
    raw_items = []
    active_keys_by_spu = {}
    resolved_spus = {p['spuId'] for p in (data.get('trash') or []) if p.get('spuId')}
    on_sale = [product for product in data['products'] if product.get('saleStatus') == 'on_sale']
    for product in on_sale:
        active_skus = [sku for sku in (product.get('skus') or []) if not product_operations.is_unjoined_sku(sku)]
        warehouse = product.get('lowStockSkus') or []
        activity = product.get('lowActivityStockSkus') or []
        if not warehouse and not activity:
            has_observed_stock = (product.get('minAvailableStock') is not None
                                  or any(sku.get('availableStock') is not None for sku in active_skus))
            if has_observed_stock and not product.get('activityFreshness', {}).get('stale'):
                resolved_spus.add(product['spuId'])
            continue
        warehouse_threshold = product['stockThreshold']
        activity_threshold = product.get('activityStockThreshold', warehouse_threshold)
        types, reasons, buckets = [], [], []
        for kind, rows, field, label, threshold in (
                ('warehouse', warehouse, 'availableStock', '店铺可售库存', warehouse_threshold),
                ('activity', activity, 'remainingStock', '活动剩余库存', activity_threshold)):
            buckets.append(sorted((row['skcId'], row['skuId'], int(row[field] > 0)) for row in rows))
            if rows:
                types.append(kind)
                zero_count = sum(row[field] == 0 for row in rows) if kind == 'activity' else 0
                if zero_count == len(rows):
                    reasons.append(f'活动库存已售罄（剩 0 件，共 {len(rows)} 个规格）')
                elif zero_count:
                    reasons.append(f'活动库存已售罄（含 {zero_count} 个规格剩 0 件，共 {len(rows)} 个规格不足 {threshold} 件）')
                else:
                    reasons.append(f'{label}不足 {threshold} 件（{len(rows)} 个规格）')
        identity = [product['spuId'], warehouse_threshold]
        if activity_threshold != warehouse_threshold:
            identity.append(activity_threshold)
        identity.extend(buckets)
        key = 'inventory:' + hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
        active_keys_by_spu.setdefault(product['spuId'], set()).add(key)
        images = [url for url in product.get('images', []) if isinstance(url, str) and url.startswith('https://')]
        raw_items.append((key, {
            'spuId': product['spuId'], 'skcIds': _product_skc_ids(product), **_product_category_fields(product),
            **_product_sku_fields(product),
            'kind': 'inventory', 'alertKey': key, 'stockTypes': types,
            'lowStockSkus': warehouse, 'lowActivityStockSkus': activity,
            'minAvailableStock': product.get('minAvailableStock'),
            'minActivityRemainingStock': min((s['activeRemainingStock'] for s in active_skus
                                              if s.get('activeRemainingStock') is not None),
                                             default=min((r['remainingStock'] for r in activity), default=None)),
            'stockThreshold': warehouse_threshold, 'activityStockThreshold': activity_threshold,
            'stockSummary': '；'.join(reasons), 'reasons': reasons,
            'isHot': bool(product.get('isHot')), 'trackingStageLabel': product.get('trackingStageLabel', ''),
            'imageUrl': images[0] if images else '', 'images': images[:3]}))
    _prune_resolved_clears(connect, mall, 'inventory', active_keys_by_spu, resolved_spus)
    with connect() as db:
        cleared = {row[0] for row in db.execute(
            "SELECT alert_key FROM patrol_alert_clears WHERE mall_id=? AND kind='inventory'", (mall,))}
    items = [item | {'cleared': key in cleared} for key, item in raw_items]
    def minimum(value):
        return float('inf') if value is None else value
    items.sort(key=lambda item: (item['cleared'], not item['isHot'],
                                 item['minActivityRemainingStock'] != 0, item['minAvailableStock'] != 0,
                                 minimum(item['minActivityRemainingStock']), minimum(item['minAvailableStock']),
                                 item['spuId']))
    coverage = data.get('stockCoverage') or {'observedSkus': 0, 'missingSkus': 0, 'totalSkus': 0}
    return {'items': items, 'stockCoverage': coverage,
            'stockThreshold': data.get('stockThreshold', 10),
            'activityStockThreshold': data.get('activityStockThreshold', data.get('stockThreshold', 10)),
            'unclearedCount': sum(not item['cleared'] for item in items),
            'warehousePendingCount': sum(not item['cleared'] and 'warehouse' in item['stockTypes'] for item in items),
            'activityPendingCount': sum(not item['cleared'] and 'activity' in item['stockTypes'] for item in items),
            'soldOutActivityPendingCount': sum(not item['cleared'] and item['minActivityRemainingStock'] == 0
                                               for item in items),
            'hotPendingCount': sum(not item['cleared'] and item['isHot'] for item in items),
            'hotActivityPendingCount': sum(not item['cleared'] and item['isHot'] and 'activity' in item['stockTypes'] for item in items),
            'gap': '尚未采集到店铺可售库存（请重载 0.29.0 扩展并同步在售商品）；当前已先监控活动剩余库存'
            if on_sale and not coverage['observedSkus'] else ''}


def traffic_attention(connect, mall_id, data=None):
    mall = _mall(mall_id)
    data = data if data is not None else product_operations.state(connect, mall)
    products = [p for p in data['products'] if p.get('saleStatus') == 'on_sale']
    raw_items = []
    active_keys_by_spu = {}
    resolved_spus = {p['spuId'] for p in (data.get('trash') or []) if p.get('spuId')}
    known = sum(p.get('trafficAttentionStatus') in {'attention', 'clear'}
                and p.get('trafficAttentionFreshness', {}).get('stale') is False for p in products)
    attention_count = 0
    observed = sum(bool(p.get('trafficAttentionSource')) for p in products)
    stale = sum(bool(p.get('trafficAttentionSource'))
                and p.get('trafficAttentionFreshness', {}).get('stale') is True for p in products)
    for product in products:
        status, traffic_from_stale = resolve_traffic_attention(product)
        if status != 'attention':
            if status == 'clear' and not traffic_from_stale:
                resolved_spus.add(product['spuId'])
            continue
        attention_count += not traffic_from_stale
        key = 'traffic_attention:' + hashlib.sha256(json.dumps(
            [product['spuId'], 'temu_native_flow_limit_v1', 2], ensure_ascii=False).encode()).hexdigest()
        active_keys_by_spu.setdefault(product['spuId'], set()).add(key)
        images = [url for url in (product.get('images') or []) if isinstance(url, str) and url.startswith('https://')]
        boost, from_stale = product_operations.resolve_effective_accelerator(product)
        raw_items.append((key, {k: product.get(k) for k in ('spuId', 'tags', 'activityStatus', 'acceleratorStatus', 'saleStatus')}
                     | _product_category_fields(product) | {
            'alertKey': key, 'kind': 'traffic_attention', 'reasons': ['商品流量待关注'],
            'skcIds': _product_skc_ids(product),
            **_product_sku_fields(product),
            'isHot': bool(product.get('isHot')),
            'hotAlertSummary': '流量待关注，疑似平台调价单' if product.get('isHot') else '',
            'imageUrl': images[0] if images else '', 'images': images[:3],
            'activityNames': product.get('activityNames') or [], 'acceleratorResolved': boost,
            'acceleratorFromStale': from_stale,
            'acceleratorStatusLabel': product_operations.BOOST_LABELS.get(boost, '待确认'),
            'activityStatusLabel': product.get('activityStatusLabel') or '',
            'saleStatusLabel': product.get('saleStatusLabel') or '',
            'trafficAttentionFreshness': product.get('trafficAttentionFreshness'),
            'trafficAttentionFromStale': traffic_from_stale,
            'trafficAttentionSource': product_operations.TRAFFIC_ATTENTION_SOURCE,
            'flowLimitStatus': 2}))
    _prune_resolved_clears(connect, mall, 'traffic_attention', active_keys_by_spu, resolved_spus)
    with connect() as db:
        cleared = {row[0] for row in db.execute(
            'SELECT alert_key FROM patrol_alert_clears WHERE mall_id=? AND kind=?', (mall, 'traffic_attention'))}
    items = [item | {'cleared': key in cleared} for key, item in raw_items]
    items.sort(key=lambda item: not item['isHot'])
    new_pending = sum(
        p.get('fluxNewProductPending') is True
        and p.get('trafficAttentionStatus') == 'unknown'
        for p in products
    )
    eligible_total = len(products) - new_pending
    unknown = max(0, eligible_total - known)
    gap = ''
    if unknown:
        gap = f'还有 {unknown} 件在售商品的官方流量标记待确认，请更新加速器状态以补采'
        if new_pending:
            gap += f'（另有 {new_pending} 件新品待出流量页）'
    return {'items': items, 'available': known > 0 or eligible_total == 0, 'gap': gap,
            'unclearedCount': sum(not item['cleared'] for item in items),
            'coverage': {'total': len(products), 'observed': observed, 'fresh': known,
                         'attention': attention_count, 'clear': known - attention_count,
                          'unknown': unknown, 'stale': stale, 'newPending': new_pending}}


def shop_attention(connect, mall_id, now=None):
    mall = _mall(mall_id)
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    with connect() as db:
        exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collector_records'").fetchone()
        rows = list(db.execute("SELECT payload,captured FROM collector_records WHERE dataset='shop_alerts' AND mall_id=?", (mall,))) if exists else []
        cleared = {r[0] for r in db.execute("SELECT alert_key FROM patrol_alert_clears WHERE mall_id=? AND kind='shop_attention'", (mall,))}
    observations = {json.loads(r[0])['kind']:(json.loads(r[0]),r[1]) for r in rows}
    items = []
    for kind, label in SHOP_BADGE_LABELS.items():
        row, captured = observations.get(kind, ({}, ''))
        parsed = product_operations._time(captured)
        age = (now-parsed).total_seconds()/60 if parsed else None
        valid = bool(row and row.get('source')=='temu_sidebar_badge_v1' and age is not None and 0<=age<=SHOP_BADGE_FRESH_MINUTES)
        status = row.get('status','unknown') if valid else 'unknown'
        # Only a visible parent dot not explained by the requested leaf menus
        # needs a fourth, explicitly unclassified order warning.
        if kind=='order_center' and row.get('status')!='attention':
            continue
        episode = row.get('episodeStartedAt') or captured
        key = 'shop_attention:' + hashlib.sha256(json.dumps([kind,episode]).encode()).hexdigest()
        if status=='attention':
            message = ('客服中心显示红点，请核对消费者咨询或客服待办' if kind=='customer_service' and row.get('evidence')=='group_badge'
                       else '订单管理显示红点，具体待办需进入后台核对' if kind=='order_center'
                       else '消费者咨询显示待回复提醒' if kind=='customer_service'
                       else label+'显示待处理提醒')
        elif status=='clear':
            message = '已核对菜单，未发现待处理红点'
        else:
            message = ('上次检测到红点；当前数据已过期，请重新核对' if row.get('status')=='attention' and not valid
                       else '采集已过期，请保持后台页面打开以重新核对' if captured and not valid
                       else '尚未收到采集结果，请检查助手版本并保持商家后台页面打开' if not captured
                       else '菜单自动核对尚未取得明确结果；请保持后台登录，助手会继续核对')
        items.append({'alertKey':key,'kind':'shop_attention','badgeKind':kind,'spuId':'','label':label,
                      'status':status,'lastStatus':row.get('status'),'count':row.get('count') if status!='unknown' else None,
                      'countLowerBound':row.get('countLowerBound',False) if status=='attention' else False,
                      'indicatorOnly':status=='attention' and row.get('count') is None,
                      'cleared':status=='attention' and key in cleared,'message':message,
                      'sourceUrl':row.get('sourceUrl') or '', 'targetUrl':row.get('targetUrl') or '',
                      'captured':captured,'stale':not valid,'ageMinutes':round(age,1) if age is not None else None})
    return {'items':items,'unclearedCount':sum(i['status']=='attention' and not i['cleared'] for i in items),
            'unknownCount':sum(i['status']=='unknown' for i in items),'freshnessMinutes':SHOP_BADGE_FRESH_MINUTES}


def _collector_source_freshness(connect, mall, now=None):
    now = now or datetime.now(timezone.utc)
    sources = {}
    with connect() as db:
        exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collector_records'").fetchone()
        if not exists:
            return sources
        for dataset in ('flow', 'ads'):
            latest_valid = ''
            has_history = False
            rows = db.execute('''SELECT payload, captured FROM collector_records
                                 WHERE dataset=? AND mall_id=? ORDER BY captured DESC''', (dataset, mall))
            for payload, captured in rows:
                has_history = True
                try:
                    row = json.loads(payload)
                except (ValueError, TypeError):
                    continue
                if not isinstance(row, dict) or not captured:
                    continue
                if dataset == 'flow':
                    data = row.get('data')
                    response = data.get('response') if isinstance(data, dict) else None
                    if not isinstance(response, dict) or response.get('errorCode') not in (None, 1000000, 0):
                        continue
                    values = response.get('result')
                else:
                    if row.get('response_ok') is not True:
                        continue
                    values = row.get('values')
                if isinstance(values, dict) and values:
                    latest_valid = captured
                    break
            sources[dataset] = {**product_operations.freshness(latest_valid, now),
                                'accurate': bool(latest_valid), 'hasHistory': has_history}
    return sources


def order_deadlines(connect, mall):
    # Read membership and rows in the same transaction, including a confirmed empty scan.
    with connect() as db:
        if not db.in_transaction:
            db.execute('BEGIN')
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collector_snapshots'").fetchone():
            return None
        snapshot = db.execute("""SELECT captured,row_count FROM collector_snapshots
                                 WHERE dataset='order_deadlines' AND mall_id=?""", (mall,)).fetchone()
        if not snapshot:
            return None
        rows = [json.loads(row['payload']) for row in collector.current_records(db, 'order_deadlines', mall)]
        if len(rows) != snapshot['row_count']:
            return None
        return {'captured': snapshot['captured'], 'items': [row for row in rows if row['stage'] != 'closed']}


def new_launch_monitoring(connect, mall_id, data=None, now=None):
    """Track the mutually exclusive stages of recently launched products."""
    mall = _mall(mall_id)
    data = data if data is not None else product_operations.state(connect, mall)
    now = now or datetime.now(SHANGHAI)
    if now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    today = now.astimezone(SHANGHAI).date()
    counts = dict.fromkeys(('stuck_unjoined', 'needs_accelerator', 'needs_activity', 'waiting_flux'), 0)
    items = []
    graduated_count = 0

    for product in data.get('products') or []:
        if product.get('saleStatus') != 'on_sale':
            continue
        join_age, created_age = _launch_ages(product, today)
        activity = product.get('activityStatus')
        has_live = product.get('hasLiveActivity', activity == 'enrolled')
        sold_out = product.get('activitySoldOut') is True
        boost, from_stale = product_operations.resolve_effective_accelerator(product)
        long_term = product.get('longTermBoost') is True or product_operations.resolve_long_term_boost(product)[0]
        in_launch_window = join_age is not None and 0 <= join_age <= NEW_LAUNCH_WINDOW_DAYS
        graduated = (
            in_launch_window
            and activity == 'enrolled'
            and (boost == 'enabled' or long_term)
        )
        if graduated:
            graduated_count += 1
        if long_term:
            continue

        unjoined = int(product.get('unjoinedSkuCount') or 0)
        flux_pending = product.get('fluxNewProductPending') is True
        strategy = product.get('strategy') or {}
        price_tier = product.get('priceTier') or ''
        non_activity_tier = (
            price_tier in NEW_LAUNCH_NON_ACTIVITY_TIERS
            and strategy.get('eligibleForActivity') is not True
        )
        in_new_window = (
            (join_age is not None and 0 <= join_age <= NEW_LAUNCH_WINDOW_DAYS)
            or (join_age is None and created_age is not None and 0 <= created_age <= NEW_LAUNCH_WINDOW_DAYS)
        )
        stage = ''
        action_hint = ''
        in_grace_window = False
        if (unjoined > 0 and (flux_pending or in_new_window)) or (
            flux_pending
            and activity != 'enrolled'
            and created_age is not None
            and created_age > NEW_LAUNCH_ACCEL_GRACE_DAYS
        ):
            stage = 'stuck_unjoined'
            if unjoined > 0:
                action_hint = f'含 {unjoined} 个规格未加站，请核查或催加站'
            else:
                action_hint = f'上架已 {created_age} 天仍未出流量页且未报活动，疑卡加站'
        elif (
            join_age is not None
            and 0 <= join_age <= NEW_LAUNCH_WINDOW_DAYS
            and not flux_pending
            and activity == 'enrolled'
            and has_live
            and not sold_out
            and boost == 'disabled'
        ):
            stage = 'needs_accelerator'
            in_grace_window = join_age <= NEW_LAUNCH_ACCEL_GRACE_DAYS
            action_hint = (
                f'刚加站 {join_age} 天 · 流量页已出数，立即可开加速器'
                if in_grace_window
                else f'加站已 {join_age} 天 · 已升级健康预警，请尽快开加速器'
            )
        elif (
            activity == 'none'
            and not non_activity_tier
            and (
                join_age is not None and 0 <= join_age <= NEW_LAUNCH_WINDOW_DAYS
                or join_age is None and created_age is not None and 0 <= created_age <= NEW_LAUNCH_WINDOW_DAYS
            )
        ):
            stage = 'needs_activity'
            if join_age is not None:
                action_hint = f'已加站 {join_age} 天 · 立即可报活动'
            else:
                action_hint = f'刚上架 {created_age} 天 · 关注加站并及时报活动'
        elif flux_pending and activity == 'enrolled':
            stage = 'waiting_flux'
            waiting_long = created_age is not None and created_age >= 3
            action_hint = (
                f'已报活动 · 已等 {created_age} 天仍未出流量页，建议核查'
                if waiting_long
                else '已报活动 · 等出流量页后开加速器'
            )

        if not stage:
            continue
        counts[stage] += 1
        details = _product_alert_details(product, boost, from_stale)
        items.append(details | {
            'alertKey': f'new_launch:{product.get("spuId", "")}:{stage}',
            'kind': 'new_launch',
            'stage': stage,
            'stageLabel': {
                'stuck_unjoined': '疑卡加站 / 未加站',
                'needs_accelerator': '立即可开加速器',
                'needs_activity': '待报活动',
                'waiting_flux': '已报活动 · 等出流量页',
            }[stage],
            'actionHint': action_hint,
            'reasons': [action_hint],
            'joinAge': join_age,
            'createdAge': created_age,
            'siteJoinDate': product.get('siteJoinDate') or '',
            'productCreatedDate': product.get('productCreatedDate') or '',
            'activity': activity,
            'hasLiveActivity': bool(has_live),
            'fluxNewProductPending': flux_pending,
            'unjoinedSkuCount': unjoined,
            'inGraceWindow': in_grace_window,
            'cleared': False,
        })

    stage_order = {'stuck_unjoined': 0, 'needs_accelerator': 1, 'needs_activity': 2, 'waiting_flux': 3}

    def sort_key(item):
        stage = item['stage']
        if stage == 'stuck_unjoined':
            return (0, -int(item.get('unjoinedSkuCount') or 0), -int(item.get('createdAge') if item.get('createdAge') is not None else -1), item['spuId'])
        if stage == 'needs_accelerator':
            return (1, not item.get('inGraceWindow', False), -int(item.get('joinAge') if item.get('joinAge') is not None else -1), item['spuId'])
        if stage == 'needs_activity':
            return (2, item.get('joinAge') is None, -int(item.get('joinAge') if item.get('joinAge') is not None else item.get('createdAge') if item.get('createdAge') is not None else -1), item['spuId'])
        return (stage_order[stage], not (item.get('createdAge') is not None and item['createdAge'] >= 3), -int(item.get('createdAge') if item.get('createdAge') is not None else -1), item['spuId'])

    items.sort(key=sort_key)
    actionable_count = counts['stuck_unjoined'] + counts['needs_accelerator'] + counts['needs_activity']
    return {
        'windowDays': NEW_LAUNCH_WINDOW_DAYS,
        'accelGraceDays': NEW_LAUNCH_ACCEL_GRACE_DAYS,
        'items': items,
        'counts': counts,
        'actionableCount': actionable_count,
        'waitingFluxCount': counts['waiting_flux'],
        'totalCount': len(items),
        'graduatedCount': graduated_count,
    }


def _expiry_time(value):
    parsed = product_operations._time(value)
    return parsed.astimezone(SHANGHAI) if parsed else None


def _expiry_name(row):
    return str(row.get('activityName') or row.get('activityTypeName') or row.get('name')
               or row.get('sessionName') or row.get('enrollId') or '').strip()


def _expiry_action_hint(expiry_type, remaining_hours, has_schedule_gap=False):
    if remaining_hours <= 0:
        prefix = '已到期'
    elif remaining_hours <= 24:
        prefix = '24 小时内到期，需立即处理'
    elif remaining_hours <= 48:
        prefix = '48 小时内到期，请尽快处理'
    elif remaining_hours <= 72:
        prefix = '3 天内到期，请提前续接'
    else:
        prefix = '7 天内到期，请提前安排'
    if expiry_type == 'activity':
        if has_schedule_gap:
            return prefix + '，已报下一期但中间存在断档，需补报过渡期活动'
        return prefix + '，请报下一期活动保持连续'
    return prefix + '，请及时续开流量加速器'


def expiry_monitoring(connect, mall_id, data=None, now=None):
    """Return on-sale products whose activities or accelerators expire soon."""
    mall = _mall(mall_id)
    data = data if data is not None else product_operations.state(connect, mall)
    now = now or datetime.now(SHANGHAI)
    if now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    now = now.astimezone(SHANGHAI)
    items = []
    linked_activity_count = 0
    for product in data.get('products') or []:
        if product.get('saleStatus') != 'on_sale':
            continue
        spu = str(product.get('spuId') or '')
        if not spu:
            continue
        activities = []
        for sku in product.get('skus') or []:
            for activity in sku.get('activities') or []:
                if isinstance(activity, dict):
                    activities.append(activity)
        current_rows = []
        for activity in activities:
            end_dt = _expiry_time(activity.get('sessionEndTime'))
            status = activity.get('status')
            is_current = (
                activity.get('isLive') is True
                or (activity.get('isLive') is None and status in {'active', 'exit_review'})
                or status == 'sold_out'
            )
            if end_dt and is_current:
                current_rows.append((end_dt, activity))
        if current_rows:
            current_end = max(row[0] for row in current_rows)
            remaining_hours = round((current_end - now).total_seconds() / 3600, 1)
            if -24 <= remaining_hours <= EXPIRY_MAX_WINDOW_HOURS:
                expiring_names = sorted({name for end, row in current_rows if end == current_end
                                         for name in [_expiry_name(row)] if name})
                seamless_limit = current_end + timedelta(hours=EXPIRY_SEAMLESS_GAP_HOURS)
                future_rows = []
                seamless = False
                for activity in activities:
                    if activity.get('status') not in {'scheduled', 'active'}:
                        continue
                    end_dt = _expiry_time(activity.get('sessionEndTime'))
                    if not end_dt or end_dt <= seamless_limit:
                        continue
                    start_dt = _expiry_time(activity.get('sessionStartTime'))
                    future_rows.append((end_dt, start_dt, activity))
                    if start_dt is None or start_dt <= seamless_limit:
                        seamless = True
                if seamless:
                    linked_activity_count += 1
                else:
                    future_names = sorted({_expiry_name(row) for _, _, row in future_rows if _expiry_name(row)})
                    has_schedule_gap = bool(future_rows and any(start is not None and start > seamless_limit
                                                                 for _, start, _ in future_rows))
                    action_hint = _expiry_action_hint('activity', remaining_hours, has_schedule_gap)
                    boost, from_stale = product_operations.resolve_effective_accelerator(product)
                    items.append(_product_alert_details(product, boost, from_stale) | {
                        'alertKey': f'expiry:activity:{spu}', 'kind': 'expiry',
                        'expiryType': 'activity', 'expiryTypeLabel': '活动临期未续接',
                        'expiresAt': current_end.isoformat(),
                        'expiresLabel': current_end.strftime('%Y-%m-%d %H:%M'),
                        'expiresDate': current_end.strftime('%Y-%m-%d'),
                        'remainingHours': remaining_hours, 'urgent': remaining_hours <= 24,
                        'expiringNames': expiring_names, 'futureNames': future_names,
                        'hasScheduleGap': has_schedule_gap, 'flowGrowDays': None,
                        'orders7d': int(product.get('orders7d') or 0),
                        'isHot': bool(product.get('isHot')), 'actionHint': action_hint,
                        'reasons': [action_hint], 'cleared': False,
                    })

        boost, from_stale = product_operations.resolve_effective_accelerator(product)
        long_term = product.get('longTermBoost') is True or product_operations.resolve_long_term_boost(product)[0]
        if boost == 'enabled' and not long_term:
            accelerator_end = _expiry_time(product.get('acceleratorEndTime'))
            if accelerator_end is None:
                enabled_rows = [row for row in product.get('accelerators') or []
                                if row.get('status') == 'enabled']
                ends = [_expiry_time(row.get('flowGrowEndTime')) for row in enabled_rows]
                accelerator_end = max((end for end in ends if end), default=None)
            if accelerator_end is not None:
                remaining_hours = round((accelerator_end - now).total_seconds() / 3600, 1)
                if -24 <= remaining_hours <= EXPIRY_MAX_WINDOW_HOURS:
                    action_hint = _expiry_action_hint('accelerator', remaining_hours)
                    items.append(_product_alert_details(product, boost, from_stale) | {
                        'alertKey': f'expiry:accelerator:{spu}', 'kind': 'expiry',
                        'expiryType': 'accelerator', 'expiryTypeLabel': '加速器临期到期',
                        'expiresAt': accelerator_end.isoformat(),
                        'expiresLabel': accelerator_end.strftime('%Y-%m-%d %H:%M'),
                        'expiresDate': accelerator_end.strftime('%Y-%m-%d'),
                        'remainingHours': remaining_hours, 'urgent': remaining_hours <= 24,
                        'expiringNames': [], 'futureNames': [], 'hasScheduleGap': False,
                        'flowGrowDays': product.get('acceleratorGrowDays'),
                        'orders7d': int(product.get('orders7d') or 0),
                        'isHot': bool(product.get('isHot')), 'actionHint': action_hint,
                        'reasons': [action_hint], 'cleared': False,
                    })

    items.sort(key=lambda item: (item['remainingHours'] > 24, item['remainingHours'],
                                 not item['isHot'], -item['orders7d'],
                                 item['expiryType'] != 'activity', item['spuId']))
    activity_items = [item for item in items if item['expiryType'] == 'activity']
    accelerator_items = [item for item in items if item['expiryType'] == 'accelerator']
    default_items = [item for item in items if item['remainingHours'] <= EXPIRY_DEFAULT_WINDOW_HOURS]
    urgent = [item for item in items if item['remainingHours'] <= 24]
    return {
        'defaultWindowHours': EXPIRY_DEFAULT_WINDOW_HOURS,
        'maxWindowHours': EXPIRY_MAX_WINDOW_HOURS,
        'items': items,
        'counts': {
            'defaultTotal': len(default_items),
            'defaultActivity': sum(item['expiryType'] == 'activity' for item in default_items),
            'defaultAccelerator': sum(item['expiryType'] == 'accelerator' for item in default_items),
            'urgent24h': len(urgent),
            'urgent24hActivity': sum(item['expiryType'] == 'activity' for item in urgent),
            'urgent24hAccelerator': sum(item['expiryType'] == 'accelerator' for item in urgent),
            'total7d': len(items), 'activity7d': len(activity_items),
            'accelerator7d': len(accelerator_items), 'linkedActivityCount': linked_activity_count,
        },
    }


def snapshot(connect, mall_id, now=None, *, refresh=None):
    mall = _mall(mall_id)
    now = now or datetime.now(SHANGHAI)
    if now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    now = now.astimezone(SHANGHAI)
    ops = product_operations.dashboard_view(connect, mall, now.astimezone(timezone.utc), refresh)
    sources = dict(ops.get('sources') or {})
    sources.update(_collector_source_freshness(connect, mall, now.astimezone(timezone.utc)))
    health = health_anomalies(connect, mall, data=ops, now=now)
    traffic = traffic_attention(connect, mall, data=ops)
    shop = shop_attention(connect, mall, now)
    if refresh is not None:
        for source in sources.values():
            refresh.capture(source.get("captured"))
        for item in shop["items"]:
            refresh.capture(item["captured"], SHOP_BADGE_FRESH_MINUTES)
    strategy = strategy_monitoring(connect, mall, data=ops)
    long_term = long_term_boost_monitoring(connect, mall, data=ops)
    inventory = inventory_alerts(connect, mall, data=ops)
    new_launch = new_launch_monitoring(connect, mall, data=ops, now=now)
    expiry = expiry_monitoring(connect, mall, data=ops, now=now)
    window = windows_for(now)
    uncleared_health = [item for item in health if not item['cleared']]
    hot_traffic = {item['spuId'] for item in uncleared_health if HOT_TRAFFIC in item.get('hotReasons', [])}
    pending = len(uncleared_health)
    pending += sum(not item['cleared'] and item['spuId'] not in hot_traffic for item in traffic['items'])
    pending += shop['unclearedCount']
    pending += inventory['warehousePendingCount']
    return {'success': True, 'mallId': mall, 'generatedAt': ops.get('generatedAt') or window['now'],
            'sources': sources,
            'health': {'items': health, 'unclearedCount': len(uncleared_health),
                       'hotUnclearedCount': sum(item['priority'] == 'hot' for item in uncleared_health)},
            'orderDeadlines': order_deadlines(connect, mall),
            'trafficAttention': traffic, 'shopAttention':shop, 'strategyMonitoring': strategy, 'window': window,
            'inventoryMonitoring': inventory, 'longTermBoostMonitoring': long_term,
            'newLaunchMonitoring': new_launch, 'expiryMonitoring': expiry, 'pending': pending,
            # warnModal: any uncleared alerts (dismissible UI). forceModal kept as alias for older clients.
            'warnModal': pending > 0, 'forceModal': pending > 0}


def _record(db, mall, action, note, payload):
    window = windows_for()
    db.execute('INSERT INTO patrol_window_actions(mall_id,window_date,window_slot,action,created_at,note,payload) VALUES(?,?,?,?,?,?,?)',
               (mall, window['date'], window['slot'], action, window['now'], note, json.dumps(payload, ensure_ascii=False)))


def clear_alert(body, connect, now=None):
    mall = _mall(body.get('mall_id'))
    kind = body.get('kind')
    if kind == 'health':
        items = health_anomalies(connect, mall)
    elif kind == 'traffic_attention':
        items = traffic_attention(connect, mall)['items']
    elif kind == 'strategy':
        items = strategy_monitoring(connect, mall)['items']
    elif kind == 'inventory':
        items = inventory_alerts(connect, mall)['items']
    elif kind == 'shop_attention':
        items = [item for item in shop_attention(connect, mall, now=now)['items'] if item['status'] == 'attention']
    else:
        raise ValueError('无效预警类型')
    item = next((i for i in items if i['alertKey'] == body.get('alert_key') and i['spuId'] == str(body.get('spu_id', ''))), None)
    if not item:
        raise ValueError('预警已变化，请刷新后核对')
    note = str(body.get('note') or '')[:2000]
    with connect() as db:
        db.execute('INSERT OR REPLACE INTO patrol_alert_clears VALUES(?,?,?,?,?,?)',
                   (mall, item['alertKey'], item['spuId'], kind, windows_for()['now'], note))
        _record(db, mall, 'clear', note, {'alertKey': item['alertKey'], 'spuId': item['spuId'], 'kind': kind})
    return {'success': True}


def record_patrol(body, connect):
    mall = _mall(body.get('mall_id'))
    action = body.get('action', 'acknowledge')
    if action not in {'acknowledge', 'open'}:
        raise ValueError('无效巡店动作')
    with connect() as db:
        _record(db, mall, action, str(body.get('note') or '')[:2000], {})
    return {'success': True, 'window': windows_for()}
