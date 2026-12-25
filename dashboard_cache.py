"""Bounded, process-local dashboard views. Never persist cached response bodies."""
import sys
import threading
from collections import OrderedDict
from concurrent.futures import Future
from dataclasses import dataclass


PRODUCT_DATASETS = {'products', 'activities', 'accelerators', 'orders', 'catalog', 'marks'}
PATROL_DATASETS = PRODUCT_DATASETS | {'patrol', 'shop_alerts', 'order_deadlines', 'flow', 'ads'}
TRACKING_DATASETS = PRODUCT_DATASETS | {'ads'}


def revision(db, mall, datasets):
    # One statement reads both global configuration and shop-local versions
    # from the same SQLite snapshot. '*' dataset totals never invalidate shops.
    rows = db.execute("""SELECT dataset, version FROM collector_revisions
                         WHERE scope=? OR (scope='*' AND dataset='shared')
                         ORDER BY dataset""", (mall,))
    return tuple((name, version) for name, version in rows if name in datasets or name == 'shared')


def install_triggers(db):
    """Non-collector writers also invalidate views in the transaction that changes them."""
    sources = {
        'patrol_alert_clears': 'patrol', 'patrol_window_actions': 'patrol',
        'product_tracking_marks': 'marks', 'activity_evidence_snapshots': 'catalog',
        'price_review_records': 'catalog', 'activity_settings': 'catalog', 'settings': 'shared',
    }
    # State responses are a whole-database view.  A single global revision is
    # cheaper and safer than trying to infer which state arrays a writer may
    # have touched.  Partial test databases are supported by installing only
    # triggers for tables that actually exist.
    revision_table = db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='collector_revisions'"
    ).fetchone()
    if not revision_table:
        return
    db.execute("INSERT OR IGNORE INTO collector_revisions VALUES('*','state',0)")
    state_sources = (
        'facts', 'batches', 'entries', 'catalog', 'collections',
        'traffic', 'traffic_captures', 'collector_records', 'collector_shops', 'settings',
    )
    for table in state_sources:
        exists = db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
        ).fetchone()
        if not exists:
            continue
        for event in ('INSERT', 'UPDATE', 'DELETE'):
            row = 'OLD' if event == 'DELETE' else 'NEW'
            condition = ''
            if table == 'collector_records':
                condition = f"WHEN {row}.dataset='products'"
            elif table == 'settings':
                condition = f"WHEN {row}.key <> 'collector_last_attempt'"
            trigger = f'dashboard_state_{table}_{event}'
            if table in ('collector_records', 'settings'):
                db.execute(f'DROP TRIGGER IF EXISTS {trigger}')
            db.execute(f"""CREATE TRIGGER IF NOT EXISTS {trigger}
                AFTER {event} ON {table} {condition}
                BEGIN
                  UPDATE collector_revisions SET version=version+1
                   WHERE scope='*' AND dataset='state';
                END""")

    for table, dataset in sources.items():
        exists = db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
        ).fetchone()
        if not exists:
            continue
        for event in ('INSERT', 'UPDATE', 'DELETE'):
            row = 'OLD' if event == 'DELETE' else 'NEW'
            scope = f'{row}.mall_id'
            condition = ''
            if table == 'settings':
                scope = "'*'"
                condition = f"WHEN {row}.key <> 'collector_last_attempt'"
            elif table == 'activity_settings':
                key = f'{row}.id'
                suffix = f"substr({key},instr({key},':')+1)"
                scope = f"""CASE
                    WHEN {key} GLOB 'preset:*:*' THEN substr({suffix},1,instr({suffix},':')-1)
                    WHEN {key} GLOB 'product_rules:*' OR {key} GLOB 'tracking_settings:*'
                      OR {key} GLOB 'default:*' OR {key} GLOB 'active_preset:*' THEN {suffix}
                    ELSE '*' END"""
            db.execute(f"""CREATE TRIGGER IF NOT EXISTS dashboard_{table}_{event}
                AFTER {event} ON {table} {condition}
                BEGIN
                  INSERT INTO collector_revisions VALUES(
                    {scope}, CASE WHEN ({scope})='*' THEN 'shared' ELSE '{dataset}' END, 1)
                  ON CONFLICT(scope,dataset) DO UPDATE SET version=version+1;
                END""")


def footprint(value):
    """Conservative size for nested aggregates, including Sales objects and their fields."""
    size = sys.getsizeof(value)
    if isinstance(value, dict):
        return size + sum(footprint(k) + footprint(v) for k, v in value.items())
    if isinstance(value, (list, tuple, set)):
        return size + sum(footprint(item) for item in value)
    if hasattr(value, '__dict__'):
        return size + footprint(vars(value))
    return size


@dataclass(frozen=True)
class Entry:
    value: object
    start: object = None
    until: object = None

    def valid(self, now):
        return self.start is None or self.start <= now < self.until


class BoundedCache:
    """Single producer per key. Do not hold the cache lock during I/O or computation."""

    def __init__(self, max_bytes=24 * 1024 * 1024, max_entries=64):
        self.max_bytes = max_bytes
        self.max_entries = max_entries
        self.bytes = 0
        self.items = OrderedDict()
        self.pending = {}
        self.lock = threading.Lock()

    def get(self, key, build, now=None):
        with self.lock:
            cached = self.items.get(key)
            if cached and cached[0].valid(now):
                self.items.move_to_end(key)
                return cached[0]
            future = self.pending.get(key)
            if future is None:
                future = self.pending[key] = Future()
                owner = True
            else:
                owner = False
        if not owner:
            result = future.result()
            # A time-based status may change while another request is computing.
            if result.start is not None and now >= result.until and now != result.start:
                return self.get(key, build, now)
            return result
        try:
            entry = build()
            size = footprint(entry.value) + footprint(key) + 256
            with self.lock:
                previous = self.items.pop(key, None)
                if previous:
                    self.bytes -= previous[1]
                if size <= self.max_bytes and entry.valid(now):
                    self.items[key] = entry, size
                    self.bytes += size
                    while self.bytes > self.max_bytes or len(self.items) > self.max_entries:
                        self.bytes -= self.items.popitem(last=False)[1][1]
                del self.pending[key]
            future.set_result(entry)
            return entry
        except BaseException as error:
            with self.lock:
                self.pending.pop(key, None)
            future.set_exception(error)
            raise


class ViewCache:
    """A request can only share computations read at the same database revision."""

    def __init__(self, cache, identity, encode):
        self.cache = cache
        self.identity = identity
        self.encode = encode

    def aggregate(self, db, mall, dataset, day, build):
        version = db.execute("SELECT version FROM collector_revisions WHERE scope=? AND dataset=?",
                             (mall, dataset)).fetchone()
        key = (self.identity, mall, dataset, version[0] if version else 0, day)
        return self.cache.get(key, lambda: Entry(build())).value
