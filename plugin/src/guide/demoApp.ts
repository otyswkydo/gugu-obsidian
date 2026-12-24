// 示例库用的 app：真实页面组件用 app.vault / metadataCache 读文件，这里把它们接到内存 Store 上，
// 不碰用户的库。没有覆盖的属性（Modal 要的 scope、localStorage 等）仍用真 app。
// 打开文件、打开链接在示例里只给提示，不真的打开。
import type { App, TFile as TFileClass } from "obsidian";
import type { PluginHost, Settings } from "../host";
import { MemStore } from "../memstore";
import { FlowService } from "../flow/service";
import { P } from "../paths";
import { batchTextFiles, importFiles, type Importer } from "../import/plan";
import type { Http } from "../modules/calendar/caldav";
import { DEFAULT_WORK_TYPES, isWorkNote } from "../modules/ideas/works";
import { keychain, writeCreds, writeSubs } from "../credentials";
import { demoCalendar, demoEditableCalendars } from "./calendar";
import { DEMO_TODAY, demoAttachments, demoFiles } from "./vault";

/** 运行时才有的东西（obsidian 包在测试里没有实现），由调用方传入 */
export interface DemoDeps {
  TFile: typeof TFileClass;
  parseYaml(text: string): unknown;
  notice(text: string): void;
}

const WRITE = /^(create|modify|rename|delete|trash|append|copy|process|write|save|move|remove|mkdir|rmdir|set|add|update|register)/i;
const OPEN = /^(open|split|detach|reveal|duplicate|ensure)/i;

/** 拦截写入类方法（按 blocked 判断）只给提示，不执行；属性照旧读，赋值丢掉（不碰真对象） */
function guardProxy<T extends object>(real: T, over: Record<string, unknown>, blocked: (key: string | symbol) => boolean, say: (t: string) => void): T {
  return new Proxy(real, {
    get(target, key) {
      if (typeof key === "string" && key in over) return over[key];
      const v = Reflect.get(target, key, target);
      if (typeof v === "function") return blocked(key) ? async () => void say(`示例库里不能${String(key)}`) : v.bind(target);
      return v;
    },
    set: () => true,
  });
}

/** 默认拦住：没有在 over 里接到内存的写类方法（按名字前缀兜底）只给提示，不执行；读类方法和属性照旧委托给 real */
const deny = <T extends object>(real: T, over: Record<string, unknown>, say: (t: string) => void, bad: RegExp = WRITE): T =>
  guardProxy(real, over, (k) => typeof k === "string" && bad.test(k), say);

/** 只放行列出的方法，别的函数都只给提示；属性照旧读，赋值丢掉（不碰真对象） */
const allow = <T extends object>(real: T, over: Record<string, unknown>, ok: string[], say: (t: string) => void): T =>
  guardProxy(real, over, (k) => typeof k !== "string" || !ok.includes(k), say);

const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

