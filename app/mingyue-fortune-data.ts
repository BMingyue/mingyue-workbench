'use client';

export type FortuneGradeCode = 'supreme' | 'auspicious' | 'good' | 'neutral' | 'caution' | 'humble';
export type FortuneDimension = {label: string; score: 1 | 2 | 3 | 4 | 5; comment: string};
export type FortuneLot = {
  id: number;
  numberLabel: string;
  grade: string;
  gradeCode: FortuneGradeCode;
  title: string;
  hexagram: string;
  element: string;
  poem: [string, string, string, string];
  allusion: string;
  interpretation: string;
  commerceNote: string;
  yi: string[];
  ji: string[];
  dimensions: {business: FortuneDimension; wealth: FortuneDimension; noble: FortuneDimension; mind: FortuneDimension};
  lucky: {colorName: string; colorHex: string; hour: string; direction: string; charm: string};
};

export type FortuneCalendar = {
  dateKey: string;
  solarDate: string;
  lunarDate: string;
  ganzhiDay: string;
  element: string;
  solarTerm: string;
  solarTermNote: string;
  wealthDirection: string;
  joyDirection: string;
  auspiciousHour: string;
};

export const FORTUNE_STORAGE_KEY = 'mingyue.daily.fortune.v1';

const heavenlyStems = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
const earthlyBranches = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
const stemElements = ['木', '木', '火', '火', '土', '土', '金', '金', '水', '水'];
const stemWealthDirection = ['东北', '东北', '西南', '西南', '正北', '正北', '正东', '正东', '正南', '正南'];
const stemJoyDirection = ['东北', '西北', '西南', '正南', '东南', '东北', '西北', '西南', '正南', '东南'];
const stemHours = [
  '巳时（09:00–11:00）', '辰时（07:00–09:00）', '午时（11:00–13:00）', '未时（13:00–15:00）', '申时（15:00–17:00）',
  '酉时（17:00–19:00）', '巳时（09:00–11:00）', '午时（11:00–13:00）', '申时（15:00–17:00）', '辰时（07:00–09:00）',
];

const termRows: Array<[string, string, string]> = [
  ['01-05', '小寒', '梅枝待春'], ['01-20', '大寒', '岁暮藏暖'], ['02-04', '立春', '东风解冻'], ['02-19', '雨水', '好雨知时'],
  ['03-05', '惊蛰', '雷动蛰醒'], ['03-20', '春分', '昼夜均长'], ['04-04', '清明', '万物清明'], ['04-19', '谷雨', '百谷含英'],
  ['05-05', '立夏', '新荷初上'], ['05-20', '小满', '麦粒渐盈'], ['06-05', '芒种', '梅雨润田'], ['06-21', '夏至', '一阴初起'],
  ['07-07', '小暑', '风荷解暑'], ['07-22', '大暑', '流金铄石'], ['08-07', '立秋', '梧叶报秋'], ['08-22', '处暑', '暑气将阑'],
  ['09-07', '白露', '玉露生凉'], ['09-22', '秋分', '金风分野'], ['10-08', '寒露', '雁字南归'], ['10-23', '霜降', '草木凝霜'],
  ['11-07', '立冬', '水始冰坚'], ['11-22', '小雪', '虹藏不见'], ['12-07', '大雪', '闭塞成冬'], ['12-21', '冬至', '一阳初生'],
];

function pad(value: number) {
  return String(value).padStart(2, '0');
}

const chineseDigits = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function chineseNumber(value: number) {
  if (value < 10) return `〇${chineseDigits[value]}`;
  if (value < 20) return `十${value === 10 ? '' : chineseDigits[value - 10]}`;
  return `${chineseDigits[Math.floor(value / 10)]}十${value % 10 ? chineseDigits[value % 10] : ''}`;
}

export function beijingDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function getFortuneCalendar(date = new Date()): FortuneCalendar {
  const dateKey = beijingDateKey(date);
  const [year, month, day] = dateKey.split('-').map(Number);
  const solarDate = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(date);

  let lunarDate = '农历吉日';
  try {
    const raw = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(date);
    lunarDate = raw.replace(/^\d+/, '').replace(/(年)(?=\S)/, '$1 ').replace(/(月)(?=\S)/, '$1 ').trim();
    if (!lunarDate) lunarDate = raw;
  } catch {
    lunarDate = '农历吉日';
  }

  // Known anchor: 2000-01-01 (Beijing) = 戊午日 (index 54 in 60-cycle)
  const anchor = Date.UTC(2000, 0, 1);
  const current = Date.UTC(year, month - 1, day);
  const dayIndex = (((Math.floor((current - anchor) / 86_400_000) + 54) % 60) + 60) % 60;
  const stemIndex = dayIndex % 10;

  let selected = termRows[termRows.length - 1];
  const md = `${pad(month)}-${pad(day)}`;
  for (const row of termRows) {
    if (md >= row[0]) selected = row;
  }

  return {
    dateKey,
    solarDate,
    lunarDate,
    ganzhiDay: `${heavenlyStems[stemIndex]}${earthlyBranches[dayIndex % 12]}日`,
    element: `${stemElements[stemIndex]}行当令`,
    solarTerm: selected[1],
    solarTermNote: selected[2],
    wealthDirection: stemWealthDirection[stemIndex],
    joyDirection: stemJoyDirection[stemIndex],
    auspiciousHour: stemHours[stemIndex],
  };
}

type LotSeed = {
  grade: FortuneLot['grade'];
  gradeCode: FortuneGradeCode;
  title: string;
  hexagram: string;
  element: string;
  poem: [string, string, string, string];
  allusion: string;
  interpretation: string;
  commerceNote: string;
  yi: string[];
  ji: string[];
  scores: [1 | 2 | 3 | 4 | 5, 1 | 2 | 3 | 4 | 5, 1 | 2 | 3 | 4 | 5, 1 | 2 | 3 | 4 | 5];
  comments: [string, string, string, string];
  lucky: FortuneLot['lucky'];
};

