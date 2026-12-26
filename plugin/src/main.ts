// 咕咕插件。三台设备都装同一个；不用 Node / Electron，手机上也能跑。
import { syncCompact } from "./ui/popup";
import { tidyBlockLinks } from "./ui/blockLinks";
import { noticeButton } from "./ui/noticeButton";
import { MINE, TIDY, isOldLayout, isDiaryPath, P, F, under } from "./paths";
import { isFlowPath } from "./flow/flowfile";
import { Notice, Platform, Plugin, TFolder, type TFile } from "obsidian";
import { HomeView, VIEW_TYPE } from "./view";
import type { PluginHost, Settings, Where } from "./host";
import { FlowService } from "./flow/service";
import { FLOW_DIR, flowCards, renameInTransitions, transPath } from "./flow/flowfile";
import { ObsidianStore } from "./obsidianStore";
import { MODULES } from "./modules";
import { renamedProjectFolder } from "./modules/projects/rename";
import { renameCaptureDestination } from "./modules/capture/capture";
import { ensureLocal } from "./store";
import { renameProjectInTable } from "./modules/routines/table";
import { renameInQueue, setQueueDoing } from "./modules/projects/queuefile";
import { isProjectFile } from "./modules/projects/projfile";
import { appendWriteExperienceButton } from "./modules/projects/actionUi";
import { ProjectAutoArchiver, registerProjectArchiver } from "./modules/projects/archive";
import { maintainRoutines } from "./modules/routines/service";
import { syncCli } from "./ai/cliCopy";
import { AiHub } from "./ai/hub";
import { cleanOldGuardSnapshots } from "./ai/runChecks";
import { watchFinish } from "./ai/status";
import { DEFAULT_TEMPLATE } from "./ai/command";
import { engineOf, moveOffGemini, templateFor } from "./ai/engines";
import { WIZARD } from "./modules/onboarding/copy";
import { DailyTasks, StartupGate } from "./daily";
import { UPDATE_DEFAULTS } from "./upgrade/updater";
import { afterUpdate, dailyCheck } from "./upgrade/ui";
import { VERSION_PATH, cmpVersion, parseVersion, schemaMismatch, type SchemaLock, type VersionInfo } from "./upgrade/version";
import { AutoReviewScheduler, afterQuarterScaleScored } from "./modules/week/autoReview";
import { AutoOrganizeScheduler } from "./modules/capture/autoOrganize";
import { setQuarterScoreHook } from "./modules/week/quarterScales";
import { offerLocalSelfcheck } from "./modules/week/selfcheckModal";
import { calendarOf, cleanCalendarPair, exportCalendarWeeks, reconcileCalendarBlocks, rollCalendarBlocks } from "./modules/calendar";
import { DEFAULT_WORK_TYPES, initialWorkTypes, isWorkNote } from "./modules/ideas/works";
import { ATTACH_DEFAULTS } from "./attachment/naming";
import { startAttachments } from "./attachment/service";
import { createImporter, type Importer } from "./import/service";
import { linkSkills } from "./vault/linkSkills";
import { buildIndexes } from "./vault/indexBuilder";
import { refreshTopics } from "./vault/topicsBuilder";
import { IndexWatcher } from "./vault/indexWatcher";
import { DeleteGuard } from "./vault/deleteGuard";
import { isImportRound } from "./attachment/importCleanup";
import { offerImportCleanup } from "./attachment/importCleanupUi";
import { offerOrphanCleanup } from "./attachment/orphanUi";
import { logicalToday } from "./day";
import { debouncer } from "./ui/debounce";
import { watchDeviceState } from "./deviceState";
import { watchKeyboard } from "./ui/keyboard";
import { HomeSettings } from "./settings";
import { applyCalendarStyle, calendarStyle, clearCalendarStyle } from "./modules/calendar/skin";
import { nodeRequire, vaultBase } from "./desktopCommand";

// 咕咕插件。三台设备都装同一个；不用 Node / Electron，手机上也能跑。

