// 模块卡片的接口。每个模块在 src/modules/<模块>/ 里导出一个 HomeModule，
// 在 src/modules/index.ts 里登记一行；删掉那一行和文件夹，主页上就少了它的卡片，别的卡片不受影响。
import type { App } from "obsidian";
import type { PluginHost } from "./host";
import type { Store } from "./store";

export interface CardContext {
  app: App;
  plugin: PluginHost;
  store: Store;
  /** 示例库用：日历请求不走网络，由示例数据回答 */
  http?: import("./modules/calendar/caldav").Http;
  /** 逻辑上的今天（凌晨 4 点换日），YYYY-MM-DD */
  today: string;
  /** 让某张卡片（默认是自己）重画 */
  refresh(cardId?: string): void;
  /** 设置这一列标题旁的小标签（比如「3/13」）；空字符串 = 不显示 */
  badge(text: string): void;
  /** 叫 AI 做事（电脑上直接跑，手机上写请求）；动作名见插件内置动作表 */
  ai(action: string, param?: string): void | Promise<void>;
  /** 在这一列标题右边放一个小按钮（每次重画前会清掉旧的） */
  action(icon: string, label: string, onClick: (btn: HTMLElement) => void): void;
  /** 在这一列标题行最右边画自己的控件（比如带文字的主按钮；每次重画前会清掉旧的） */
  headerSlot(draw: (bar: HTMLElement) => void): void;
  /** 换到主页的另一页（如愿景里的「排队 1」去工作台） */
  go(page: import("./host").Page): void | Promise<void>;
  /** 打开和侧栏同一个「记一笔」弹窗；dest 是要自动选好的去向（项目名） */
  capture(dest?: string): void;
  /** 记一笔弹窗打开时自动选好的去向 */
  presetDest?: string;
}

export interface HomeCard {
  id: string;
  /** 挂在看板的哪一列（见 board.ts 的 COLUMNS），或 "hero" = 顶部栏 */
  column: string;
  /** 越小越靠上 */
  order: number;
  /** 卡片标题（小号大写字），可以不写 */
  title?: string;
  /** 库里这个路径的文件变了，是否需要重画 */
  watches?(path: string, ctx: CardContext): boolean;
  render(el: HTMLElement, ctx: CardContext): Promise<void> | void;
}

export interface HomeModule {
  id: string;
  cards: HomeCard[];
  /** 插件加载时调用一次，可以注册命令 */
  onload?(plugin: PluginHost, store: import("./obsidianStore").ObsidianStore): void;
}
