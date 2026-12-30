'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Expand,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RefreshCw,
  Sparkles,
  Stamp,
  Power,
} from 'lucide-react';
import { Button } from '@/components/ui/button';

type StudioStatus = {
  online: boolean;
  base_url: string;
  port?: number;
  state?: string;
  sleeping?: boolean;
  has_goose_wash?: boolean;
  studio_dir?: string;
  can_start?: boolean;
  can_stop?: boolean;
  views?: Record<string, string>;
  batch?: {
    status?: string;
    active_task?: Record<string, any> | null;
    recoverable_count?: number;
  };
};

const CANVAS_TABS = [
  { id: 'automation', label: '自动化运行', path: '/?view=automation' },
  { id: 'current', label: '任务看板', path: '/?view=current' },
  { id: 'listing_hub', label: '上架中心', path: '/?view=listing' },
  { id: 'ideas', label: '创意库', path: '/ideas' },
  { id: 'fission', label: '裂变库', path: '/fission' },
  { id: 'accounts', label: '账号池', path: '/?view=accounts' },
  { id: 'analytics', label: '生图分析', path: '/?view=analytics' },
] as const;

const DEFAULT_BASE = 'http://127.0.0.1:8030';

export default function ImageStudio({
  sidebarCollapsed = false,
  onToggleSidebar,
  onOpenStampTool,
  initialStudioOnline = null,
  onStudioOnlineChange,
}: {
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onOpenStampTool?: () => void;
  initialStudioOnline?: boolean | null;
  onStudioOnlineChange?: (online: boolean) => void;
}) {
  const [activeView, setActiveView] = useState<string>(CANVAS_TABS[0].id);
  const [status, setStatus] = useState<StudioStatus>({
    online: initialStudioOnline === true,
    base_url: DEFAULT_BASE,
  });
  const [loading, setLoading] = useState(initialStudioOnline === null);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [starting, setStarting] = useState(false);
  const [frameNonce, setFrameNonce] = useState(0);
  const [immersive, setImmersive] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const wasOnlineRef = useRef(initialStudioOnline === true);
  const port = status.port || 8030;
  const isSleeping = Boolean(status.sleeping || status.state === 'sleeping');
  const visibleTabs = useMemo(() => status.has_goose_wash ? [...CANVAS_TABS, {id: 'goose_wash', label: '门廊鹅洗图', path: '/goose-wash'}] : CANVAS_TABS, [status.has_goose_wash]);

  useEffect(() => {
    if (!status.online) return;
    const safety = window.setTimeout(() => setFrameLoaded(true), 1200);
    return () => window.clearTimeout(safety);
  }, [activeView, frameNonce, status.online]);

  const checkStatus = useCallback(async (wake = false) => {
    try {
      const response = await fetch(`/api/image-studio/status?wake=${wake ? '1' : '0'}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) return;
      const data = (await response.json()) as StudioStatus;
      const becameOnline = !wasOnlineRef.current && Boolean(data.online);
      wasOnlineRef.current = Boolean(data.online);
      setStatus(data);
      onStudioOnlineChange?.(Boolean(data.online));
      if (becameOnline) {
        setFrameLoaded(false);
      }
      setError('');
    } catch {
      // Silent retry on next cycle
    } finally {
      setLoading(false);
    }
  }, [onStudioOnlineChange]);

  useEffect(() => {
    if (initialStudioOnline === null) return;
    if (initialStudioOnline !== wasOnlineRef.current) {
      wasOnlineRef.current = initialStudioOnline;
      setStatus((prev) => ({ ...prev, online: initialStudioOnline }));
      if (initialStudioOnline) {
        setFrameLoaded(false);
        setFrameNonce((n) => n + 1);
      }
      void checkStatus(false);
    }
  }, [initialStudioOnline, checkStatus]);

  useEffect(() => {
    void checkStatus(true);
  }, [checkStatus]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) void checkStatus(false);
    }, 45000);
    const onVisible = () => {
      if (!document.hidden) void checkStatus(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [checkStatus]);

  useEffect(() => {
    if (!immersive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setImmersive(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [immersive]);

  const startStudio = async () => {
    setStarting(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/image-studio/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Workbench': 'local' },
        body: '{}',
        signal: AbortSignal.timeout(20000),
      });
      const data = (await response.json()) as StudioStatus & { message?: string; error?: string };
      if (!response.ok) throw Error(data.error || `启动 ${data.port || port} 服务失败`);
      setStatus(data);
      onStudioOnlineChange?.(Boolean(data.online));
      setNotice(data.message || `已连接 ${data.port || port} 画布服务`);
      if (data.online) {
        setFrameLoaded(false);
        setFrameNonce((n) => n + 1);
      }
    } catch (e: any) {
      setError(e?.message || `无法启动 ${port} 上新工作台`);
    } finally {
      setStarting(false);
    }
  };

  const stopStudio = async () => {
    setStarting(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/image-studio/stop', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Workbench': 'local'},
        body: '{}',
        signal: AbortSignal.timeout(20000),
      });
      const data = await response.json() as StudioStatus & {message?: string; error?: string};
      if (!response.ok) throw Error(data.error || `关闭 ${data.port || port} 服务失败`);
      wasOnlineRef.current = Boolean(data.online);
      setStatus(data);
      onStudioOnlineChange?.(Boolean(data.online));
      setFrameLoaded(false);
      setFrameNonce((n) => n + 1);
      setNotice(data.message || `已关闭上新工作台（${data.port || port}）`);
    } catch (e: any) { setError(e?.message || `关闭 ${port} 服务失败`); }
    finally { setStarting(false); }
  };

  const targetUrl = useMemo(() => {
    const base = status.base_url || DEFAULT_BASE;
    const fromServer = status.views?.[activeView];
    if (fromServer) return fromServer;
    const matched = visibleTabs.find((item) => item.id === activeView) || visibleTabs[0];
    return base + matched.path;
  }, [activeView, status.base_url, status.views, visibleTabs]);

  const batchStatusLabel = useMemo(() => {
    if (!status.online) return '等待画布连接';
    const raw = status.batch?.status || 'idle';
    if (raw === 'running' || raw === 'active') return '批量任务运行中';
    if ((status.batch?.recoverable_count || 0) > 0) {
      return `可恢复批次 ${status.batch?.recoverable_count} 项`;
    }
    return '上新画布就绪';
  }, [status]);

  return (
    <div className={'studio-shell' + (immersive ? ' studio-immersive' : '')}>
      <div className="studio-toolbar">
        <div className="studio-toolbar-left">
          <span className={'studio-live-pill ' + (status.online ? 'online' : 'offline')}>
            <i />
            {status.online ? (isSleeping ? `${port} 休眠待命` : `${port} 已开启`) : loading ? '检测中…' : `${port} 已关闭`}
          </span>

          <div className="studio-subtabs" role="tablist" aria-label="上新工作台视图">
            {visibleTabs.map((item) => (
              <button
                key={item.id}
                role="tab"
                aria-selected={activeView === item.id}
                className={activeView === item.id ? 'active' : ''}
                onClick={() => {
                  if (activeView !== item.id) {
                    setFrameLoaded(false);
                    setActiveView(item.id);
                  }
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="studio-toolbar-right">
          {status.online && (
            <span className="studio-meta-badge">
              <Sparkles size={13} />
              {batchStatusLabel}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            className={status.online ? 'studio-stop-btn' : ''}
            onClick={() => void (status.online ? stopStudio() : startStudio())}
            disabled={starting || (!status.online && !status.can_start)}
          >
            {status.online ? <Power size={14} /> : <Play size={14} />}
            {starting ? (status.online ? '正在关闭…' : '正在开启…') : status.online ? `关闭 ${port}` : `开启 ${port}`}
          </Button>

          {onOpenStampTool && (
            <Button variant="outline" size="sm" onClick={onOpenStampTool}>
              <Stamp size={14} />
              角标打标
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={() => setImmersive((v) => !v)}
            title={immersive ? '退出全屏沉浸画布 (Esc)' : '展开为全屏沉浸画布'}
          >
            {immersive ? <Minimize2 size={14} /> : <Expand size={14} />}
            {immersive ? '标准视图' : '沉浸全屏'}
          </Button>

          <Button size="sm" variant="outline" onClick={() => setToolsOpen(open => !open)}
            aria-expanded={toolsOpen} aria-controls="studio-display-tools">画布工具 {toolsOpen ? '收起' : '⌄'}</Button>
        </div>
        <div id="studio-display-tools" className="studio-toolbar-right" data-task hidden={!toolsOpen}>
          {onToggleSidebar && !immersive && (
            <Button
              variant="outline"
              size="sm"
              onClick={onToggleSidebar}
              title={sidebarCollapsed ? '展开左侧导航栏' : '收起左侧栏以获得更宽的生图画布'}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
              {sidebarCollapsed ? '展开侧栏' : '宽屏画布'}
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void checkStatus(true);
              setFrameLoaded(false);
              setFrameNonce((n) => n + 1);
            }}
            title="重新加载当前内嵌画布"
          >
            <RefreshCw size={14} />
            刷新画布
          </Button>
          <a className="studio-open-external" href={targetUrl} target="_blank" rel="noreferrer">
            独立窗口
            <ArrowUpRight size={14} />
          </a>
        </div>
      </div>

      {error && (
        <div role="alert" className="banner danger">
          {error}
        </div>
      )}
      {notice && !status.online && (
        <div role="status" className="banner success">
          {notice}
        </div>
      )}

      {status.online ? (
        <div className="studio-frame-wrap">
          <div className={'studio-top-progress' + (frameLoaded ? ' done' : '')} aria-hidden="true" />
          <iframe
            key={`${activeView}:${frameNonce}`}
            src={targetUrl}
            title={`明月工作台 · 上新工作台画布 (${port})`}
            className="studio-iframe"
            onLoad={() => setFrameLoaded(true)}
            allow="clipboard-read; clipboard-write; fullscreen"
          />
        </div>
      ) : (
        <section className="panel studio-offline-card">
          <div className="studio-offline-badge">明月工作台 · 上新画布 {port}</div>
          <h2>上新工作台已关闭（默认关闭）</h2>
          <p>
            为节省电脑 CPU 与内存，上新工作台（{port}）默认处于关闭状态，且关闭时不会后台轮询。需要自动生图或上架时点击下方按钮一键开启，用完可随时在顶部或左下角一键关闭。
          </p>
          <div className="buttons" style={{ justifyContent: 'center' }}>
            <Button onClick={startStudio} disabled={starting || !status.can_start}>
              <Play size={16} />
              {starting ? `正在静默启动 ${port}…` : `后台静默启动 ${port} 服务`}
            </Button>
            <Button variant="outline" onClick={() => void checkStatus(true)} disabled={starting}>
              <RefreshCw size={15} />
              重新检测连接
            </Button>
          </div>
          {status.studio_dir && (
            <small className="studio-offline-path">本地引擎目录：{status.studio_dir}</small>
          )}
        </section>
      )}
    </div>
  );
}
