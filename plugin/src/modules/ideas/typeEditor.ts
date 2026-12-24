import { Notice, setIcon, type TFile } from "obsidian";
import { enter } from "../../ui/leave";
import type { CardContext } from "../../cards";
import { openPanel } from "../../ui/modal";
import { snapList } from "../../ui/snapWindow";
import { parseFm, setFrontmatter } from "../../frontmatter";
import { requireFile } from "../../store";
import { OTHER_TYPE, addWorkType, countByType, isWorkNote, kindOf, normalizeWorkTypes, removeWorkType, renameWorkType, workFolder, type WorkType } from "./works";

/** 修改类型时，作品属性与路径一起变动。 */
export function openTypeEditor(anchor: HTMLElement, ctx: CardContext) {
  const plugin = ctx.plugin;
  const { vault, fileManager } = ctx.app;
  const works = () => vault.getMarkdownFiles().filter((f) => isWorkNote(f.path));
  const readKind = (file: TFile) => ctx.app.metadataCache.getFileCache(file)?.frontmatter?.["类型"];
  const commit = async (next: WorkType[]) => {
    const previous = plugin.settings.workTypes;
    plugin.settings.workTypes = next;
    try { await plugin.saveSettings(); }
    catch (error) { plugin.settings.workTypes = previous; throw error; }
    plugin.refreshHomes();
  };
  const changeType = async (from: string, to: string, next: WorkType[]) => {
    const dir = workFolder(to);
    const types = normalizeWorkTypes(plugin.settings.workTypes);
    const files = works().filter((file) => kindOf(readKind(file), types) === from);
    const plan: { file: TFile; path: string; target: string }[] = [];
    const newType = JSON.stringify(to);
    for (const file of files) {
      const path = file.path;
      const target = `${dir}/${file.name}`;
      if (target !== path && (plan.some((item) => item.target === target) || await ctx.store.state(target) !== "missing")) {
        throw new Error(`目标已存在：${target}`);
      }
      const before = await requireFile(ctx.store, path);
      if (parseFm(before).类型 !== from) throw new Error(`作品类型已变动：${path}`);
      setFrontmatter(before, { 类型: newType });
      plan.push({ file, path, target });
    }
    if (plan.some(({ path, target }) => path !== target) && !(await vault.adapter.exists(dir))) await vault.createFolder(dir);
    const undo: (() => Promise<unknown>)[] = [];
    try {
      for (const { file, path, target } of plan) {
        let before = "";
        let after = "";
        if (!(await ctx.store.update(path, (cur) => {
          // 前一篇移动时，Obsidian 可能已经更新了这篇里的链接。
          if (cur === null || parseFm(cur).类型 !== from) throw new Error(`作品类型已变动：${path}`);
          before = cur;
          after = setFrontmatter(cur, { 类型: newType });
          return after;
        }))) throw new Error(`无法更新作品类型：${path}`);
        undo.push(() => ctx.store.update(file.path, (cur) => {
          if (cur === after) return before;
          if (cur === null || parseFm(cur).类型 !== to) throw new Error(`无法恢复作品类型：${file.path}`);
          return setFrontmatter(cur, { 类型: JSON.stringify(from) });
        }));
        if (target === path) continue;
        if (await ctx.store.state(target) !== "missing") throw new Error(`目标已存在：${target}`);
        await fileManager.renameFile(file, target);
        undo.push(() => fileManager.renameFile(file, path));
      }
      await commit(next);
    } catch (error) {
      const failures = [];
      for (const restore of undo.reverse()) {
        try { await restore(); }
        catch (failure) { failures.push((failure as Error).message); }
      }
      if (failures.length) throw new Error(`${(error as Error).message}。恢复失败：${failures.join("、")}`);
      throw error;
    }
  };
  openPanel(ctx.app, "编辑作品类型", "lh-type-modal", (el) => {
    let delAsk: string | null = null;
    let saving = false;
    const save = async (run: () => Promise<void>) => {
      if (saving) return;
      saving = true;
      try { await run(); }
      catch (error) { new Notice((error as Error).message); }
      finally { saving = false; paint(); }
    };
    const paint = () => {
      el.empty();
      const types = normalizeWorkTypes(plugin.settings.workTypes);
      const counts = countByType(works().map((f) => kindOf(readKind(f), types)), types);
      snapList(el.createDiv({ cls: "lh-type-list" }), types, (el, t) => {
        const row = el.createDiv({ cls: "lh-type-row" });
        const input = row.createEl("input", { cls: "lh-input", attr: { type: "text", "aria-label": "类型名", ...(t.name === OTHER_TYPE ? { readonly: "" } : {}) } });
        input.value = t.name;
        if (t.name === OTHER_TYPE) row.createSpan({ cls: "lh-type-ph" });
        else {
          const commitName = async () => {
            if (input.value.trim() === t.name) return;
            const next = renameWorkType(types, t.name, input.value);
            if (!next) { new Notice("请用可作文件夹名的类型名称，且不能重名"); input.value = t.name; return; }
            await save(() => changeType(t.name, input.value.trim(), next));
          };
          input.onblur = () => void commitName();
          input.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) input.blur(); };
          const del = row.createEl("button", { cls: "ls-btn-icon", attr: { type: "button", "aria-label": `删除类型 ${t.name}` } });
          setIcon(del, "x");
          del.onclick = () => { delAsk = t.name; paint(); };
        }
        if (delAsk === t.name) {
          const ask = el.createDiv({ cls: "lh-meta lh-type-ask", text: `${counts[t.name] ?? 0} 部作品会归到「${OTHER_TYPE}」` });
          enter(ask);
          const ok = ask.createEl("button", { cls: "ls-btn", text: "确认", attr: { type: "button" } });
          ok.onclick = () => void save(async () => {
            await changeType(t.name, OTHER_TYPE, removeWorkType(types, t.name));
            delAsk = null;
          });
          ask.createEl("button", { cls: "ls-btn-text", text: "取消", attr: { type: "button" } }).onclick = () => { delAsk = null; paint(); };
        }
      }, { key: "work-types" });
      const add = el.createEl("button", { cls: "ls-btn lh-type-add", attr: { type: "button" } });
      setIcon(add.createSpan({ cls: "lh-btn-icon" }), "plus");
      add.createSpan({ text: "添加类型" });
      add.onclick = async () => {
        let n = "新类型";
        for (let i = 2; !addWorkType(types, n); i++) n = `新类型 ${i}`;
        await save(async () => {
          await commit(addWorkType(types, n)!);
        });
        const last = [...el.querySelectorAll<HTMLInputElement>("input")].find((x) => x.value === n);
        last?.focus();
        last?.select();
      };
    };
    paint();
  }, { trigger: anchor });
}
