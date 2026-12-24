// 一次示例会话：一份内存里的示例库 + 指向它的 app / plugin。页面组件照常读写，改的只是内存；
// 切回「我的库」或重新进指南就丢掉。
import { Notice, TFile, parseYaml, type App } from "obsidian";
import type { PluginHost } from "../host";
import { makeDemo, type DemoSession } from "./demoApp";

export type { DemoSession };

export const enterDemo = (real: App, plugin: PluginHost): DemoSession =>
  makeDemo(real, plugin, { TFile, parseYaml, notice: (t) => void new Notice(t) });
