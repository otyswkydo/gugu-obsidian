// 指南（示例库）的内容：数据全部虚构，导览讲功能，不讲示例人物。
// 引导步骤取自 prototype/guide。示例库的文件在 vault.ts。
import tours from "./tours.json";
import type { GlossTerm } from "../modules/ask/glossary";

import type { GuidePage } from "../host";
export type { GuidePage };
export type GuideState = "month";
export interface TourStep {
  n: string;
  /** 电脑上的说明；{{词}} 或 {{词|显示}} 是术语标记 */
  t: string;
  /** 手机上的说明（没写就和电脑一样） */
  m?: string;
  /** 放大哪张示例卡（卡片标题） */
  card?: string;
  /** 不是卡片的（待排、时间轴、流程台看板）按选择器找，取第一个 */
  el?: string;
  /** 要看的在右下角、又滚不走（日历的时间轴）：引导卡挪到左边 */
  left?: boolean;
}
type Tours = Record<string, Partial<Record<GuideState, TourStep[]>>>;


/** 真页面（今天、work、flow:课程论文 …）对应指南里的哪一页（引导步骤按它找） */
export function guideKey(where: string): GuidePage {
  if (where.startsWith("flow:")) return "flows";
  return where === "work" ? "workbench" : (where as GuidePage);
}

/** 反过来：指南页对应的真页面（直接打开 guide:workbench、guide:flows 用）；流程台进第一个示例流程 */
export function guideWhere(page: GuidePage, firstFlow: string): string {
  if (page === "workbench") return "work";
  if (page === "flows") return `flow:${firstFlow}`;
  return page;
}

export function tourFor(page: GuidePage, state: GuideState): TourStep[] {
  return (tours as Tours)[page]?.[state] ?? [];
}

/** 把 {{词}} 和 {{词|显示}} 还原成普通文字 */
export function plainTerms(s: string): string {
  return s.replace(/\{\{([^}|]+)(?:\|([^}]+))?\}\}/g, (_m, a: string, b?: string) => b ?? a);
}

/** 设置说明：设置页里每项只有一句，放不下的写在这里 */
export type SettingBlock = string | { list: string[] } | { code: string };
export const SETTINGS_HELP: { title: string; body: SettingBlock[] }[] = [
  {
    title: "怎么拿 App 专用密码",
    body: [
      "它不是 Apple ID 的密码，要单独生成。",
      { list: ["打开 account.apple.com 并登录。", "进「登录与安全」→「App 专用密码」，生成一个。", "复制到设置「日历」的「App 专用密码」一栏，点「连接」。"] },
    ],
  },
  {
    title: "密码存在哪",
    body: ["存在 Obsidian 钥匙串里，不写进库。担心泄露，就到 account.apple.com 撤销，再生成一个。"],
  },
  {
    title: "哪些日程能改",
    body: [
      "在「能在主页改的日历」里打开的日历，日程能拖动、改名、删除、新建。",
      "跨几天的日程点开就能改哪天到哪天。拖动只能拖时间轴上的，顶上「全天」那一排点开改。",
      "重复日程、别人发来的邀请、订阅日历一直只读，要改去苹果日历。",
    ],
  },
  {
    title: "日程是什么颜色",
    body: [
      "「日历样式」选「色块」，整块铺颜色；选「淡色」，浅底加一道竖条。",
      "苹果日历的日程用那个日历的颜色。「色块」会归到最接近的一种，两个日历颜色相近就会一样，在苹果日历里换个颜色就分开了；黑白灰的不上色。",
      "项目的行动按项目的颜色，待办固定一种，习惯和提醒是灰的。",
    ],
  },
  {
    title: "改日程时别处也改了",
    body: ["不会覆盖。苹果日历会拒绝这次改动，刷新后再改一次。"],
  },
  {
    title: "订阅日历",
    body: ["关掉开关，主页就不显示它。链接当密码保管，存在钥匙串里，设置里只露开头一段。泄露了就到提供方换一个新链接。"],
  },
  {
    title: "AI 能动什么",
    body: [
      "用你电脑上已登录的 AI，在库里工作，不跳过权限。",
      {
        list: [
          "Claude Code：能改库里的文件，别的工具按动作放行。",
          "Codex：只能改库里的文件。",
          "Antigravity CLI：只能改库里的文件；不支持中国大陆。",
        ],
      },
    ],
  },
  {
    title: "自定义命令",
    body: [
      "{prompt} 换成提示词，{tools} 换成这个动作放行的工具。",
      "不要写 bypassPermissions、yolo、danger-full-access 这类跳过权限的参数，也不要写密码或密钥。",
    ],
  },
  {
    title: "到点自动做回顾",
    body: [
      "每周一、每季第一天，电脑自动让 AI 出题，放进待答。会花 AI 额度，在设置「AI」里能关。",
      {
        list: [
          "那天没开电脑，下次打开时补；季度回顾 30 天内有效。",
          "没登录 AI、记录太少、上一次没答完、连着两周没答，都不出题。",
          "季度回顾先答 8 道量表，不花额度。删掉量表，这一季就跳过。",
        ],
      },
    ],
  },
  {
    title: "更新和回退",
    body: [
      "只在电脑上更新。有新版时，主页右上角出现「有更新」。更新前关掉手机和平板上的 Obsidian。",
      {
        list: [
          "你写的内容、自己加的技能、Obsidian 的其他设置不动。",
          "你改过的系统文件：能合就合；改到同一处的留你的版本，新版放在 .lifesystem/conflicts/，可以「改用新版」或「交给 AI 合并」。",
          "每次更新前自动备份，留最近 3 份。设置「版本」里能回退。",
          "主页变成只读，是别的设备先升了大版本。等同步完，或在电脑上更新。",
        ],
      },
    ],
  },
];