const DEFAULTS: Settings = { openOnStartup: true, aiTemplate: DEFAULT_TEMPLATE, aiTimeoutMin: 15, aiEngine: "claude", aiModel: {}, aiEffort: {}, blockBig: 90, blockSmall: 30, writeAppleCal: false, editableCals: [], calendarStyle: calendarStyle(undefined), ocr: "本机", workTypes: DEFAULT_WORK_TYPES, guideSeen: false, removedModules: [], autoReview: true, autoOrganize: true, resubmitAnswered: true, update: UPDATE_DEFAULTS, ...ATTACH_DEFAULTS };

export default class HomePlugin extends Plugin implements PluginHost {
  settings: Settings = { ...DEFAULTS };
  store!: ObsidianStore;
  ai!: AiHub;
  importer!: Importer;
  flow!: FlowService;
  private autoReviewScheduler: AutoReviewScheduler | null = null;
  private autoOrganizeScheduler: AutoOrganizeScheduler | null = null;
  private startupGate: StartupGate | null = null;
  private indexWatcher: IndexWatcher | null = null;
  /** AI 跑着时改成完成/放弃的项目：等它跑完再归档，免得 AI 还往原文件夹写 */
  private archiveAfterAi = new Set<string>();
  private archiveProjectFile: ((path: string) => void) | null = null;
  /** 插件只读的原因（主页只显示一句说明，不写任何文件、不跑每日任务）：旧布局（ADR-0002），或库结构代号和插件不一致（ADR-0006） */
  lock: "old-layout" | SchemaLock | null = null;
  /** 库里记的版本（.lifesystem/version.json）；没有记录为 null */
  vaultVersion: VersionInfo | null = null;
  get locked() {
    return this.lock !== null;
  }

