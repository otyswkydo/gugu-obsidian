// 采集列：收件箱里还没处理的笔记。每次快速记录独立成文档。
import { localDate, p2 } from "../../day";
import { openFile } from "../../ui/open";
import type { CardContext, HomeModule } from "../../cards";
import { uniquePath } from "../../files";
import { cleanName, flowCards, folderOf, FLOW_DIR } from "../../flow/flowfile";
import { unmaskIcloud, mustBeLocal } from "../../store";
import { parseFrontmatter } from "../../frontmatter";
import { capturePath, capturePreview, composeCapture, inboxLine } from "./capture";
import { P } from "../../paths";
import { inboxNotes } from "./inbox";
import { Notice, setIcon } from "obsidian";
import { leave } from "../../ui/leave";
import { aiButton } from "../../ui/aiButton";
import { appendProjectLog } from "./dest";
import { logPath } from "../projects/logfile";
import { appendDiary, diaryPath, isDiaryDest } from "./diary";

/** 附件存进指定目录，返回嵌入链接（链接相对 from 这篇笔记） */
async function saveAttachments(ctx: CardContext, files: File[], from: string, dir: string = P.attachments): Promise<string[]> {
  const embeds: string[] = [];
  for (const f of files) {
    const names = await ctx.store.list(dir);
    const reserved = new Set(names.flatMap((name) => [name, unmaskIcloud(name)]));
    const attPath = uniquePath(dir, f.name, (x) => reserved.has(x.slice(dir.length + 1)) || ctx.store.allPaths().includes(x));
    const writtenPath = await ctx.store.writeBinary(attPath, await f.arrayBuffer());
    const att = ctx.app.vault.getFileByPath(writtenPath);
    if (!att) throw new Error(`附件尚未同步：${writtenPath}`);
    const link = ctx.app.fileManager.generateMarkdownLink(att, from);
    embeds.push(link.startsWith("!") ? link : "!" + link);
  }
  return embeds;
}

/** 记一笔选了项目：直接追加进项目的 日志.md（原话 + 附件嵌入），不经过收件箱 */
export async function saveProjectNote(ctx: CardContext, projectPath: string, text: string, files: File[]): Promise<void> {
  const embeds = await saveAttachments(ctx, files, logPath(projectPath));
  await appendProjectLog(ctx.store, projectPath, ctx.today, text, embeds);
}