/** 术语筛选：名字或说明里含关键字（不分大小写）；空关键字返回全部 */
export function filterTerms(terms: GlossTerm[], q: string): GlossTerm[] {
  const k = q.trim().toLowerCase();
  return k ? terms.filter((t) => (t.n + " " + t.d).toLowerCase().includes(k)) : terms;
}

/** 按分组排好（相邻同组的合成一组）；每条带它在总表里的序号，术语链接按序号定位 */
export function groupTerms(terms: GlossTerm[]): { name: string; items: { term: GlossTerm; i: number }[] }[] {
  const out: { name: string; items: { term: GlossTerm; i: number }[] }[] = [];
  terms.forEach((term, i) => {
    let g = out[out.length - 1];
    if (!g || g.name !== term.g) out.push((g = { name: term.g, items: [] }));
    g.items.push({ term, i });
  });
  return out;
}

export type TermSegment = { text: string } | { text: string; term: string };

/** 把正文里的 {{词}} / {{词|显示}} 切成片段：术语表里有、且之前没链接过的词是链接（seen 会记下），其余是文字 */
export function termSegments(s: string, seen: Set<string>, known: Set<string>): TermSegment[] {
  const out: TermSegment[] = [];
  let at = 0;
  for (const m of s.matchAll(/\{\{([^}|]+)(?:\|([^}]+))?\}\}/g)) {
    if (m.index > at) out.push({ text: s.slice(at, m.index) });
    const label = m[2] ?? m[1];
    if (known.has(m[1]) && !seen.has(m[1])) {
      seen.add(m[1]);
      out.push({ term: m[1], text: label });
    } else out.push({ text: label });
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ text: s.slice(at) });
  return out;
}

/** 第 i 步之前的步骤里出现过的术语（那些词在这一步不再做链接） */
export function termsSeenBefore(steps: TourStep[], i: number, mobile: boolean): Set<string> {
  const seen = new Set<string>();
  for (const s of steps.slice(0, i)) for (const m of (mobile && s.m ? s.m : s.t).matchAll(/\{\{([^}|]+)/g)) seen.add(m[1]);
  return seen;
}

/** 从示例库回我的库：记下已看过，横幅以后不再写首次说明（调用方负责存 settings） */
export function markGuideSeen(s: { guideSeen: boolean }): boolean {
  const changed = !s.guideSeen;
  s.guideSeen = true;
  return changed;
}
