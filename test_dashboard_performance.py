"""Dashboard protocol, storage and concurrency tests against private databases."""
import gzip
import http.client
import json
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import backend
import collector
import collector_control
import dashboard_cache
import product_operations
import product_tracking


def upload(mall, path='/api/client/products/upload', rows=None, batch='a'):
    return {'id': batch * 64, 'path': path, 'observed_at': datetime.now(timezone.utc).isoformat(),
            'body': {'mall_id': mall, 'source_mall_id': mall, 'rows': rows or []}}


class DashboardTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(backend, 'DATA', self.folder))
        backend.init()
        self.server = backend.BoundedThreadingHTTPServer(('127.0.0.1', 0), backend.Handler)
        thread = threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 3)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, path, headers=None, body=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=6)
        try:
            conn.request('POST' if body is not None else 'GET', '/api/' + path, body, headers or {})
            response = conn.getresponse()
            return response.status, response.headers, response.read()
        finally:
            conn.close()

    def test_duplicate_and_alert_only_change_the_right_shop_and_dataset(self):
        paths = ['patrol/health?mall_id=11', 'patrol/health?mall_id=22', 'features/product-status?mall_id=11']
        header = 'X-Workbench-Revision'
        revisions = [self.request(path, {header: 'initial'})[1][header] for path in paths]
        envelope = upload('11', '/api/client/shop-alerts', [{
            'kind': 'refunds', 'status': 'attention', 'count': 1, 'evidence': 'leaf',
            'source': 'temu_sidebar_badge_v1', 'sourceUrl': 'https://agentseller.temu.com/main',
            'targetUrl': 'https://agentseller.temu.com/refunds',
        }])
        collector.ingest(envelope, backend.connect, record_attempt=True)
        self.assertTrue(collector.ingest(envelope, backend.connect, record_attempt=True)['duplicate'])
        with backend.connect() as db:
            versions = dict(db.execute("SELECT scope,version FROM collector_revisions WHERE dataset='shop_alerts'"))
            self.assertEqual(versions, {'*': 1, '11': 1})
            attempt = db.execute("SELECT value FROM settings WHERE key='collector_last_attempt'").fetchone()[0]
            self.assertEqual(json.loads(attempt)['status'], 'accepted')
        statuses = [self.request(path, {header: rev})[0] for path, rev in zip(paths, revisions)]
        self.assertEqual(statuses, [200, 204, 204])
        product_tracking.save_settings({'mall_id': '11', 'new_product_days': 22}, backend.connect)
        self.assertEqual(self.request(paths[1], {header: revisions[1]})[0], 204)
        self.assertEqual(self.request(paths[2], {header: revisions[2]})[0], 200)

    def test_serialization_and_sensitive_key_filter_precede_writer_lock(self):
        original = json.dumps
        connection = None
        bulk_encodes = []

        @contextmanager
        def connect():
            nonlocal connection
            with backend.connect() as db:
                connection = db
                yield db

        def checked(value, **kwargs):
            if isinstance(value, dict) and ('spuId' in value or isinstance(value.get('rows'), list)):
                self.assertFalse(connection and connection.in_transaction)
                bulk_encodes.append(value)
            return original(value, **kwargs)

        envelope = upload('11', rows=[{'spuId': '12', 'skcId': '34', 'title': '测试',
                                       'properties': {'Cookie': 'hidden', 'size': 'XL'}}])
        envelope['body']['requestHeaders'] = {'authorization': 'hidden'}
        with patch.object(collector.json, 'dumps', side_effect=checked):
            collector.ingest(envelope, connect, record_attempt=True)
        self.assertEqual(len(bulk_encodes), 2)
        with backend.connect() as db:
            archived = db.execute("SELECT body FROM collector_payloads").fetchone()[0]
            self.assertNotIn('hidden', archived)
            self.assertEqual(json.loads(archived)['rows'][0]['properties'], {'size': 'XL'})
            self.assertEqual(db.execute('PRAGMA busy_timeout').fetchone()[0], 15000)
            self.assertEqual(db.execute('PRAGMA synchronous').fetchone()[0], 1)

    def test_singleflight_and_catalog_reuse_across_endpoints(self):
        path = 'features/product-status?mall_id=11'
        barrier = threading.Barrier(6)
        original = product_operations.state

        def slow(*args, **kwargs):
            time.sleep(0.08)
            return original(*args, **kwargs)

        def get(i):
            barrier.wait(timeout=3)
            return self.request(path, {'Accept-Encoding': 'gzip' if i % 2 else 'gzip;q=0'})

        with patch.object(product_operations, 'state', side_effect=slow) as state, \
             patch.object(product_operations, '_activity_history_dates',
                          wraps=product_operations._activity_history_dates) as history, \
             patch.object(product_tracking, '_load_orders', wraps=product_tracking._load_orders) as orders, \
             ThreadPoolExecutor(max_workers=6) as pool:
            collector.ingest(upload('11', rows=[{'spuId': '1', 'skcId': '2', 'onSale': True}]), backend.connect)
            replies = list(pool.map(get, range(6)))
            for i, (status, headers, data) in enumerate(replies):
                self.assertEqual(status, 200)
                self.assertEqual(int(headers['Content-Length']), len(data))
                self.assertEqual(headers['Vary'], 'Accept-Encoding')
                self.assertEqual(headers.get('Content-Encoding'), 'gzip' if i % 2 else None)
                self.assertEqual(gzip.decompress(data) if i % 2 else data, replies[0][2])
            for route in ('patrol/health', 'tracking/overview'):
                self.assertEqual(self.request(route + '?mall_id=11')[0], 200)
            self.assertEqual(state.call_count, 1)
            product_tracking.save_settings({'mall_id': '11', 'new_product_days': 20}, backend.connect)
            self.assertEqual(self.request(path)[0], 200)
            self.assertEqual(state.call_count, 2)
            self.assertEqual(history.call_count, 1)
            self.assertEqual(orders.call_count, 1)

    def test_query_and_database_isolation(self):
        path = 'tracking/overview?mall_id=11'
        full = json.loads(self.request(path)[2])
        self.assertIn('storeDailyPriceSeries', full)
        product_tracking.save_mark({'mall_id': '11', 'spu_id': '88', 'tag_mode': 'force_hot'}, backend.connect)
        light = json.loads(self.request(path + '&view=sanctuary')[2])
        self.assertNotIn('storeDailyPriceSeries', light)
        self.assertEqual([p['spuId'] for p in light['products']], ['88'])
        self.assertNotIn('sparkline', light['products'][0])
        with patch.object(backend, 'DATA', self.folder / 'second'):
            backend.init()
            product_tracking.save_mark({'mall_id': '11', 'spu_id': '99', 'tag_mode': 'force_hot'}, backend.connect)
            other = json.loads(self.request(path + '&view=sanctuary')[2])
            self.assertEqual([p['spuId'] for p in other['products']], ['99'])

    def test_gzip_collector_limits_and_invalid_streams(self):
        path = 'bridge/collector'
        headers = {'Content-Encoding': 'gzip', 'Authorization': 'Bearer ' + backend.bridge_token()}
        raw = json.dumps(upload('11')).encode()
        compressed = gzip.compress(raw)
        result = self.request(path, headers, compressed)
        self.assertEqual(result[0], 200)
        self.assertEqual(json.loads(result[2])['id'], 'a' * 64)
        for invalid in (b'invalid', compressed[:-1], compressed + compressed):
            self.assertEqual(self.request(path, headers, invalid)[0], 400)
        with patch.object(backend, 'MAX_REQUEST_BYTES', 256):
            self.assertEqual(self.request(path, headers, gzip.compress(b' ' * 100000 + b'{}'))[0], 413)
            self.assertEqual(self.request(path, {**headers, 'Content-Length': '257'}, b'')[0], 413)
        self.assertEqual(self.request(path, {**headers, 'Content-Encoding': 'br'}, raw)[0], 415)

    def test_control_etag_and_heartbeat(self):
        path = 'collector/control'
        status, headers, raw = self.request(path)
        self.assertEqual(status, 200)
        self.assertTrue(raw)
        conditional = {'If-None-Match': headers['ETag'], 'Accept-Encoding': 'gzip'}
        status, _, body = self.request(path, conditional)
        self.assertEqual((status, body), (304, b''))
        collector_control.bridge(self.folder, {'client_id': 'test_051', 'mall_id': '11', 'store_name': 'A'})
        status, updated, _ = self.request(path, conditional)
        self.assertEqual(status, 200)
        self.assertNotEqual(updated['ETag'], headers['ETag'])

    def test_old_receipts_preserve_current_audit_and_recent_late_uploads(self):
        now = datetime.now(timezone.utc)
        old = (now - timedelta(days=50)).isoformat()
        with backend.connect() as db:
            for name, age, received in [('expired', 50, old), ('offline', 45, now.isoformat()),
                                        ('current', 2, None), ('dormant', 50, old), ('snapshot', 40, old)]:
                value = dict(mall_id='22' if name == 'dormant' else '11', dataset='orders', received_at=received)
                db.execute('INSERT INTO collector_receipts VALUES(?,?,?)',
                           (name, (now - timedelta(days=age)).isoformat(), json.dumps(value)))
            db.execute("INSERT INTO collector_snapshots VALUES('products','11','snapshot','0',0,0,'{}')")
            collector.prune_archive(db, '/api/client/orders/upload', '11')
            self.assertEqual({r[0] for r in db.execute('SELECT id FROM collector_receipts')},
                             {'offline', 'current', 'snapshot', 'dormant'})

    def test_cache_lru_bytes_and_failed_producer_release(self):
        cache = dashboard_cache.BoundedCache(max_bytes=3200, max_entries=4)
        build = lambda: dashboard_cache.Entry(b'a' * 1000)
        for key in ('one', 'two', 'one', 'three'):
            cache.get(key, build)
        self.assertEqual(list(cache.items), ['one', 'three'])
        cache.get('huge', lambda: dashboard_cache.Entry(b'x' * 5000))
        self.assertNotIn('huge', cache.items)
        self.assertLessEqual(cache.bytes, cache.max_bytes)
        with self.assertRaises(ValueError):
            cache.get('error', lambda: int('bad'))
        self.assertFalse(cache.pending)
        self.assertEqual(cache.get('error', build).value, b'a' * 1000)

    def test_state_endpoint_caches_across_polls_and_invalidates_only_on_relevant_writes(self):
        with patch.object(backend, 'snapshot', wraps=backend.snapshot) as snap:
            self.assertEqual(self.request('state?shop=A')[0], 200)
            self.assertEqual(self.request('state?shop=A')[0], 200)
            self.assertEqual(snap.call_count, 1)
            # Shop red-dot heartbeats must NOT invalidate /api/state cache.
            collector.ingest(upload('11', '/api/client/shop-alerts', [{
                'kind': 'refunds', 'status': 'attention', 'count': 1, 'evidence': 'leaf',
                'source': 'temu_sidebar_badge_v1', 'sourceUrl': 'https://agentseller.temu.com/main',
                'targetUrl': 'https://agentseller.temu.com/refunds',
            }], batch='b'), backend.connect, record_attempt=True)
            self.assertEqual(self.request('state?shop=A')[0], 200)
            self.assertEqual(snap.call_count, 1)
            # Product catalog updates MUST invalidate /api/state cache.
            collector.ingest(upload('11', '/api/client/products/upload', [{
                'spuId': '77', 'skcId': '88', 'skuId': '99', 'skuCode': 'CODE-1', 'onSale': True,
            }], batch='c'), backend.connect, record_attempt=True)
            self.assertEqual(self.request('state?shop=A')[0], 200)
            self.assertEqual(snap.call_count, 2)