/** 把原话和附件追加到素材节，保留其余正文和换行。 */
function appendMaterial(cur: string, entry: string): string {
  const nl = cur.includes("\r\n") ? "\r\n" : "\n";
  const lines = cur.split(nl);
  const start = lines.findIndex(line => /^##[ \t]+素材[ \t]*$/.test(line));
  let end = start >= 0
    ? lines.findIndex((line, i) => i > start && /^##[ \t]+/.test(line))
    : lines.findIndex(line => /^##[ \t]+记录[ \t]*$/.test(line));
  if (end < 0) end = lines.length;
  while (end > start + 1 && !lines[end - 1].trim()) end--;
  const insert = start < 0 ? ["", "## 素材"] : [];
  insert.push(...entry.split("\n"));
  if (end === lines.length || lines[end]?.trim()) insert.push("");
  lines.splice(end, 0, ...insert);
  return lines.join(nl);
}

export async function saveFlowNote(ctx: CardContext, flowName: string, text: string, files: File[]): Promise<{ path: string; created: boolean }> {
  const service = ctx.plugin.flow;
  const flow = (await service.flows()).find(f => f.name === flowName);
  if (!flow) throw new Error(`找不到流程台 ${flowName}`);
  const now = new Date();
  const name = cleanName([...cleanName(text.split(/\r?\n/, 1)[0])].slice(0, 20).join(""))
    || `记一笔 ${p2(now.getHours())}${p2(now.getMinutes())}`;
  const path = `${FLOW_DIR}/${flowName}/${name}/${name}.md`;
  await mustBeLocal(ctx.store, path, `文件尚未下载：${path}`);
  // 刚建卡时属性缓存可能还没就绪，用导航页原文识别同名卡。
  const isCard = (content: string) => flowCards(flow, [{ path, fm: parseFrontmatter(content).fm }]).length > 0;
  let current = await ctx.store.read(path);
  let created = false;
  if (current === null) {
    try {
      await service.create(flow, flow.steps[0].name, name, ctx.today, text);
      created = true;
    } catch (err) {
      // 同时记入同一张新卡时，另一次保存可能已经建好了它。
      current = await ctx.store.read(path);
      if (current === null) throw err;
    }
  }
  if (current !== null && !isCard(current)) throw new Error(`已有同名文件「${name}」`);
  const embeds = await saveAttachments(ctx, files, path, folderOf(path) + "/素材");
  const entry = [`- ${ctx.today}：${text.replace(/\r?\n/g, "\n  ")}`, ...embeds.map(link => "  " + link)].join("\n");
  await ctx.store.update(path, cur => {
    if (cur === null || !isCard(cur)) throw new Error(`找不到流程卡 ${path}`);
    return appendMaterial(cur, entry);
  });
  return { path, created };
}

const hhmm = (now: Date) => `${p2(now.getHours())}${p2(now.getMinutes())}`;

/** 追加一条进当天日记（去向是开心、困扰、日记），返回日记路径和这一条的块 id */
export async function saveDiary(ctx: CardContext, dest: string, text: string, files: File[] = []): Promise<{ path: string; id: string }> {
  const path = diaryPath(ctx.today);
  const embeds = await saveAttachments(ctx, files, path);
  const time = hhmm(new Date());
  let id = "";
  await ctx.store.update(path, (cur) => {
    const r = appendDiary(cur, dest, text, time, embeds);
    id = r.id;
    return r.text;
  });
  return { path, id };
}

/** 记下：去向是开心、困扰、日记的直接追加进当天日记；其余每次新建一篇收件箱笔记。返回写进的文件路径。 */
export async function saveCapture(ctx: CardContext, text: string, files: File[], dest: string | null): Promise<string> {
  if (isDiaryDest(dest)) return (await saveDiary(ctx, dest, text, files)).path;
  const time = hhmm(new Date());
  const inboxNames = await ctx.store.list(P.inbox);
  const taken = new Set(inboxNames.flatMap((name) => [name, unmaskIcloud(name)]));
  let path = capturePath(ctx.today, time, text, (p) => taken.has(p.slice(P.inbox.length + 1)));
  const embeds = await saveAttachments(ctx, files, path);
  const body = composeCapture(text, embeds, dest);
  for (let n = 0; n < 100; n++) {
    if (await ctx.store.update(path, (cur) => cur === null ? body : null)) return path;
    taken.add(path.slice(P.inbox.length + 1));
    path = capturePath(ctx.today, time, text, (p) => taken.has(p.slice(P.inbox.length + 1)));
  }
  throw new Error("文件名冲突，请重试");
}


export const capture: HomeModule = {
  id: "capture",
  cards: [
    {
      id: "inbox",
      column: "capture",
      order: 20,
      watches: (path) => path.startsWith(P.inbox + "/"),
      render(el, ctx) {
        const notes = inboxNotes(ctx.app.vault.getFiles().map((f) => ({ path: f.path, mtime: f.stat.mtime, file: f })));
        ctx.badge(notes.length ? String(notes.length) : "");
        if (!notes.length) return;
        // 「未处理」是收件箱里所有待 AI 处理的笔记；卡片按规则先显示 6 行。
        // 「AI 整理」是这个模块唯一的主按钮，放在标题行最右；手机上点了排进 整理/待 AI/，旁边写明电脑打开主页时处理（#172）
        ctx.headerSlot((bar) => { aiButton(bar, "AI 整理", "整理收件箱笔记并归类", () => ctx.ai("整理笔记", `收件箱里这次要整理的 ${notes.length} 篇：${notes.map((n) => n.file.name).join("、")}`), { className: "ls-btn-primary" }); });
        for (const n of notes) {
          const row = el.createDiv({ cls: "lh-tile lh-inbox-row" });
          const open = row.createDiv({ cls: "lh-inbox-open lh-link" });
          const title = open.createDiv({ cls: "lh-tile-title", text: n.file.basename });
          const content = n.file.extension === "md" ? ctx.app.vault.cachedRead(n.file).catch(() => "") : Promise.resolve("");
          void content.then((raw) => {
            if (!row.isConnected) return;
            const line = inboxLine(n.file.basename, n.file.extension === "md" ? capturePreview(raw, n.file.name) : "");
            title.setText(line.title);
            if (line.summary) open.createSpan({ cls: "lh-inbox-summary", text: line.summary });
            const match = /^(?:去向\s*:\s*|去向\s*：\s*)(.+)$/m.exec(raw);
            const time = new Date(n.file.stat.mtime);
            const date = localDate(time);
            if (match) open.createSpan({ cls: "ls-tag lh-pill lh-inbox-dest", text: match[1].trim() });
            open.createSpan({ cls: "lh-meta lh-inbox-time", text: date === ctx.today ? `${p2(time.getHours())}:${p2(time.getMinutes())}` : `${date.slice(5, 7)}-${date.slice(8, 10)}` });
          });
          open.onclick = () => openFile(ctx.app, n.file);
          const del = row.createEl("button", { cls: "ls-btn-icon", attr: { "aria-label": "删除" } });
          setIcon(del, "trash-2");
          let armed = false;
          del.onclick = async (event) => {
            event.stopPropagation();
            if (!armed) {
              armed = true;
              del.setText("确定");
              del.setAttr("aria-label", "确定删除");
              del.addClass("is-warn");
              window.setTimeout(() => { armed = false; del.empty(); setIcon(del, "trash-2"); del.setAttr("aria-label", "删除"); del.removeClass("is-warn"); }, 3000);
              return;
            }
            try {
              await ctx.store.trash(n.path);
              await leave(row);
              row.remove();
              ctx.refresh("inbox");
            } catch (e) { new Notice("删除失败：" + (e as Error).message); }
          };
        }
      },
    },
  ],
};