  async onload() {
    performance.mark("ls:onload-start");
    syncCompact();
    this.registerDomEvent(window, "resize", syncCompact);
    this.register(() => document.body.removeClass("ls-compact"));
    const saved = (await this.loadData()) as Partial<Settings> | null;
    this.settings = { ...DEFAULTS, ...saved };
    const moved = moveOffGemini(this.settings);
    this.settings.update = { ...UPDATE_DEFAULTS, ...saved?.update };
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    this.settings.removedModules = strings(saved?.removedModules);
    this.settings.calendarStyle = calendarStyle(saved?.calendarStyle);
    applyCalendarStyle(document, this.settings.calendarStyle);
    this.register(() => clearCalendarStyle(document));
    this.settings.workTypes = initialWorkTypes(saved?.workTypes, []);
    // 首次加载：把库里作品已有的类型一起收进列表，存下来（这之后只看设置）
    if (!saved?.workTypes)
      this.app.workspace.onLayoutReady(() => {
        const kinds = this.app.vault.getMarkdownFiles().filter((f) => isWorkNote(f.path)).map((f) => this.app.metadataCache.getFileCache(f)?.frontmatter?.["类型"]);
        this.settings.workTypes = initialWorkTypes(undefined, kinds);
        void this.saveSettings().then(() => this.refreshHomes());
      });
    if (moved) await this.saveSettings();
    // 手机上先升级的，提示留到电脑上再说（AI 在电脑上跑）
    if (this.settings.fromGemini === "new" && Platform.isDesktopApp) {
      this.settings.fromGemini = "told";
      void this.saveSettings();
      new Notice(`${WIZARD.ai.fromGemini}。到设置里看怎么装。`, 12000);
    }
    this.store = new ObsidianStore(this.app);
    // 电脑端监听 .lifesystem/state.json：没变就不再每次读盘（手机没有文件监听，照旧读）
    if (Platform.isDesktopApp) watchDeviceState(this.app, (ref) => this.registerEvent(ref));
    // 库还是旧布局（有 00 收件箱/，没有 我的/，ADR-0002），或库结构代号和插件不一致（ADR-0006）：主页只显示一句说明，不写任何文件，不跑任何会写文件的东西
    const exists = new Map<string, boolean>();
    for (const p of ["00 收件箱", MINE]) exists.set(p, await this.app.vault.adapter.exists(p));
    if (isOldLayout((p) => !!exists.get(p))) this.lock = "old-layout";
    await this.checkVaultVersion();
    this.store.readOnly = this.locked;
    // 版本记录可能比插件晚同步到：每分钟复查一次
    this.registerInterval(window.setInterval(() => void this.checkVaultVersion(), 60_000));
    this.flow = new FlowService(this.store, () =>
      this.app.vault.getMarkdownFiles().map((f) => ({ path: f.path, fm: this.app.metadataCache.getFileCache(f)?.frontmatter })),
    );
    if (!this.locked) this.watchFlows();
    if (!this.locked && Platform.isDesktopApp) this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (file instanceof TFolder) {
        const renamed = renamedProjectFolder(oldPath, file.path);
        if (renamed) void this.syncProjectName(renamed.from, renamed.to);
      }
      void this.flow.flows().then(async (flows) => {
        await this.flow.fixCardRename(oldPath, file.path, flows).catch((e) => console.error("[咕咕] 卡片改名", e));
        for (const { flow, from, to } of this.flow.renamedFlowCard(oldPath, file.path, flows)) {
          void this.store.update(transPath(flow.name), (text) => renameInTransitions(text, from, to)).catch((e) => console.error("[咕咕] 改流转记录", e));
        }
      });
    }));
    this.ai = new AiHub(this.app, this.store, () => ({ template: templateFor(this.settings.aiEngine, this.settings.aiTemplate, { model: this.settings.aiModel, effort: this.settings.aiEffort }), timeoutMin: this.settings.aiTimeoutMin, engine: engineOf(this.settings.aiEngine) }), () => this.refreshHomes(), this.manifest.version);
    this.registerMarkdownPostProcessor(tidyBlockLinks);
    this.registerView(VIEW_TYPE, (leaf) => new HomeView(leaf, this));
    // AI 跑完时，弹层没开着就发一条通知（新项目规划完变成排队时带「开工」按钮）
    if (this.ai.canRun) this.register(watchFinish(this.ai, { app: this.app, store: this.store, refresh: () => this.refreshHomes() }));
    this.importer = createImporter(this);
    // 「导入」跑完：整理完的批次问一次要不要把笔记里没用到的原件移到废纸篓
    if (!this.locked && Platform.isDesktopApp) {
      this.setupFileManagement();
      const seen = new WeakSet<object>();
      const seenAiIndex = new WeakSet<object>();
      this.register(this.ai.on((log) => {
        if (log?.result && !seenAiIndex.has(log)) {
          seenAiIndex.add(log);
          const touched = [...log.result.changes.added, ...log.result.changes.changed, ...log.result.changes.removed];
          void this.indexWatcher?.onAiFinished({
            index: touched.some((p) => under(p, TIDY)),
            topics: touched.some((p) => under(p, P.ideas) || under(p, P.cards)),
          });
          const later = [...this.archiveAfterAi, ...touched.filter(isProjectFile)];
          this.archiveAfterAi.clear();
          for (const p of new Set(later)) this.archiveProjectFile?.(p);
        }
        // 导入的最后一轮是批改搬完的：答完「导入 第N轮」也算导入跑完
        const imported = log?.action === "导入" || (log?.action === "批改并出下一轮" && isImportRound(log.param));
        if (!log || (!imported && log.action !== "自检") || !log.result?.ok || seen.has(log)) return;
        seen.add(log);
        if (imported) void offerImportCleanup(this.app, logicalToday()).catch((e) => console.error("[咕咕] 导入原件清理", e));
        // 「自检」跑完：放了一天以上的落单识别文字问一次要不要移到废纸篓；有滞留请求或冲突副本一并提示
        else {
          void offerOrphanCleanup(this.app).catch((e) => console.error("[咕咕] 落单识别文字", e));
          void offerLocalSelfcheck(this.app, this.store, logicalToday()).catch((e) => console.error("[咕咕] 本地自检", e));
        }
      }));
    }
    if (!this.locked) for (const m of MODULES) m.onload?.(this, this.store);
    if (Platform.isMobile) this.register(watchKeyboard(window));
    this.addRibbonIcon("home", "打开主页", () => void this.open());
    this.addCommand({ id: "open-home", name: "打开主页", callback: () => void this.open() });
    this.addCommand({ id: "open-work", name: "打开工作台", callback: () => void this.open("work") });
    // 搜索我的东西：主页开着就留在当前页，只聚焦搜索框；没开先打开
    this.addCommand({ id: "search-mine", name: "搜索我的东西", callback: async () => {
      const { workspace } = this.app;
      const open = workspace.getLeavesOfType(VIEW_TYPE)[0];
      if (open) {
        await workspace.revealLeaf(open);
        workspace.setActiveLeaf(open, { focus: true });
      } else await this.open();
      (workspace.getLeavesOfType(VIEW_TYPE)[0]?.view as HomeView | undefined)?.focusSearch?.();
    } });
    this.addSettingTab(new HomeSettings(this.app, this));
    if (!this.locked && Platform.isDesktopApp) startAttachments(this, () => this.settings);
    this.app.workspace.onLayoutReady(() => {
      const cleanPair = () => void cleanCalendarPair(this.app).catch((e) => console.warn("[咕咕] 清理日历连接码", e));
      let daily: DailyTasks | null = null;
      if (!this.locked) {
        const ctx = { app: this.app, store: this.store, plugin: this };
        daily = new DailyTasks([
          (day) => maintainRoutines(this.store, day),
          (day) => exportCalendarWeeks(calendarOf(ctx), day),
          (day) => rollCalendarBlocks({ ...ctx, today: day }),
          ...(Platform.isDesktopApp ? [() => this.indexWatcher?.ensureFresh() ?? Promise.resolve(false)] : []),
        ]);
        if (Platform.isDesktopApp) {
          const autoDeps = {
            app: this.app,
            store: this.store,
            hub: this.ai,
            enabled: () => this.settings.autoReview,
            onUpdate: () => this.refreshHomes(),
          };
          setQuarterScoreHook(this.store, (quarter) => afterQuarterScaleScored(autoDeps, quarter));
          const scheduler = new AutoReviewScheduler(autoDeps);
          this.autoReviewScheduler = scheduler;
          this.register(() => scheduler.stop());
          const organizeScheduler = new AutoOrganizeScheduler({
            app: this.app,
            store: this.store,
            hub: this.ai,
            enabled: () => this.settings.autoOrganize,
            onUpdate: () => this.refreshHomes(),
          });
          this.autoOrganizeScheduler = organizeScheduler;
          this.register(() => organizeScheduler.stop());
        }
      }
      // 每日任务（例行维护、周快照、顺延、自动回顾、更新检查与连接码清理）推迟到首屏画完之后再跑
      const idle = (window as Window & { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
      const gate = new StartupGate(
        () => {
          if (Platform.isDesktopApp) {
            // 电脑端维护（写 .lifesystem/cli.mjs、清旧快照、链接技能）都是同步文件操作，会卡住主线程：
            // 跟每日任务一起等首屏画完（AI 动作前 AiHub 还会再对一次 cli）
            this.desktopUpkeep();
            void afterUpdate(this);
            void dailyCheck(this);
            this.registerInterval(window.setInterval(() => void dailyCheck(this), 3_600_000));
          }
          if (!this.locked) {
            cleanPair();
            this.registerInterval(window.setInterval(cleanPair, 60_000));
            this.autoReviewScheduler?.start();
            this.autoOrganizeScheduler?.start();
            void daily?.tick();
            this.registerInterval(window.setInterval(() => {
              void daily?.tick();
              this.autoReviewScheduler?.tick();
              this.autoOrganizeScheduler?.tick();
            }, 60_000));
          }
        },
        5000,
        (fn) => {
          if (idle) idle(fn, { timeout: 1000 });
          else window.setTimeout(fn, 0);
        },
      );
      this.startupGate = gate;
      this.register(() => gate.cancel());
      gate.arm();
      if (!this.settings.openOnStartup) return;
      void this.open();
      // Obsidian 设置了「启动时打开当天日记」时，日记会晚一步打开、顶到前面。
      // 启动后 8 秒内，只要用户还没点过、按过任何东西，日记一跑到前面就把主页换回来（日记留在后台标签）。
      let touched = false;
      const touch = () => (touched = true);
      window.addEventListener("pointerdown", touch, true);
      window.addEventListener("keydown", touch, true);
      const started = Date.now();
      const timer = window.setInterval(() => {
        const done = touched || Date.now() - started > 8000;
        const f = this.app.workspace.getActiveFile();
        const onHome = this.app.workspace.getActiveViewOfType(HomeView) !== null;
        if (!done && !onHome && f && isDiaryPath(f.path)) void this.open();
        if (done) {
          window.clearInterval(timer);
          window.removeEventListener("pointerdown", touch, true);
          window.removeEventListener("keydown", touch, true);
        }
      }, 250);
      this.registerInterval(timer);
    });
    performance.mark("ls:onload-done");
  }

  /** 电脑端文件管理（3c）：30 秒索引/主题自动刷新、项目完成/放弃自动归档、2.5 秒删除防抖 */
  private setupFileManagement() {
    const baseOf = () => vaultBase(this.app);
    const nodeIo = () => {
      const base = baseOf();
      if (!base) return null;
      return {
        base,
        fs: nodeRequire<typeof import("fs")>("fs"),
        path: nodeRequire<typeof import("path")>("path"),
      };
    };

    const indexWatcher = new IndexWatcher({
      enabled: () => !this.locked && Platform.isDesktopApp && !!baseOf(),
      isAiBusy: () => this.ai.busy,
      buildIndex: async (check, onWrite) => {
        const io = nodeIo();
        if (!io) return [];
        return buildIndexes({ ...io, onWrite }, check);
      },
      refreshTopics: async (onWrite) => {
        const io = nodeIo();
        if (!io) return;
        await refreshTopics(io.base, io.fs, io.path, onWrite);
      },
      quietly: (rel) => this.store.quietly(rel),
      onError: (what, err) => console.error(`[咕咕] ${what}`, err),
    });
    this.indexWatcher = indexWatcher;
    this.register(() => indexWatcher.dispose());

    const archiver = new ProjectAutoArchiver(this.store, {
      onArchived: (info, undo) => {
        this.refreshHomes();
        void (async () => {
          const msg = document.createDocumentFragment();
          msg.append(`已归档项目「${info.name}」 `);
          const btn = noticeButton(msg, "撤销");
          let notice: Notice | null = null;
          if (info.status === "完成") {
            await appendWriteExperienceButton(
              msg,
              () => notice,
              { app: this.app, store: this.store },
              `${info.fromFolder}/项目.md`,
              info.name,
              info.toFolder,
            );
          }
          notice = new Notice(msg, 10000);
          btn.onclick = async (e) => {
            e.stopPropagation();
            btn.disabled = true;
            try {
              await undo();
              notice?.hide();
              this.refreshHomes();
            } catch (err) {
              btn.disabled = false;
              new Notice("撤销失败：" + (err as Error).message);
            }
          };
        })();
      },
      onError: (p, err) => console.error("[咕咕] 自动归档项目", p, err),
    });
    registerProjectArchiver(this.store, archiver);
    this.archiveProjectFile = (p) => {
      if (this.ai.busy) this.archiveAfterAi.add(p);
      else void archiver.handleFile(p);
    };

    const deleteGuard = new DeleteGuard({
      existsOnDisk: async (p) => (await this.store.state(p)) !== "missing",
      onConfirmedDelete: async (p) => {
        if (isProjectFile(p)) {
          const name = p.split("/").slice(-2)[0];
          if (name && (await ensureLocal(this.store, F.queue))) {
            await this.store.update(F.queue, (cur) => (cur === null ? null : setQueueDoing(cur, name, "归档")));
          }
        }
        indexWatcher.touch(p);
      },
      onError: (p, err) => console.error("[咕咕] 删除后清理", p, err),
    });
    this.register(() => deleteGuard.dispose());

    this.registerEvent(this.app.vault.on("create", (file) => {
      if (!this.app.workspace.layoutReady) return;
      deleteGuard.onCreate(file.path);
      indexWatcher.touch(file.path);
    }));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (!this.app.workspace.layoutReady) return;
      indexWatcher.touch(file.path);
      if (isProjectFile(file.path)) this.archiveProjectFile?.(file.path);
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (!this.app.workspace.layoutReady) return;
      deleteGuard.onDelete(file.path);
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (!this.app.workspace.layoutReady) return;
      deleteGuard.onCreate(file.path);
      indexWatcher.touch(oldPath);
      indexWatcher.touch(file.path);
    }));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      if (!this.app.workspace.layoutReady) return;
      if (isProjectFile(file.path)) this.archiveProjectFile?.(file.path);
    }));
  }

  /** 电脑端维护：内嵌命令行写进 .lifesystem/cli.mjs、清旧守护快照、把库里的技能链接进 .claude/skills（onload 之后空闲时跑） */
  private desktopUpkeep() {
    try {
      const node = {
        fs: nodeRequire<typeof import("fs")>("fs"),
        os: nodeRequire<typeof import("os")>("os"),
        path: nodeRequire<typeof import("path")>("path"),
      };
      // 外部 AI 用的 .lifesystem/cli.mjs：没有或不一样就写（只读的库不写；出错自己记日志）
      const base = vaultBase(this.app);
      if (base && !this.locked) syncCli(node, base, this.manifest.version);
      cleanOldGuardSnapshots(node);
      // 库里的技能链接进 .claude/skills、.agents/skills：在库里开外部 AI 就能用，不用先跑 link-skills
      if (base && !this.locked) {
        try {
          linkSkills(base, { fs: node.fs, path: node.path, home: node.os.homedir(), platform: process.platform });
        } catch (e) {
          console.error("[咕咕] 链接技能", e);
        }
      }
    } catch (e) {
      console.error("[咕咕] 清理旧快照", e);
    }
  }

  private notifiedVersion = "";
  /** 读库的版本记录：库结构代号和插件对不上就只读（运行中只会加锁，解锁要重新加载插件）；
   *  库已经升到比这个插件新的版本（另一台电脑更新过，插件文件同步到了但还没重新加载）就提示重开 */
  async checkVaultVersion() {
    this.vaultVersion = parseVersion(await this.store.read(VERSION_PATH).catch(() => null));
    const mismatch = schemaMismatch(this.vaultVersion);
    if (mismatch && !this.lock) {
      this.lock = mismatch;
      this.store.readOnly = true;
      this.refreshHomes();
    }
    const v = this.vaultVersion?.version;
    if (!this.lock && v && v !== this.notifiedVersion && cmpVersion(v, this.manifest.version) > 0) {
      this.notifiedVersion = v;
      new Notice(`库已更新到 ${v}，重开 Obsidian 后生效。`, 0);
    }
  }

  private async syncProjectName(from: string, to: string) {
    try {
      for (const name of await this.store.list(P.inbox)) {
        if (!name.endsWith(".md") || name.startsWith(".")) continue;
        const path = `${P.inbox}/${name}`;
        if (!(await ensureLocal(this.store, path))) continue;
        await this.store.update(path, (text) => text === null ? null : renameCaptureDestination(text, from, to));
      }
      if (await ensureLocal(this.store, F.routineTable)) {
        await this.store.update(F.routineTable, (text) => text === null ? null : renameProjectInTable(text, from, to));
      }
      if (await ensureLocal(this.store, F.queue)) {
        await this.store.update(F.queue, (text) => text === null ? null : renameInQueue(text, from, to));
      }
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      console.error("[咕咕] 同步项目名", e);
      new Notice(`同步项目名失败：${reason}`);
    }
  }

  /** 流转记录（设计第 4.4 节）：只有电脑上的插件写。启动时对一遍（Obsidian 没开时 AI、手机改过的卡），之后卡片属性一变就再对一遍。
   *  比较的基准是 流转.md 自己（每张卡最后记的那一步），不另存状态，所以不会重复记 */
  private watchFlows() {
    if (!Platform.isDesktopApp) return;
    const later = debouncer(() => void this.flow.record(logicalToday()).catch((e) => console.error("[咕咕] 流转记录", e)));
    this.app.workspace.onLayoutReady(() => {
      // 属性缓存建好之后再对（刚启动时可能还没读完所有文件）
      const ref = this.app.metadataCache.on("resolved", () => {
        this.app.metadataCache.offref(ref);
        later.run(0);
      });
      this.registerEvent(ref);
      later.run(3000);
    });
    const refresh = (file: TFile) => {
      const path = file.path;
      const files = [{ path, fm: this.app.metadataCache.getFileCache(file)?.frontmatter }];
      void this.flow.flows().then(async (flows) => {
        for (const f of flows) if (file.path === path && flowCards(f, files).length) await this.flow.refreshNav(f, path);
      }).catch((e) => console.error("[咕咕] 更新导航页", e));
    };
    const timers = new Map<string, number>();
    this.registerEvent(
      this.app.metadataCache.on("changed", (f, _data, cache) => {
        if (cache.frontmatter?.["流程"] !== undefined || isFlowPath(f.path)) later.run(1500);
        if (!cache.frontmatter || !f.path.startsWith(FLOW_DIR + "/") || f.parent?.name !== f.basename) return;
        const path = f.path;
        window.clearTimeout(timers.get(path));
        timers.set(path, window.setTimeout(() => {
          timers.delete(path);
          if (f.path === path) refresh(f);
        }, 1500));
      }),
    );
    this.register(() => timers.forEach(id => window.clearTimeout(id)));
    this.register(later.cancel);
    this.registerEvent(this.app.workspace.on("file-open", file => {
      if (file?.path.startsWith(FLOW_DIR + "/")) refresh(file);
    }));
  }

  async open(page: Where = "today") {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    await (leaf.view as HomeView).showPage?.(page);
    if (!this.locked && Platform.isDesktopApp && !page.startsWith("guide:")) {
      void reconcileCalendarBlocks({ app: this.app, store: this.store, today: logicalToday(), plugin: this }).catch((e) => console.error("[咕咕] 对账时间块", e));
    }
  }

  /** 重画所有主页（设置改了要马上看到） */
  refreshHomes() {
    applyCalendarStyle(document, this.settings.calendarStyle);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) void (leaf.view as HomeView).renderAll();
  }

  /** 重数所有主页侧栏的「待答」 */
  refreshPending() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) (leaf.view as HomeView).refreshPending?.();
  }

  /** 事件触发重查一次自动回顾（设置打开、确认周/季报、删除/答完询问） */
  checkAutoReview() {
    this.autoReviewScheduler?.recheck();
  }

  /** 事件触发重查一次收件箱自动整理（设置打开开关时） */
  checkAutoOrganize() {
    this.autoOrganizeScheduler?.recheck();
  }

  /** 首屏画完后放行延后的每日任务 */
  notifyFirstScreen() {
    this.startupGate?.notifyFirstScreen();
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  /** data.json 被别的设备改了（iCloud 同步过来）：重读，免得之后用内存里的旧设置整份盖回去 */
  async onExternalSettingsChange() {
    const { update } = this.settings; // 更新检查状态只属于这台电脑
    Object.assign(this.settings, await this.loadData(), { update });
    this.settings.calendarStyle = calendarStyle(this.settings.calendarStyle);
    this.refreshHomes();
  }
}
