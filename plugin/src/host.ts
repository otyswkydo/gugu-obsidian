// 页面和模块看到的插件（卡片里的 ctx.plugin、模块的 onload）。两份实现：真插件 HomePlugin（main.ts），
// 示例库里的内存版（guide/demoApp.ts）。要用插件上的新东西，先加到这里，两份实现都会被类型检查。
// 这个文件只放类型，不引用 main.ts、view.ts、cards.ts，免得绕回去成环。
import type { Plugin } from "obsidian";
import type { AiHub } from "./ai/hub";
import type { EngineId, PerEngine } from "./ai/engines";
import type { FlowService } from "./flow/service";
import type { ObsidianStore } from "./obsidianStore";
import type { UpdateState } from "./upgrade/updater";
import type { SchemaLock, VersionInfo } from "./upgrade/version";
import type { CalendarStyle } from "./modules/calendar/skin";
import type { WorkType } from "./modules/ideas/works";

/** 指南里可导览的页 */
export type GuidePage = "today" | "workbench" | "calendar" | "direction" | "nourish" | "review" | "flows";


/** 主页的页（board.ts 里每页的卡片排法） */
export type Page = "today" | "direction" | "work" | "calendar" | "nourish" | "review";

/** 现在在哪一页：首页、工作台，或者「flow:<流程名>」 */
export type Where = Page | `flow:${string}` | `guide:${GuidePage}`;

export interface Settings {
  openOnStartup: boolean;
  /** AI 命令模板（只在电脑上用）：{prompt} 提示词，{tools} 按动作放行的工具 */
  aiTemplate: string;
  /** 用哪个 AI：claude / codex / agy / custom（自定义时用 aiTemplate） */
  aiEngine: EngineId;
  /** 原来选的是 Gemini CLI、升级时换成了 agy（moveOffGemini）；agy 能用了或另选了就清掉 */
  fromGemini?: "new" | "told";
  /** 各家 AI 用的模型、思考强度（空 = 跟着 AI 自己的默认，不传参数） */
  aiModel: PerEngine;
  aiEffort: PerEngine;
  /** 时间块的默认长度（分钟）：〔大〕、〔小〕 */
  blockBig: number;
  blockSmall: number;
  /** 把时间块写进苹果日历里插件自己的日历（默认关） */
  writeAppleCal: boolean;
  /** 允许插件编辑的苹果日历（按名字，默认一个都没有；插件自己的日历总是可以） */
  editableCals: string[];
  /** 日历的铺色（设置里两选一，skin.ts） */
  calendarStyle: CalendarStyle;
  /** 快速新建默认使用上一次保存成功的日历。 */
  lastEventCalendar?: string;
  aiTimeoutMin: number;
  /** 图片文字识别：关 / 本机 / AI */
  ocr: "关" | "本机" | "AI";
  attachManage: boolean;
  imageName: string;
  fileName: string;
  /** 作品类型：名称 + 调色板颜色；「其他」固定在列表里 */
  workTypes: WorkType[];
  /** 已经看过首次打开的示例预览（存在插件 settings 里，不写库） */
  guideSeen: boolean;
  /** 用户在「调整模块」里收起的模块（ADR-0007）：COLUMNS 的 id，或今日状态里的卡 id（checkin、routines-habits）。有数据也不显示，可以再加回来 */
  removedModules: string[];
  /** 到点自动做每周和季度回顾（仅电脑端执行；默认开） */
  autoReview: boolean;
  /** 收件箱攒够 5 篇时每天自动交给 AI 整理（仅电脑端执行；默认开） */
  autoOrganize: boolean;
  /** 电脑打开时，答完却没交出去的询问（上次没批改完、重开后队列清空的）自动交给 AI（仅电脑端；默认开） */
  resubmitAnswered: boolean;
  /** 一键更新：上次查新版的日子、查到的新版、刚更新完的版本（ADR-0006） */
  update: UpdateState;
}

export interface PluginHost extends Plugin {
  settings: Settings;
  saveSettings(): Promise<void>;
  /** 重画所有主页（设置改了要马上看到） */
  refreshHomes(): void;
  /** 重数侧栏「待答」 */
  refreshPending?(): void;
  /** 重查一次自动回顾（设置打开、周/季报确认、询问删/答完时调；桌面可写库生效） */
  checkAutoReview?(): void;
  /** 重查一次收件箱自动整理（设置打开时调；桌面可写库生效） */
  checkAutoOrganize?(): void;
  /** 首屏画完后通知插件启动延后的每日任务 */
  notifyFirstScreen?(): void;
  /** 打开主页并换到某一页 */
  open(page?: Where): Promise<void>;
  store: ObsidianStore;
  ai: AiHub;
  importer: import("./import/plan").Importer;
  flow: FlowService;
  /** 插件只读的原因：旧布局（ADR-0002），或库结构代号和插件不一致（ADR-0006） */
  lock: "old-layout" | SchemaLock | null;
  /** 库里记的版本（.lifesystem/version.json）；没有记录为 null */
  vaultVersion: VersionInfo | null;
}