const lotSeeds: LotSeed[] = [
  // === 上上签 (6 支) ===
  {
    grade: '上上签', gradeCode: 'supreme', title: '丹凤朝阳',
    hexagram: '䷀ 乾为天 · 飞龙在天', element: '木火通明',
    poem: ['丹凤衔书临玉阙', '长风送我上青云', '一心守正春常在', '万里开单利自臻'],
    allusion: '取《尚书》凤凰来仪之象，德与时偕，蓄势已足而迎晓日升腾。',
    interpretation: '大吉之兆。前日所积人缘、手艺与口碑今日齐齐发力，谋事多能顺心遂意，正宜放手推进早已筹备妥当的关键之事。',
    commerceNote: '宜把打磨成熟的新品趁势推上主推位，活动与加速协同放量，同时守住定价底线，让爆势沉淀为稳定复购。',
    yi: ['上新开张', '提报活动', '开启加速', '签约合作'], ji: ['瞻前顾后', '轻抛利润'],
    scores: [5, 5, 5, 5],
    comments: ['势如破竹，主推易出爆象', '量利双收，守价更厚实', '贵人提携，沟通一拍即合', '神清气朗，行动力充沛'],
    lucky: {colorName: '朱砂红', colorHex: '#b64b3b', hour: '巳时（09:00–11:00）', direction: '东南', charm: '朱印书签'},
  },
  {
    grade: '上上签', gradeCode: 'supreme', title: '长风破浪',
    hexagram: '䷊ 地天泰 · 交泰亨通', element: '金水相生',
    poem: ['海阔天高任去来', '潮生帆举正当时', '莫因小利惊鸿影', '守得初心福自随'],
    allusion: '化用宗悫「愿乘长风破万里浪」与《易经》泰卦天地交泰之理。',
    interpretation: '顺水行舟、格局大开之象。阻碍逐渐消融，视野开阔，敢于果断取舍便能抢占先机，越是大方从容越得回响。',
    commerceNote: '适合果断拓展潜力品线与新视觉模板，对起量势头好的单品及时补齐库存与活动档位，切莫因小失大。',
    yi: ['扩充新品', '批量测款', '补足活动库存', '长线布局'], ji: ['斤斤计较', '犹疑错时'],
    scores: [5, 5, 4, 5],
    comments: ['顺风起势，上新反馈明快', '流水走高，格局越大越稳', '同行协作顺畅少阻滞', '豁达舒畅，宜早起规划'],
    lucky: {colorName: '天青瓷', colorHex: '#5c8d83', hour: '辰时（07:00–09:00）', direction: '正东', charm: '青瓷茶盏'},
  },
  {
    grade: '上上签', gradeCode: 'supreme', title: '紫气东来',
    hexagram: '䷍ 火天大有 · 遏恶扬善', element: '火土相生',
    poem: ['东风入户花先笑', '瑞日临门客自来', '一念清明持正道', '千金聚处有和财'],
    allusion: '典出函谷关紫气东来，配大有卦丰盈之象，主嘉客盈门、厚积丰收。',
    interpretation: '瑞气盈门，人旺财亦旺。今日与人打交道格外投缘，无心插柳之处亦有惊喜佳音，保持真诚大方则福泽绵长。',
    commerceNote: '老店口碑款与节庆刚需款今日转化格外出彩，适合巡检爆品库存与客诉响应，承接好自然流量红利。',
    yi: ['巡店护爆', '优化主图', '礼遇老客', '收纳盘点'], ji: ['傲慢轻忽', '敷衍售后'],
    scores: [5, 5, 5, 4],
    comments: ['自然访客走强，转化顺手', '客单与利润皆有盈余', '易遇良师益友指点迷津', '心境温暖，忌熬夜透支'],
    lucky: {colorName: '鎏金琥珀', colorHex: '#c6974b', hour: '午时（11:00–13:00）', direction: '正南', charm: '暖金香囊'},
  },
  {
    grade: '上上签', gradeCode: 'supreme', title: '金榜题名',
    hexagram: '䷢ 火地晋 · 康侯用锡马', element: '木火相济',
    poem: ['寒窗十载磨霜刃', '今朝一鸣天下知', '捷报频传云路近', '花开满院正宜时'],
    allusion: '取《周易》晋卦明出地上之象，积功累行终见荣光。',
    interpretation: '苦心孤诣之事今日见喜讯。无论考核、核价、推新还是久悬未决的节点，皆有顺利过关、脱颖而出之机。',
    commerceNote: '此前细心洗图、规范标题与卡准核价的批次今日更易过审加站，及时跟进新品活动报名可抢占冷启动先机。',
    yi: ['提交核价', '新品加站跟进', '复盘爆款', '立项新案'], ji: ['半途松懈', '忽略细节'],
    scores: [5, 4, 5, 5],
    comments: ['审核与上架节点推进利落', '投入产出清晰，稳中有升', '平台或伙伴配合度高', '成就感满溢，自信笃定'],
    lucky: {colorName: '松花青', colorHex: '#4f8578', hour: '巳时（09:00–11:00）', direction: '正东', charm: '竹节书签'},
  },
  {
    grade: '上上签', gradeCode: 'supreme', title: '云程发轫',
    hexagram: '䷭ 地风升 · 积小以高大', element: '木土相和',
    poem: ['云开月出照长空', '万里鹏程始此逢', '踏实深耕无虚步', '春风得意马蹄轻'],
    allusion: '出《楚辞》「朝发轫于苍梧兮」并合升卦渐进登高之意。',
    interpretation: '起点极佳、后劲悠长。今天启动的新计划自带顺遂基因，无需急于一步登天，按部就班便能节节攀升。',
    commerceNote: '最宜开启新一轮系列化原创测款，用标准化底稿与合规标题稳打稳扎，种下未来数周的持续出单种子。',
    yi: ['启动新系列', '打磨母版', '同步全店数据', '制定周计'], ji: ['虎头蛇尾', '杂念过多'],
    scores: [5, 4, 5, 5],
    comments: ['新局开端顺遂，后劲充足', '细水长流，利润曲线上扬', '团队协同默契，省心省力', '朝气蓬勃，灵感泉涌'],
    lucky: {colorName: '月白银', colorHex: '#9fb4be', hour: '辰时（07:00–09:00）', direction: '东北', charm: '青玉小印'},
  },
  {
    grade: '上上签', gradeCode: 'supreme', title: '春满乾坤',
    hexagram: '䷰ 泽火革 · 顺天应人', element: '水木清华',
    poem: ['一树梅花报早春', '满园瑞雪化甘霖', '旧枝发得新芽绿', '处处生机处处金'],
    allusion: '取冬去春来、万象更新之象，顺势革新则旧局生新财。',
    interpretation: '焕然一新、喜气洋洋。困扰多日的小卡点迎刃而解，适合辞旧迎新、焕新思路，会有意外之喜落在身旁。',
    commerceNote: '老品换新图或调整展示策略易焕发第二春，同时把无效滞销款果断清理出池，轻装上阵转化更佳。',
    yi: ['老品焕新', '清理冗余', '调价对齐', '欢聚小酌'], ji: ['墨守陈规', '纠结旧账'],
    scores: [5, 5, 5, 5],
    comments: ['吐故纳新，转化率明显提振', '资金周转轻快，收益可观', '人缘和美，佳音接踵而至', '身心舒展，诸事顺心'],
    lucky: {colorName: '海棠绯', colorHex: '#c25b52', hour: '未时（13:00–15:00）', direction: '西南', charm: '桂花香片'},
  },

  // === 上吉 (8 支) ===
  {
    grade: '上吉', gradeCode: 'auspicious', title: '玉兰呈瑞',
    hexagram: '䷓ 风地观 · 观我生进退', element: '木水相滋',
    poem: ['玉兰枝上露华清', '不与群芳争俗名', '静里筹谋胜百舸', '花开自有贵人迎'],
    allusion: '玉兰高洁先春而放，喻品质出众、不争一时喧嚣而自得赏识。',
    interpretation: '清雅吉庆。今日不必随波逐流，把分内之事做出质感与辨识度，自然会吸引懂行之人青睐与肯定。',
    commerceNote: '选品重差异化审美而非盲目卷低价，把主图构图与卖点提炼干净，高净值客户自会买单。',
    yi: ['精修主图', '差异化选品', '校准类目', '静心读书'], ji: ['低质内卷', '仓促上架'],
    scores: [4, 5, 4, 5],
    comments: ['以质取胜，精品转化稳健', '守住毛利，回报高于同行', '易获审美同频者认可', '心净神宁，少受浮躁干扰'],
    lucky: {colorName: '玉兰白', colorHex: '#d5cfc0', hour: '巳时（09:00–11:00）', direction: '正北', charm: '素瓷茶杯'},
  },
  {
    grade: '上吉', gradeCode: 'auspicious', title: '鸿雁传书',
    hexagram: '䷸ 巽为风 · 申命行事', element: '风木相助',
    poem: ['秋空雁字寄佳音', '千里相逢意最真', '莫道书迟消息晚', '好风终送有心人'],
    allusion: '典出鸿雁传书，主远方捷报、久候回音终至。',
    interpretation: '音信亨通之象。之前发出的沟通、申请或静待发酵的成果，今日有望迎来积极回应，宜多主动联络。',
    commerceNote: '此前提交的催加站、活动报名或申诉工单今日易见进展，记得按时巡店查收后台消息与客服提醒。',
    yi: ['查收消息', '跟进工单', '联络伙伴', '催加站复核'], ji: ['闭门不问', '漏看通知'],
    scores: [4, 4, 5, 4],
    comments: ['等待事项有回音，节奏顺畅', '稳中带进，尾款与回款顺', '贵人传信，信息差变红利', '心情轻快，宜与友叙旧'],
    lucky: {colorName: '黛青', colorHex: '#3f6371', hour: '申时（15:00–17:00）', direction: '正东', charm: '铜质镇纸'},
  },
  {
    grade: '上吉', gradeCode: 'auspicious', title: '松鹤延年',
    hexagram: '䷟ 雷风恒 · 立不易方', element: '木土长青',
    poem: ['青松翠柏傲霜寒', '仙鹤穿云自在看', '守得长青根本固', '岁深方见利润宽'],
    allusion: '松鹤喻根基稳固、长久兴旺，合《易经》恒卦持久守正之道。',
    interpretation: '安稳长久之吉。不必羡慕他人一时起落，你手头稳健积累的基本盘正发挥复利，坚持做对的事便是最好的捷径。',
    commerceNote: '重点呵护长期稳定出单的老爆款与长期加速品，保持库存不断档、不乱动稳定链接的底价与主图。',
    yi: ['维护爆品', '及时补货', '复核库存阈值', '规律作息'], ji: ['乱改爆款', '见异思迁'],
    scores: [4, 5, 4, 5],
    comments: ['基本盘稳健，出单细水长流', '利润扎实，抗波动能力强', '老关系可靠，合作省心', '精力平稳，宜舒展筋骨'],
    lucky: {colorName: '苍松绿', colorHex: '#3d6e5e', hour: '辰时（07:00–09:00）', direction: '东南', charm: '檀木手串'},
  },
  {
    grade: '上吉', gradeCode: 'auspicious', title: '珠玉在前',
    hexagram: '䷤ 风火家人 · 言有物行有恒', element: '金火炼真',
    poem: ['沧海遗珠终耀目', '良工琢玉费心裁', '莫愁好物无人识', '一朝入市满堂彩'],
    allusion: '喻珍宝经打磨而显光华，巧思精工终能赢得市场欢心。',
    interpretation: '慧眼识珠，好物出彩。今日对细节和品质的敏锐度极高，能从寻常素材里挑出真正有潜力的亮点。',
    commerceNote: '适合整理爆款图库、筛选高点击印花与优化标题关键词，宁缺毋滥，出一款精品胜过堆十款平庸品。',
    yi: ['精选素材', '优化标题', '检查合规词', '复盘单品'], ji: ['粗制滥造', '忽略侵权风险'],
    scores: [5, 4, 4, 4],
    comments: ['选品眼光精准，易挖潜力款', '精选提效，少做无用功', '专业度赢得信任与好评', '专注投入，注意护眼休息'],
    lucky: {colorName: '玄青金', colorHex: '#b38b47', hour: '午时（11:00–13:00）', direction: '正西', charm: '暖黄台灯'},
  },
  {
    grade: '上吉', gradeCode: 'auspicious', title: '花开见喜',
    hexagram: '䷹ 兑为泽 · 丽泽朋友讲习', element: '金水润泽',
    poem: ['庭前昨夜细雨收', '今早花开满小楼', '喜气盈眉人自在', '清茶半盏解千愁'],
    allusion: '兑卦主喜悦沟通，雨后花开寓小确幸频至、氛围融洽。',
    interpretation: '和乐喜庆，轻快顺遂。今天少有烦心磕绊，适合处理需要创意、沟通或美学判断的事情，灵感自然流淌。',
    commerceNote: '适合调试视觉风格、测试趣味卖点与新场景图，轻松心态下反而容易做出让人眼前一亮的高点击作品。',
    yi: ['创意生图', '优化视觉', '交流切磋', '品茗小憩'], ji: ['钻牛角尖', '情绪化决策'],
    scores: [4, 4, 5, 5],
    comments: ['创意顺手，视觉点击易走高', '小单频出，积少成多很舒心', '氛围融洽，沟通零摩擦', '心情明朗，松弛有度'],
    lucky: {colorName: '藕荷紫', colorHex: '#94768e', hour: '未时（13:00–15:00）', direction: '西南', charm: '一盏清茶'},
  },
  {
    grade: '上吉', gradeCode: 'auspicious', title: '清风入座',
    hexagram: '䷼ 风泽中孚 · 诚信感通', element: '风清气朗',
    poem: ['竹影摇窗暑气消', '清风入座韵偏饶', '诚心待物无欺诈', '自有丰收满画桥'],
    allusion: '中孚卦以诚信为本，清风入座喻格局明朗、坦荡得福。',
    interpretation: '清朗通达，条理清晰。今日头脑格外清醒，复杂事务一理就顺，坦诚沟通能迅速化解误会、赢得信任。',
    commerceNote: '适合核对全店每日出单价与成本账目，把定价规则与活动档位理顺，账目清清爽爽心里更有底。',
    yi: ['核对出单价', '梳理规则', '批量归类', '整洁桌面'], ji: ['糊涂算账', '口头轻诺'],
    scores: [4, 5, 4, 5],
    comments: ['条理分明，运营效率翻倍', '单价与毛利清晰可控', '以诚待人，口碑自然回流', '神清气爽，思虑通透'],
    lucky: {colorName: '竹月青', colorHex: '#66948c', hour: '巳时（09:00–11:00）', direction: '正北', charm: '青竹折扇'},
  },
  {
    grade: '上吉', gradeCode: 'auspicious', title: '月映寒潭',
    hexagram: '䷿ 火水未济 · 慎辨物居方', element: '水火既济',
    poem: ['明月当空照碧潭', '波心不动影自涵', '冷静观盘明去取', '稳步前行胜急贪'],
    allusion: '喻心如止水映照万象，冷静洞察方能辨清真伪优劣。',
    interpretation: '明察秋毫之吉。今日极适合做数据分析与决策判断，不会被表面热闹迷惑，一眼就能看准真正的核心抓手。',
    commerceNote: '适合打开单品追踪看近 7–30 天趋势与下跌线索，精准识别该加推的潜力款和该止损的尾款。',
    yi: ['数据分析', '单品复盘', '精准调价', '冷静决策'], ji: ['人云亦云', '冲动砍价'],
    scores: [4, 5, 4, 5],
    comments: ['洞察精准，少踩盲目试错坑', '止损及时就是变相增利', '言简意赅，切中要害', '沉静笃定，不受杂音干扰'],
    lucky: {colorName: '靛蓝墨', colorHex: '#425b76', hour: '申时（15:00–17:00）', direction: '正北', charm: '墨玉书镇'},
  },
  {
    grade: '上吉', gradeCode: 'auspicious', title: '锦鲤化龙',
    hexagram: '䷲ 震为雷 · 动而有功', element: '水木生发',
    poem: ['跃浪锦鲤志不凡', '一声春雷过重关', '莫轻平日微末力', '蓄势终成大局观'],
    allusion: '典出鲤鱼跃龙门，主突破瓶颈、小单变大单之喜。',
    interpretation: '突破跃升之兆。某个平时不起眼的小线索或沉寂项目今日可能突然冒头，保持警觉并顺势承接，能放大数倍战果。',
    commerceNote: '留意刚破零的冷启动新品与爬坡单品，一旦冒头立刻检查库存、活动与流量加速是否齐全，助其跃升爆品。',
    yi: ['紧盯破零新品', '加配加速器', '扩充同系列', '果断跟进'], ji: ['反应迟钝', '断货错峰'],
    scores: [5, 4, 4, 4],
    comments: ['易现黑马单品，破零起势快', '增量可期，注意备足库存', '关键时刻得助力推一把', '干劲十足，忌过度亢奋'],
    lucky: {colorName: '锦鲤橘', colorHex: '#c86c43', hour: '午时（11:00–13:00）', direction: '东南', charm: '红绳挂饰'},
  },

  // === 中上 (6 支) ===
  {
    grade: '中上', gradeCode: 'good', title: '静水流深',
    hexagram: '䷎ 地山谦 · 裒多益寡', element: '土水相涵',
    poem: ['大河无声自向东', '深潭不语藏蛟龙', '莫嫌今朝步履缓', '功到自然气象雄'],
    allusion: '取《易经》谦卦与「静水流深」之理，沉稳蓄力胜过浮华急进。',
    interpretation: '稳中向好。表面看似波澜不惊，实则每一步都在打牢根基；今日适合低调实干，把流程和细节默默做扎实。',
    commerceNote: '按节奏推进日常上新与巡店，把零库存底稿、尺码图顺序与类目归档做到零差错，复利会在下周显现。',
    yi: ['日常上新', '核查合规资质', '稳步维护', '整理模板'], ji: ['浮躁冒进', '好大喜功'],
    scores: [4, 4, 4, 4],
    comments: ['踏实推进，出错率极低', '收支平稳，积微成著', '低调务实更易得人信赖', '心平气和，节奏舒适'],
    lucky: {colorName: '青石灰', colorHex: '#637a78', hour: '辰时（07:00–09:00）', direction: '正北', charm: '温热白茶'},
  },
  {
    grade: '中上', gradeCode: 'good', title: '竹报平安',
    hexagram: '䷾ 水火既济 · 思患预防', element: '木水清润',
    poem: ['窗外修竹叶叶青', '微风轻叩报安宁', '细微之处先防患', '岁岁无虞百事兴'],
    allusion: '典出段成式「童子报竹平安」，主平安顺遂、防微杜渐则百无一失。',
    interpretation: '安泰平顺。今日大局无碍，重点在于「防微杜渐」——提早把小隐患处理在萌芽状态，一整天都能安心省力。',
    commerceNote: '优先处理巡店订单时效临期、活动低库存与商品合规提醒，提前消警远比事后补救省心。',
    yi: ['巡店消警', '核对时效单', '检查库存', '备份资料'], ji: ['心存侥幸', '拖延处理'],
    scores: [4, 4, 4, 5],
    comments: ['守成稳妥，风险尽在掌握', '避免罚单损耗即是稳赚', '合作无波折，顺其自然', '安稳踏实，睡眠宜佳'],
    lucky: {colorName: '翠竹绿', colorHex: '#56856c', hour: '巳时（09:00–11:00）', direction: '正东', charm: '青翠绿植'},
  },
  {
    grade: '中上', gradeCode: 'good', title: '柳暗花明',
    hexagram: '䷧ 雷水解 · 利西南往有功', element: '木火渐明',
    poem: ['山重水复疑无路', '柳暗花明又一村', '换个角度观全局', '困结消时喜上门'],
    allusion: '化用陆游名句与《周易》解卦，主峰回路转、解困生机。',
    interpretation: '转机初现。此前略感卡顿的事今日换个切入点便豁然开朗，别死磕单一方法，灵活变通自有出路。',
    commerceNote: '若某类目流量见顶或老款疲软，不妨微调受众场景或换一套配色画风，常能柳暗花明打开新流量口。',
    yi: ['转换思路', '测试新赛道', '优化卖点', '请教同行'], ji: ['一条道走到黑', '自我设限'],
    scores: [4, 4, 4, 4],
    comments: ['卡点松动，新思路见效快', '柳暗花明，收益逐步回暖', '旁观者清，听劝有惊喜', '释怀豁然，心态回升'],
    lucky: {colorName: '柳芽青', colorHex: '#7e9e68', hour: '未时（13:00–15:00）', direction: '西南', charm: '木质钢笔'},
  },
  {
    grade: '中上', gradeCode: 'good', title: '厚积薄发',
    hexagram: '䷙ 山天大畜 · 多识前言往行', element: '土金相生',
    poem: ['莫笑仓中谷未鸣', '连年积蓄已充盈', '待到时机临门日', '一举功成举座惊'],
    allusion: '出苏轼「博观而约取，厚积而薄发」及《易经》大畜卦。',
    interpretation: '蓄能待发之象。今天做的积累未必立刻兑现，但含金量极高；耐住性子把弹药备足，很快就会迎来集中爆发期。',
    commerceNote: '适合集中清洗一批高潜原创图库、完善定价预设与多店差异化标题，为下一波集中上新做好充足储备。',
    yi: ['储备图库', '完善预设', '批量洗图', '沉淀经验'], ji: ['急功近利', '浅尝辄止'],
    scores: [4, 4, 3, 4],
    comments: ['筹备质量高，后发优势大', '前期铺垫扎实，回报可期', '独立完成效率高于泛聊', '沉得住气，定力见长'],
    lucky: {colorName: '陶土棕', colorHex: '#9b7454', hour: '申时（15:00–17:00）', direction: '东北', charm: '粗陶茶杯'},
  },
  {
    grade: '中上', gradeCode: 'good', title: '云开月明',
    hexagram: '䷝ 离为火 · 继明照于四方', element: '火明气清',
    poem: ['浮云散尽见银盘', '星斗昭然夜未寒', '疑虑冰消心有数', '前程历历眼前看'],
    allusion: '取拨云见月、离卦光明昭彰之象，主迷惑消散、目标澄明。',
    interpretation: '拨云见日。前两日拿捏不准的选择题今天会变得清晰起来，事实摆明后顺势拍板即可，不必再反复内耗。',
    commerceNote: '适合对「未调价 / 可报活动 / 仅裸跑」三类商品做一次清晰分流，该报活动的报活动、该裸跑的果断裸跑。',
    yi: ['明晰取舍', '调价分流', '核清数据', '果断拍板'], ji: ['优柔寡断', '胡思乱想'],
    scores: [4, 4, 4, 5],
    comments: ['方向明朗，执行不再摇摆', '分类施策，减少无效折腾', '共识易达成，少走弯路', '眉间舒展，告别内耗'],
    lucky: {colorName: '银月灰', colorHex: '#8d9da6', hour: '酉时（17:00–19:00）', direction: '正西', charm: '银边书夹'},
  },
  {
    grade: '中上', gradeCode: 'good', title: '守正得福',
    hexagram: '䷘ 天雷无妄 · 茂对时育万物', element: '金木平衡',
    poem: ['正道直行不入偏', '心无妄念自安然', '寸阴惜取勤耕作', '福禄绵长胜万钱'],
    allusion: '取《易经》无妄卦守正不妄为之意，循规蹈矩反得长久厚福。',
    interpretation: '行稳致远。今日切忌投机取巧，凡事按规矩、讲底线来办，不但能避开暗坑，还能收获稳稳当当的善果。',
    commerceNote: '严守平台合规、知识产权筛查与标题规范，宁可舍弃擦边高风险款，也要保住店铺长期健康权重。',
    yi: ['合规筛查', '严控侵权', '按规操作', '稳守利润'], ji: ['侥幸擦边', '违规试探'],
    scores: [4, 4, 4, 4],
    comments: ['合规稳健，店铺根基牢靠', '踏实盈利，无后顾之忧', '正派处事，赢得长远信任', '问心无愧，安稳自在'],
    lucky: {colorName: '宣纸米', colorHex: '#c9bc9c', hour: '巳时（09:00–11:00）', direction: '正北', charm: '素色手账'},
  },

  // === 中平 (6 支) ===
  {
    grade: '中平', gradeCode: 'neutral', title: '和光同尘',
    hexagram: '䷁ 坤为地 · 厚德载物', element: '坤土厚重',
    poem: ['和光同尘不争先', '平步青阶心自闲', '顺应时宜勤洒扫', '无风无雨亦欢颜'],
    allusion: '出《道德经》「和其光，同其尘」，主随顺平和、以静制动。',
    interpretation: '平顺安稳之签。今日无大起大落，强求急进反生疲惫，不如顺其自然，把常规功课做顺做好便是满分。',
    commerceNote: '常规巡店、按部就班补采与发货跟进即可，不必硬造大动作，留些精力给更值得投入的节点。',
    yi: ['日常巡店', '温和沟通', '按序推进', '早睡养神'], ji: ['强行折腾', '争强好胜'],
    scores: [3, 3, 4, 5],
    comments: ['平稳运转，无大起伏', '中规中矩，收支平衡', '与人为善，少起摩擦', '心态平和，最宜养精蓄锐'],
    lucky: {colorName: '秋香褐', colorHex: '#9e8b64', hour: '未时（13:00–15:00）', direction: '西南', charm: '温水一杯'},
  },
  {
    grade: '中平', gradeCode: 'neutral', title: '小桥流水',
    hexagram: '䷴ 风山渐 · 循序渐进', element: '山水相依',
    poem: ['小桥流水绕芳村', '细步轻行不染尘', '莫道平常无异彩', '日积月累见精神'],
    allusion: '合渐卦循序而进之意，小桥流水喻日常点滴皆是积累。',
    interpretation: '细水长流。今天更适合做拆解后的小步快跑，不必一次扛下所有难题，每完成一件小事都是实打实的进步。',
    commerceNote: '把大批量任务拆成小批次稳妥推进，分批上架、分批复核，节奏稳了反而少返工。',
    yi: ['分批推进', '记录清单', '细水长流', '散步放松'], ji: ['贪大求全', '一口吃成胖子'],
    scores: [3, 3, 3, 4],
    comments: ['按步就班，进展平稳可控', '零散进账，细算亦有余', '平淡往来，礼貌得体即可', '节奏舒缓，避免过度紧绷'],
    lucky: {colorName: '浅碧青', colorHex: '#7da89e', hour: '辰时（07:00–09:00）', direction: '正东', charm: '青布杯垫'},
  },
  {
    grade: '中平', gradeCode: 'neutral', title: '且行且珍',
    hexagram: '䷳ 艮为山 · 时止则止', element: '山石沉稳',
    poem: ['行到半山观晓雾', '且停双足整行囊', '前路尚长须惜力', '留得精神赴远方'],
    allusion: '取《周易》艮卦「时止则止，时行则行」，知进退方能走远。',
    interpretation: '中场整顿之象。近来奔波较密，今日宜稍作盘点与休整，把杂事理清、把力气留给真正重要的方向。',
    commerceNote: '先复盘手头已上链接的表现，看看哪些品值得追加投入，暂缓盲目铺量，整理好资产再出发。',
    yi: ['复盘总结', '整理文件', '劳逸结合', '审视重点'], ji: ['疲惫硬撑', '盲目加码'],
    scores: [3, 3, 3, 4],
    comments: ['宜梳理存量，忌盲目扩张', '守好现有利润，减少试错费', '减少无效社交，留白独处', '适合放慢半拍，舒缓肩颈'],
    lucky: {colorName: '山岩灰', colorHex: '#757d7a', hour: '酉时（17:00–19:00）', direction: '东北', charm: '护眼热敷贴'},
  },
  {
    grade: '中平', gradeCode: 'neutral', title: '安步当车',
    hexagram: '䷄ 水天需 · 饮食宴乐待时', element: '水天涵养',
    poem: ['安步当车意自闲', '不追疾马不攀鞍', '时机未熟先烹茗', '水到渠成总不难'],
    allusion: '典出《战国策》「安步以当车」，配需卦从容待时之智。',
    interpretation: '从容候时。有些外部流程需要时间发酵（如审核、出数、物流），急也急不来，安然做好手边事便是最佳策略。',
    commerceNote: '刚上架新品等待加站与出流量页需要 1–2 天自然发酵，耐心按节奏跟进即可，不必频繁刷新焦虑。',
    yi: ['耐心等待', '准备下批素材', '稳妥核算', '从容处事'], ji: ['反复焦躁', '提前撤退'],
    scores: [3, 3, 4, 4],
    comments: ['静待发酵，不宜拔苗助长', '财务平稳，不急不躁', '多些耐心，对方自会配合', '心情松弛，喝茶看雪'],
    lucky: {colorName: '茶烟棕', colorHex: '#8d7965', hour: '午时（11:00–13:00）', direction: '正南', charm: '乌龙热茶'},
  },
  {
    grade: '中平', gradeCode: 'neutral', title: '一叶知秋',
    hexagram: '䷫ 天风姤 · 见微知著', element: '金风微动',
    poem: ['一叶轻飘落玉阶', '微风先报节候来', '细观小处藏端倪', '早作绸缪少费猜'],
    allusion: '典出《淮南子》「见一叶落而知岁之将暮」，贵在敏锐洞察苗头。',
    interpretation: '察微知著。今日虽无大事，但某个细小数据变化或客户反馈值得留心，早一步看懂苗头就能抢先做好预案。',
    commerceNote: '关注单品追踪的下跌预警与单日均价波动，发现转化下滑早查原因，比等跌透再救省力得多。',
    yi: ['观察苗头', '细查报表', '提前备预案', '记录灵感'], ji: ['视而不见', '粗心大意'],
    scores: [3, 4, 3, 4],
    comments: ['早察异常，防患于未然', '守住均价，防止无感滑坡', '倾听细微反馈，多有收获', '头脑警醒，保持好奇'],
    lucky: {colorName: '杏叶黄', colorHex: '#c09c52', hour: '申时（15:00–17:00）', direction: '正西', charm: '银杏书签'},
  },
  {
    grade: '中平', gradeCode: 'neutral', title: '缓火煎茶',
    hexagram: '䷱ 火风鼎 · 正位凝命', element: '木火温养',
    poem: ['文火慢煎一盏春', '茶香须待气匀纯', '急汤易涩难留韵', '慢工方出上乘珍'],
    allusion: '以煎茶文火喻治事之度，合鼎卦调和鼎鼐、火候得中之道。',
    interpretation: '重在火候。今天做事不怕慢，就怕毛躁；静下心把每一道工序火候拿捏准，成色自然远胜仓促赶工。',
    commerceNote: '生图质检与标题核验宁可多花两分钟目检，也不要放过错字杂边，一次性过关才是最快的速度。',
    yi: ['仔细质检', '精雕细琢', '慢工出细活', '独处沉淀'], ji: ['图快敷衍', '跳过核验'],
    scores: [3, 3, 3, 4],
    comments: ['稳打稳扎，返工率为零', '精细控本，点滴皆利润', '少说空话，以成果说话', '从容淡定，心无躁气'],
    lucky: {colorName: '梅子青', colorHex: '#6c917e', hour: '巳时（09:00–11:00）', direction: '东南', charm: '小紫砂壶'},
  },

  // === 中下 (4 支) ===
  {
    grade: '中下', gradeCode: 'caution', title: '退守藏锋',
    hexagram: '䷠ 天山遁 · 远小人不恶而严', element: '金石敛气',
    poem: ['锋芒过露易招风', '且敛青萍入鞘中', '莫为虚名争一刻', '退开一步天地宽'],
    allusion: '取《周易》遁卦知机退守之智，藏锋并非示弱，而是避开无谓消耗。',
    interpretation: '宜守不宜攻。今日外界干扰或小摩擦略多，硬碰硬反损元气；先退半步看清风向，守好自家城池便是赢。',
    commerceNote: '今日慎做大额降价或激进广告加投，先保住已有稳定出单款与现金流，避开恶性价格战。',
    yi: ['稳守存量', '复核成本', '低调处事', '减少争辩'], ji: ['冲动大降价', '意气用事'],
    scores: [2, 3, 3, 3],
    comments: ['暂避锋芒，以防守为主', '保本优先，忌盲目烧预算', '少卷是非，保持礼貌距离', '放宽心胸，别跟小事较劲'],
    lucky: {colorName: '玄墨灰', colorHex: '#525f66', hour: '酉时（17:00–19:00）', direction: '正北', charm: '黑曜石镇纸'},
  },
  {
    grade: '中下', gradeCode: 'caution', title: '静待花开',
    hexagram: '䷂ 水雷屯 · 经纶草昧', element: '水木待萌',
    poem: ['春寒料峭雪初融', '芽在泥中未出丛', '莫怨今朝花信晚', '根深自会沐和风'],
    allusion: '取屯卦万物始生、艰难蓄根之象，迟缓并非无果，而是时机尚早。',
    interpretation: '进展偏慢，重在耐心。今日预期中的结果可能推迟一拍，切忌因此自我怀疑或胡乱改弦更张，给事情一点缓冲时间。',
    commerceNote: '新品冷启动尚未起量时先耐心观察 2–3 天，核实基础展示无误即可，切忌一天改三次图和价格。',
    yi: ['耐心观察', '排查基础项', '查漏补缺', '温故知新'], ji: ['频繁乱改', '半途而废'],
    scores: [2, 3, 3, 3],
    comments: ['节奏稍缓，贵在沉住气', '短期平稳，莫追快钱', '沟通多些耐心，勿催太急', '接纳慢节奏，不自耗'],
    lucky: {colorName: '暖杏米', colorHex: '#bfa98a', hour: '巳时（09:00–11:00）', direction: '东南', charm: '暖手茶杯'},
  },
  {
    grade: '中下', gradeCode: 'caution', title: '戒急用忍',
    hexagram: '䷅ 天水讼 · 作事谋始', element: '水金相诫',
    poem: ['急水行舟须把舵', '迷雾穿林莫抢行', '凡事多查三遍底', '一念清明百患平'],
    allusion: '取讼卦「作事谋始」之戒，遇事起头谨慎核对可免去大半纠葛。',
    interpretation: '谨慎防疏漏之签。今日最怕「想当然」或手快点错，重要决定与提交前多复核一遍数字和条件，就能轻松化险为夷。',
    commerceNote: '批量调价、活动报名与批量下架前务必二次确认清单和底线价，宁慢十秒不误一步。',
    yi: ['二次复核', '小步试探', '备份数据', '三思后行'], ji: ['盲目批改', '情绪化回复'],
    scores: [2, 3, 2, 3],
    comments: ['细节决定成败，复核保平安', '防误操作就是守住真金白银', '言辞留有余地，忌生口角', '深呼吸放慢语速，稳住心神'],
    lucky: {colorName: '靛青蓝', colorHex: '#47687c', hour: '申时（15:00–17:00）', direction: '正东', charm: '清凉薄荷糖'},
  },
  {
    grade: '中下', gradeCode: 'caution', title: '修篱种菊',
    hexagram: '䷑ 山风蛊 · 振民育德', element: '木土修缮',
    poem: ['闲来且补东篱缺', '扫去枯枝培新泥', '旧弊除清庭院净', '秋来满架黄金枝'],
    allusion: '取蛊卦修旧补缺、整顿积弊之意，把漏洞补好便是转运开端。',
    interpretation: '宜修整补漏。今天不适合铺新摊子，反而极适合清理历史遗留的小毛病——把拖了很久的琐事一次性收口，顿觉神清气爽。',
    commerceNote: '专心清理下架垃圾堆、排查疑似卡加站老品与滞销规格，把店铺整理干净，后续起量更轻松。',
    yi: ['清理积弊', '修补漏洞', '下架滞销', '整理归档'], ji: ['带病扩张', '忽视旧患'],
    scores: [3, 2, 3, 4],
    comments: ['整理内务收获大于盲目冲锋', '减少隐性损耗，替明天省钱', '自己动手最踏实', '清清爽爽，卸下心理包袱'],
    lucky: {colorName: '枯荷棕', colorHex: '#8d7658', hour: '未时（13:00–15:00）', direction: '西南', charm: '整洁清单本'},
  },

  // === 下签 (2 支，留逢凶化吉转机之解) ===
  {
    grade: '下签', gradeCode: 'humble', title: '雨过天青',
    hexagram: '䷮ 泽水困 · 致命遂志', element: '水木待霁',
    poem: ['雨打芭蕉莫怨秋', '且将心事付清流', '收篷避险留余地', '待到天青再展筹'],
    allusion: '取宋汝窑「雨过天青云破处」与困卦守志待时之意，风雨不过一时，守住余地即见晴空。',
    interpretation: '低谷藏转机之签，不必心惊。此签意在替你提前踩刹车——今日诸事宜轻、宜缓、宜守，暂不做重大拍板，避开风口浪尖，雨过便见天青。',
    commerceNote: '今日以「守城」为主：暂停大额投入与高风险改价，照常核对发货时效与客诉底线，安稳度过即是胜利。',
    yi: ['按兵不动', '检查底线', '早早休息', '喝杯热茶'], ji: ['重大决策', '赌气硬刚', '透支熬夜'],
    scores: [2, 2, 3, 3],
    comments: ['暂缓进攻，守住底盘不失分', '捂紧钱袋，今日忌冲动花费', '少言多听，远离情绪摩擦', '善待自己，早睡就是最好的转运'],
    lucky: {colorName: '天青釉', colorHex: '#5f8b88', hour: '酉时（17:00–19:00）', direction: '正北', charm: '一杯热姜茶'},
  },
  {
    grade: '下签', gradeCode: 'humble', title: '否极泰来',
    hexagram: '䷋ 天地否 · 俭德辟难', element: '冬尽春回',
    poem: ['雪压霜欺梅骨在', '寒深正是腊将残', '蛰龙潜渊终须起', '否极由来泰运还'],
    allusion: '典出《易经》「物不可以终否，故受之以泰」，极寒之后必生阳春。',
    interpretation: '物极必反，谷底回暖之兆。若近来略觉诸事不顺，这支签正说明阻力已近尾声；今日放下执念、收敛精气神，明天起运势便开始回升。',
    commerceNote: '把不顺心的链接或滞销款暂放一旁，集中整理好最核心的几款口碑品与账目，轻装待明朝再战。',
    yi: ['收敛休整', '断舍离', '静心复盘', '积蓄元气'], ji: ['焦虑内耗', '强求速成', '盲目跟风'],
    scores: [2, 2, 3, 4],
    comments: ['谷底盘整，切勿在低位乱阵脚', '节流控损，静待行情回暖', '真正懂你的人会在暗处支持', '转念即松弛，明日自有晴光'],
    lucky: {colorName: '梅红暖金', colorHex: '#b35749', hour: '辰时（07:00–09:00）', direction: '东北', charm: '暖色围巾'},
  },
];

