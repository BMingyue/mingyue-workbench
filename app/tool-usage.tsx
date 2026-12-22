'use client';

import {useEffect, useState} from 'react';
import {tools} from './workbench-navigation';
import {Fold} from './task-controls';

const preference = 'mingyue.usage.enabled';
const storageKey = 'mingyue.usage.daily';
const dayLength = 86400000;
const dayNumber = () => Math.floor((Date.now() + 8 * 3600000) / dayLength);
const labels = new Map<string, string>(tools.map(tool => [tool.id, tool.title]));
labels.set('full-sync', '一键全量采集');
labels.set('collector-settings', '采集与通知设置');

type DailyTotals = Record<string, Record<string, number>>;
function recentCounts(): DailyTotals {
  const stored = JSON.parse(localStorage.getItem(storageKey) || '{}');
  const recent: DailyTotals = {};
  const today = dayNumber();
  for (let day = today - 29; day <= today; day++) {
    for (const id of labels.keys()) {
      const count = stored?.[day]?.[id];
      if (Number.isSafeInteger(count) && count > 0) {
        recent[day] ??= {};
        recent[day][id] = count;
      }
    }
  }
  return recent;
}

// Only explicit activations reach this function. Never record a URL, text, shop or product.
export function countToolUse(id: string) {
  try {
    if (!labels.has(id) || localStorage.getItem(preference) !== 'on') return;
    const counts = recentCounts();
    const day = dayNumber();
    counts[day] ??= {};
    counts[day][id] = (counts[day][id] || 0) + 1;
    localStorage.setItem(storageKey, JSON.stringify(counts));
  } catch {
    // Storage must never block a workbench action.
  }
}

export function ToolUsage({open}: {open: (id: string) => void}) {
  const [enabled, setEnabled] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ranking, setRanking] = useState<{id: string; title: string; count: number}[]>([]);

  function read() {
    try {
      setEnabled(localStorage.getItem(preference) === 'on');
      const totals = Object.values(recentCounts());
      setRanking(Array.from(labels, ([id, title]) => ({
        id, title, count: totals.reduce((sum, daily) => sum + (daily[id] || 0), 0),
      })).filter(item => item.count).sort((a, b) => b.count - a.count));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  useEffect(() => {
    read();
    window.addEventListener('storage', read);
    return () => window.removeEventListener('storage', read);
  }, []);

  function change(action: 'clear' | 'on' | 'off') {
    try {
      if (action === 'clear') localStorage.removeItem(storageKey);
      else localStorage.setItem(preference, action);
      read();
    } catch {
      setFailed(true);
    }
  }

  return <Fold title="本机使用统计" hint={enabled ? '近 30 天 · 已开启' : '已关闭'}>
    <p className="panelnote">按北京时间统计近 30 天主动打开页面、采集设置和点击全量采集的次数。仅保存在当前浏览器，所有店铺合计。关闭后停止计数，清空可删除已有统计。</p>
    <div className="usage-controls">
      <label><input type="checkbox" checked={enabled} onChange={event => change(event.target.checked ? 'on' : 'off')}/> 记录使用次数</label>
      <button type="button" onClick={() => change('clear')}>清空统计</button>
    </div>
    {failed ? <p role="alert">浏览器存储不可用或统计数据异常。</p> :
      ranking.length ? <ol className="usage-results">{ranking.map(item =>
        <li key={item.id}>
          {tools.some(tool => tool.id === item.id)
            ? <button type="button" onClick={() => open(item.id)}>{item.title}</button> : item.title}
          <span>{item.count} 次</span>
        </li>)}</ol> : <p className="panelnote">暂无使用记录</p>}
  </Fold>;
}
