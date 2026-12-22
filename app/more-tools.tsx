'use client';

import {useState} from 'react';
import {ArrowUpRight, ChevronRight, LayoutGrid, X} from 'lucide-react';
import {ToolUsage} from './tool-usage';
import {tools} from './workbench-navigation';
import {useMingyueDialog} from './mingyue-rabbit';

type ToolId = typeof tools[number]['id'];
const groups: {title: string; ids: ToolId[]}[] = [
  {title: '巡店与判断', ids: ['patrol', 'product-tracking', 'analysis', 'reviews']},
  {title: '商品与运营', ids: ['product-status', 'qualification', 'features', 'traffic-accelerator', 'delisting']},
  {title: '上新与素材', ids: ['images', 'image-stamp', 'price-review', 'filetools']},
  {title: '采集与历史', ids: ['product-sync', 'collector', 'catalog', 'traffic']},
  {title: '报表与复盘', ids: ['data', 'overview', 'settings']},
];

type Props = {
  open: (id: string) => void;
  settings: () => void;
  guide: () => void;
  current?: string;
};

function Directory({open, settings, guide, current}: Props) {
  return <><div className="tool-index">
    {groups.map(group => <section key={group.title}>
      <h3>{group.title}</h3>
      {group.ids.map(id => {
        const tool = tools.find(item => item.id === id)!;
        return <button key={id} type="button" data-tool={id} aria-current={id === current ? 'page' : undefined}
          onClick={() => open(id)}>
          {tool.title}{id === current ? <small>当前</small> : <ChevronRight size={14}/>}
        </button>;
      })}
    </section>)}
    <section>
      <h3>工作台设置</h3>
      <button type="button" onClick={settings}>采集与通知设置<ArrowUpRight size={15}/></button>
      <button type="button" onClick={guide}>玉兔搜索与外观<ArrowUpRight size={15}/></button>
    </section>
  </div>
  <ToolUsage open={open}/></>;
}

export function ToolDirectory(props: Props) {
  const [visible, setVisible] = useState(false);
  const dialog = useMingyueDialog(visible);
  const close = () => setVisible(false);
  return <>
    <button type="button" className="rail-directory" aria-label="全部功能" aria-haspopup="dialog"
      aria-expanded={visible} onClick={() => setVisible(true)}>
      <LayoutGrid size={17}/><span>全部功能</span><ChevronRight size={15}/>
    </button>
    <dialog ref={dialog} className="directory-dialog" aria-labelledby="directory-heading"
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => {if (event.target === dialog.current) close();}}>
      {visible && <div className="directory-paper">
        <header><h2 id="directory-heading">全部功能</h2>
          <button type="button" aria-label="关闭全部功能" onClick={close}><X size={19}/></button>
        </header>
        <Directory current={props.current}
          open={id => {close(); if (id !== props.current) props.open(id);}}
          settings={() => {close(); props.settings();}}
          guide={() => {close(); props.guide();}}/>
      </div>}
    </dialog>
  </>;
}

export default function MoreTools(props: Props) {
  return <section className="panel">
    <div className="sectionhead"><h2>辅助与设置</h2></div>
    <Directory {...props}/>
  </section>;
}