export const FORTUNE_LOTS: FortuneLot[] = lotSeeds.map((seed, index) => {
  const id = index + 1;
  return {
    id,
    numberLabel: `第${chineseNumber(id)}签`,
    grade: seed.grade,
    gradeCode: seed.gradeCode,
    title: seed.title,
    hexagram: seed.hexagram,
    element: seed.element,
    poem: seed.poem,
    allusion: seed.allusion,
    interpretation: seed.interpretation,
    commerceNote: seed.commerceNote,
    yi: seed.yi,
    ji: seed.ji,
    dimensions: {
      business: {label: '事业开单', score: seed.scores[0], comment: seed.comments[0]},
      wealth: {label: '财运利润', score: seed.scores[1], comment: seed.comments[1]},
      noble: {label: '贵人协作', score: seed.scores[2], comment: seed.comments[2]},
      mind: {label: '心境健康', score: seed.scores[3], comment: seed.comments[3]},
    },
    lucky: seed.lucky,
  };
});

export function readDailyFortune(date = getFortuneCalendar().dateKey): {date: string; lotId: number; drawnAt: string} | null {
  try {
    const raw = localStorage.getItem(FORTUNE_STORAGE_KEY);
    const value = raw ? (JSON.parse(raw) as {date?: string; lotId?: number; drawnAt?: string}) : null;
    return value?.date === date && Number.isInteger(value.lotId)
      ? {date, lotId: value.lotId!, drawnAt: value.drawnAt || ''}
      : null;
  } catch {
    return null;
  }
}

