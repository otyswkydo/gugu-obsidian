// 文件读写的抽象。插件里用 Obsidian 的 vault 实现，测试里用内存实现。
export type FileState = "missing" | "local" | "remote"; // remote = iCloud 占位符或内容还没下载

export const unmaskIcloud = (name: string): string => name.replace(/^\.(.+)\.icloud$/u, "$1");
export const icloudPlaceholder = (name: string): string => `.${name}.icloud`;

export interface Store {
  /** 读文件；不存在时返回 null */
  read(path: string): Promise<string | null>;
  /** 只给显示用的读：Obsidian 的内存缓存（重绘不碰磁盘）。读后要改写的用 read / update */
  readCached(path: string): Promise<string | null>;
  /** 列出文件夹下直接的文件名（包括 .xxx.icloud 这样的隐藏占位符）；文件夹不存在时返回 [] */
  list(dir: string): Promise<string[]>;
  state(path: string): Promise<FileState>;
  /** 插件马上要删、要移走这个文件：随后的文件事件当自己的改动，不重画页面（可选，测试里不实现） */
  quietly?(path: string): void;
  /** 请 iCloud 把文件下载下来（尽力而为） */
  requestDownload(path: string): Promise<void>;
  /**
   * 原子的“读-改-写”：fn 收到当前内容（不存在为 null），返回新内容（null 或相同 = 不写）。
   * 如果读完到写之前文件被别人改了，用新内容重新调用 fn，不会覆盖掉别人的改动。返回是否真的写了。
   */
  update(path: string, fn: (cur: string | null) => string | null): Promise<boolean>;
  /** 新建一个二进制文件（附件）；文件夹不存在就建。返回最后的路径（别的插件可能会改名） */
  writeBinary(path: string, data: ArrayBuffer, mtime?: number): Promise<string>;
  /** 移动文件；目标已存在时自动加序号。返回实际的目标路径 */
  move(from: string, to: string): Promise<string>;
  /** 把文件移进当前库的废纸篓。 */
  trash(path: string): Promise<void>;
  /** 整个文件夹一次移走（里面的文件一起）；目标已存在就报错，不合并。返回目标路径 */
  moveFolder(from: string, to: string): Promise<string>;
  sleep(ms: number): Promise<void>;
  /** 库里所有文件的路径（找子文件夹里的文件用） */
  allPaths(): string[];
  /** 文件修改时间（毫秒）；不支持或文件不在索引里时返回 null */
  mtime?(path: string): number | null;
  /** 开启一轮读取批次（如一次主页渲染）：同批次内同一文件只读一次，批次结束立即清空（不做跨轮缓存）。返回结束函数 */
  beginReadBatch?(): () => void;
  /** 文件被写入或外部同步改动时失效当前读取批次中的对应路径（不传则清空整批） */
  invalidateReadBatch?(path?: string): void;
}

/** 文件内容不在本地（iCloud 占位符 / dataless）时先请求下载，等一会儿。返回 false 表示拿不到 */
export async function ensureLocal(store: Store, path: string, timeoutMs = 30000): Promise<boolean> {
  const s = await store.state(path);
  if (s !== "remote") return true; // 在本地，或者根本不存在（当作新文件）
  await store.requestDownload(path);
  for (let waited = 0; waited < timeoutMs; waited += 200) {
    if ((await store.state(path)) === "local") return true;
    await store.sleep(200);
  }
  return (await store.state(path)) === "local";
}

/** 文件没能下载到本地时，抛出调用方提供的提示。 */
export async function mustBeLocal(store: Store, path: string, message: string, timeoutMs?: number): Promise<void> {
  if (!(await ensureLocal(store, path, timeoutMs))) throw new Error(message);
}

/** 要改的文件还不能动：iCloud 没下载下来，或者文件不存在。调用方整批不写，提示用户处理好再试 */
export class NotReadyError extends Error {}

/** 要读改的已有文件：先确认在本机、存在，否则抛 NotReadyError */
export async function requireFile(store: Store, path: string, timeoutMs?: number): Promise<string> {
  const name = path.split("/").slice(-2).join("/");
  if (!(await ensureLocal(store, path, timeoutMs))) throw new NotReadyError(`iCloud 文件还没下载下来：${name}`);
  const text = await store.read(path);
  if (text === null) throw new NotReadyError(`找不到 ${name}`);
  return text;
}

/** 每个 Store 一份服务：示例库用自己的内存 Store，不能和真库共用同一个服务对象。
 *  多出来的参数只在第一次建的时候用；reset() 丢掉所有已建的（设置变了要重建时用） */
export function perStore<T, A extends unknown[] = []>(make: (store: Store, ...args: A) => T): ((store: Store, ...args: A) => T) & { reset(): void } {
  let made = new WeakMap<Store, T>();
  const get = (store: Store, ...args: A) => {
    let v = made.get(store);
    if (!v) made.set(store, (v = make(store, ...args)));
    return v;
  };
  return Object.assign(get, { reset: () => void (made = new WeakMap()) });
}
