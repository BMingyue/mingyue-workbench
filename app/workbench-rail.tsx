'use client';

import {useLayoutEffect, useRef, useState} from 'react';
import {
  BellDot, ChartNoAxesCombined, ClipboardCheck, Database, FileCheck2, GalleryHorizontal,
  PackageCheck, Radar, Search, Settings2, Stamp, Tags, Telescope,
} from 'lucide-react';
import {ToolDirectory} from './more-tools';
import {sections, sectionForTab, tools} from './workbench-navigation';

const sectionIcons = {patrol: Telescope, maintenance: Settings2, launch: PackageCheck};
const toolIcons = {
  patrol: BellDot,
  'product-tracking': Radar,
  analysis: ChartNoAxesCombined,
  'product-status': ClipboardCheck,
  'product-sync': Database,
  qualification: FileCheck2,
  images: GalleryHorizontal,
  'image-stamp': Stamp,
  'price-review': Tags,
};

// The same indicator follows the selected row in each of the two menus.
// A secondary tool opened from search has no selected row in the short menu.
function useMenuIndicator(selection: string) {
  const menu = useRef<HTMLElement>(null);
  const [position, setPosition] = useState({top: 0, height: 0, visible: false});
  useLayoutEffect(() => {
    const container = menu.current;
    if (!container) return;
    function measure() {
      const row = menu.current?.querySelector<HTMLButtonElement>('button[aria-current="page"]');
      setPosition(previous => row
        ? {top: row.offsetTop, height: row.offsetHeight, visible: true}
        : {...previous, visible: false});
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selection]);

  return {
    menu,
    style: {
      transform: `translateY(${position.top}px)`,
      height: position.height || undefined,
      opacity: position.visible ? 1 : 0,
    },
  };
}

type RailProps = {
  tab: string;
  shopAlerts: number;
  settings: () => void;
  guideOpen: boolean;
  openGuide: () => void;
  navigate: (id: string) => void;
};

export function WorkbenchRail({tab, shopAlerts, guideOpen, openGuide, navigate, settings}: RailProps) {
  const sectionId = sectionForTab(tab);
  const sectionMenu = useMenuIndicator(sectionId);
  const toolMenu = useMenuIndicator(tab);
  const currentSection = sections.find(section => section.id === sectionId)!;

  return <>
    <div className="brand">
      <span className="brandmark cinnabar-seal" aria-hidden="true">月</span>
      <strong>明月工作台</strong>
    </div>
    <button type="button" className="rail-search" aria-haspopup="dialog" aria-expanded={guideOpen}
      aria-label="快捷搜索工具、店铺和商品" aria-keyshortcuts="Control+k Meta+k" onClick={openGuide}>
      <Search size={16} aria-hidden="true"/>
      <span>快捷搜索</span>
      <kbd>Ctrl K</kbd>
    </button>
    <div className="navcaption">工作板块</div>
    <nav className="section-navigation" aria-label="工作板块" ref={sectionMenu.menu}>
      <span className="nav-glide-pill" aria-hidden="true" style={sectionMenu.style}/>
      {sections.map(section => {
        const Icon = sectionIcons[section.id];
        const active = sectionId === section.id;
        return <button type="button" key={section.id} aria-label={section.title}
          aria-current={active ? 'page' : undefined} className={active ? 'active' : ''}
          onClick={() => navigate(section.first)}>
          <Icon size={19} aria-hidden="true"/>
          <strong>{section.title}</strong>
          {section.id === 'patrol' && shopAlerts > 0 &&
            <span className="sidebar-badge-dot" title="客服与订单待办" aria-hidden="true">{shopAlerts}</span>}
        </button>;
      })}
    </nav>
    <div className="navcaption tool-caption">{currentSection.title}工具</div>
    <nav className="tool-navigation" aria-label="板块工具" ref={toolMenu.menu}>
      <span className="tool-glide-pill" aria-hidden="true" style={toolMenu.style}/>
      {tools.map(tool => {
        if (tool.section !== sectionId || 'extra' in tool) return null;
        const Icon = toolIcons[tool.id];
        const active = tab === tool.id;
        return <button type="button" key={tool.id} aria-current={active ? 'page' : undefined}
          className={active ? 'active' : ''} onClick={() => navigate(tool.id)}>
          <Icon size={17} aria-hidden="true"/>
          {tool.title}
        </button>;
      })}
    </nav>
    <ToolDirectory open={navigate} current={tab} settings={settings} guide={openGuide}/>
  </>;
}