export function saveDailyFortune(date: string, lotId: number) {
  try {
    localStorage.setItem(FORTUNE_STORAGE_KEY, JSON.stringify({date, lotId, drawnAt: new Date().toISOString()}));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export function clearDailyFortune() {
  try {
    localStorage.removeItem(FORTUNE_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
}

function randomNumber(max: number) {
  try {
    const values = new Uint32Array(1);
    crypto.getRandomValues(values);
    return values[0] % max;
  } catch {
    return Math.floor(Math.random() * max);
  }
}

export function drawFortune(
  strategy: {mode?: 'normal' | 'supreme' | 'grade' | 'lotId'; gradeCode?: FortuneGradeCode; lotId?: number} = {},
): FortuneLot {
  if (strategy.mode === 'lotId' && strategy.lotId) {
    return FORTUNE_LOTS.find(lot => lot.id === strategy.lotId) ?? FORTUNE_LOTS[0];
  }
  if (strategy.mode === 'grade' && strategy.gradeCode) {
    const matches = FORTUNE_LOTS.filter(lot => lot.gradeCode === strategy.gradeCode);
    return matches[randomNumber(matches.length)] ?? FORTUNE_LOTS[0];
  }
  if (strategy.mode === 'supreme') {
    const matches = FORTUNE_LOTS.filter(lot => lot.gradeCode === 'supreme');
    return matches[randomNumber(matches.length)] ?? FORTUNE_LOTS[0];
  }
  const weights: Record<FortuneGradeCode, number> = {
    supreme: 5,
    auspicious: 5,
    good: 4,
    neutral: 3,
    caution: 2,
    humble: 1,
  };
  const weighted = FORTUNE_LOTS.flatMap(lot => Array.from({length: weights[lot.gradeCode]}, () => lot));
  return weighted[randomNumber(weighted.length)] ?? FORTUNE_LOTS[0];
}
