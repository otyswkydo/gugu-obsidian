// 主页上有哪些模块。增删模块 = 增删这里的一行 + src/modules/<模块>/ 文件夹。
import type { HomeModule } from "../cards";
import { checkin } from "./checkin";
import { routines } from "./routines";
import { capture } from "./capture";
import { ask } from "./ask";
import { projectsModule } from "./projects";
import { calendar } from "./calendar";
import { ideas } from "./ideas";
import { week } from "./week";
import { direction } from "./direction";
import { nourish } from "./ideas/nourish";
import { input } from "./input";
import { todo } from "./todo";
import { onboarding } from "./onboarding";
import { experience } from "./projects/experience";

export const MODULES: HomeModule[] = [onboarding, checkin, input, projectsModule, calendar, todo, routines, ask, ideas, capture, week, direction, nourish, experience];