export function demoApp(real: App, store: MemStore, deps: DemoDeps): App {
  const files = new Map<string, TFileClass>();
  const fileOf = (path: string): TFileClass | null => {
    if (!store.files.has(path) && !store.binaries.has(path)) return null;
    let f = files.get(path);
    if (!f) {
      const name = nameOf(path);
      const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
      const now = Date.now();
      f = Object.assign(Object.create(deps.TFile.prototype), {
        path,
        name,
        extension: ext,
        basename: ext ? name.slice(0, -ext.length - 1) : name,
        parent: { path: dirOf(path), name: nameOf(dirOf(path)) },
        stat: { ctime: store.mtimes.get(path) ?? now, mtime: store.mtimes.get(path) ?? now, size: store.files.get(path)?.length ?? 0 },
      }) as TFileClass;
      files.set(path, f);
    }
    return f;
  };
  const md = () => [...store.files.keys()].filter((p) => p.endsWith(".md")).sort().map((p) => fileOf(p)!);
  const frontmatter = (path: string): Record<string, unknown> | undefined => {
    const m = /^---\r?\n([\s\S]*?)\r?\n?---/.exec(store.files.get(path) ?? "");
    if (!m) return undefined;
    try {
      return (deps.parseYaml(m[1]) as Record<string, unknown>) ?? undefined;
    } catch {
      return undefined;
    }
  };
  const pathOf = (f: TFileClass | string) => (typeof f === "string" ? f : f.path);
  const noop = () => ({ openFile: async () => deps.notice("示例库里不打开文件") });
  const ref = { e: "demo" };

  const vault = deny(real.vault, {
    adapter: {
      read: async (p: string) => store.files.get(p) ?? "",
      exists: async (p: string) => store.files.has(p) || store.binaries.has(p),
      write: async (p: string, t: string) => void store.files.set(p, t),
    },
    getMarkdownFiles: md,
    getFiles: () => store.allPaths().map((p) => fileOf(p)!),
    getFileByPath: fileOf,
    getAbstractFileByPath: fileOf,
    read: async (f: TFileClass) => store.files.get(f.path) ?? "",
    cachedRead: async (f: TFileClass) => store.files.get(f.path) ?? "",
    process: async (f: TFileClass, fn: (t: string) => string) => {
      const next = fn(store.files.get(f.path) ?? "");
      store.files.set(f.path, next);
      return next;
    },
    modify: async (f: TFileClass, t: string) => void store.files.set(f.path, t),
    create: async (p: string, t: string) => (store.files.set(p, t), fileOf(p)),
    createFolder: async () => {},
    trash: async (f: TFileClass) => void store.files.delete(f.path),
    delete: async (f: TFileClass) => void store.files.delete(f.path),
    getResourcePath: (f: TFileClass) => {
      const png = demoAttachments[f.path];
      return png && store.binaries.has(f.path) ? `data:image/png;base64,${png}` : "";
    },
    on: () => ref,
    off: () => {},
  }, deps.notice);
  const metadataCache = deny(real.metadataCache, {
    getFileCache: (f: TFileClass) => (f ? { frontmatter: frontmatter(f.path) } : null),
    getCache: (p: string) => ({ frontmatter: frontmatter(p) }),
    getFirstLinkpathDest: (link: string) => {
      const name = link.split("#")[0].replace(/\.md$/, "");
      return md().find((f) => f.basename === name || f.path === `${name}.md`) ??
        fileOf(name) ?? fileOf([...store.binaries.keys()].find((p) => nameOf(p) === name) ?? "");
    },
    on: () => ref,
    off: () => {},
  }, deps.notice, /^$/);
  const workspace = deny(real.workspace, {
    getLeaf: noop,
    openLinkText: async () => deps.notice("示例库里不打开文件"),
    getLeavesOfType: () => [],
  }, deps.notice, new RegExp(`${WRITE.source}|${OPEN.source}`, "i"));
  const fileManager = deny(real.fileManager, {
    generateMarkdownLink: (f: TFileClass | string) => `[[${nameOf(pathOf(f)).replace(/\.md$/, "")}]]`,
    renameFile: async (f: TFileClass, to: string) => {
      const from = f.path;
      if (!isWorkNote(from) || !isWorkNote(to) || fileOf(from) !== f) {
        deps.notice("示例库里不能renameFile");
        return;
      }
      const dest = await store.move(from, to);
      files.delete(from);
      Object.assign(f, fileOf(dest));
      files.set(dest, f);
    },
  }, deps.notice);
  const localStorage = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const secretStorage = { getSecret: (id: string) => secrets.get(id) ?? null, setSecret: (id: string, v: string) => void secrets.set(id, v) };
  // Modal 的宿主能力仍交给 Obsidian，示例库的偏好跟示例文件一起留在内存。
  return new Proxy(real, {
    get(target, key) {
      const over: Record<string, unknown> = {
        vault, metadataCache, workspace, fileManager, secretStorage,
        loadLocalStorage: (name: string) => localStorage.get(name) ?? null,
        saveLocalStorage: (name: string, value: unknown) => void localStorage.set(name, value),
      };
      if (typeof key === "string" && key in over) return over[key];
      const v = Reflect.get(target, key, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  }) as App;
}

/** 示例里的 plugin：app、store、flow、ai 换成内存版，settings 是一份拷贝（改了不影响真设置），
 *  saveSettings / saveData 等写类方法只给提示。只放行 open（在指南里换页）和 loadData */
function demoPlugin(real: PluginHost, over: { app: App; store: MemStore; flow: FlowService }, say: (t: string) => void): PluginHost {
  const ai = allow(real.ai, { request: async () => say("示例库里不能叫 AI，回到「我的库」再用") }, ["on", "off"], say);
  const settings = JSON.parse(JSON.stringify(real.settings)) as Settings;
  settings.editableCals = [...demoEditableCalendars];
  settings.writeAppleCal = false;
  settings.autoReview = true;
  settings.autoOrganize = true;
  settings.workTypes = DEFAULT_WORK_TYPES.map((type) => ({ ...type }));
  const importer: Importer = {
    async status() {
      const { candidates, excluded } = importFiles(over.store.allPaths());
      return {
        candidates, excluded, readable: batchTextFiles(candidates).length, stored: 0, needText: 0,
        withText: 0, converting: 0, installing: [], missingTool: [], failed: [], partial: [], aiError: null,
        unfinished: null, running: false, nextBatch: 0,
      };
    },
    onChange: () => () => {},
    install: async () => say("回到「我的库」再安装"),
    retry: async () => {},
    start: async () => say("回到「我的库」再导入"),
  };
  return allow(real, { ...over, ai, importer, settings }, ["open", "loadData"], say);
}

/** 一次示例会话需要的东西 */
export interface DemoSession {
  store: MemStore;
  app: App;
  plugin: PluginHost;
  today: string;
  http: Http;
}

export function makeDemo(real: App, plugin: PluginHost, deps: DemoDeps): DemoSession {
  const store = new MemStore(demoFiles());
  for (const [path, png] of Object.entries(demoAttachments)) {
    store.binaries.set(path, Uint8Array.from(atob(png), (c) => c.charCodeAt(0)).buffer);
  }
  for (const path of store.allPaths()) {
    if (!path.startsWith(P.inbox + "/")) continue;
    const time = /^(\d{4}-\d{2}-\d{2}) (\d{2})(\d{2}) /.exec(nameOf(path));
    if (time) store.mtimes.set(path, Date.parse(`${time[1]}T${time[2]}:${time[3]}:00`));
  }
  const app = demoApp(real, store, deps);
  const flow = new FlowService(store, () => app.vault.getMarkdownFiles().map((f) => ({ path: f.path, fm: app.metadataCache.getFileCache(f)?.frontmatter })));
  const { http, creds, subs } = demoCalendar();
  const secrets = keychain(app.secretStorage);
  writeCreds(secrets, creds);
  writeSubs(secrets, subs);
  return { store, app, plugin: demoPlugin(plugin, { app, store, flow }, deps.notice), today: DEMO_TODAY, http };
}
