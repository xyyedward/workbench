# 今日工作台 Workbench · AI 上下文包

> 供 AI 快速接手本项目的结构化说明。事实以代码为准；本文件描述的是 2026-11-29 的工作状态。

## 1. 项目元信息

```json
{
  "name": "workbench",
  "productName": "今日工作台",
  "version": "2.5.0",
  "appId": "com.workbench.daily",
  "platform": "Windows 10/11 x64",
  "stack": ["Electron 45", "原生 HTML/CSS/JS", "Node.js", "electron-builder"],
  "renderer": "index.html 单文件（含内联脚本与样式）",
  "dataVersion": 4,
  "dataDir": "<程序目录>/WorkbenchData",
  "tests": { "framework": "node:test + vm", "count": 66, "files": 4 },
  "artifacts": {
    "installer": "dist/Workbench-Setup-2.5.0.exe",
    "size": 112761756,
    "sha256": "DF774DD4BD1D55D0289DA1075FB20FDD9DF35F3260CF8D83D78568E16DFA0AF8",
    "signed": false
  }
}
```

产品定位：一个人的、离线的、开机 30 秒就能用的今日工作台。不做账号、云同步、团队协作、项目管理套件、移动端。

## 2. 文件地图

| 路径 | 作用 |
|---|---|
| `main.js` | 主进程：窗口、单实例、数据读写、备份、IPC、天气、导出/导入、小窗 |
| `preload.js` | contextBridge 暴露 `window.electronAPI`（18 个 IPC 通道） |
| `index.html` | 全部界面：样式、DOM、内联脚本（约 3.9k 行脚本） |
| `test/helper.js` | 测试基建：正则提取 `index.html` 与 `main.js` 中的函数，在 vm 沙箱运行 |
| `test/model.test.js` | 数据归一化、状态、可见性、重复任务、Markdown 导出 |
| `test/views.test.js` | 看板、四象限、时间线、月日历渲染 |
| `test/main-data.test.js` | 原子写、每日备份、升级备份、备份回退 |
| `test/ics.test.js` | 提醒时间、全天/定时事件、RRULE、转义折叠、导出接线 |
| `使用指南.md` | 用户文档（会被打进安装包） |
| `产品定位与边界.md` | 产品决策依据，含不做清单 |
| `.trae/documents/*.md` | 历次实施方案（v4 重构、单元测试、重复任务） |
| `build/icon.ico` | 应用图标 |
| `dist/WorkbenchData/` | 本机真实用户数据，禁止删除或用于测试 |

## 3. 关键代码锚点（index.html）

| 功能 | 函数 | 行号 |
|---|---|---|
| 任务归一化（含 `remindTime` 校验） | `normalizeTask` | 1752 |
| 重复规则归一化 | `normalizeRepeat` | 1609 |
| 计算下一次计划日 | `nextOccurrence` | 1629 |
| 完成时生成下一条 | `ensureNextOccurrence` | 1646 |
| 当天可见任务 | `visibleOn` / `itemsOn` | 1700 / 1711 |
| 首次示例数据 | `seed` | 1733 |
| 看板 / 四象限 / 时间线 / 日历 | `renderBoard` 等 | 1935 / 1966 / 1997 / 2030 |
| 编辑弹窗与提交 | `openModal` / `submit` | 2284 / 2398 |
| 拖拽移动 | `moveTask` | 2558 |
| ICS 生成 | `buildICS` 及 `ics*` 辅助函数 | 3813–3870 |
| 导出入口 | `exportBackup(kind)` | 3874 |

主进程数据链路：`readData` → `normalizeRaw` → 渲染层；`data:save` → `writeData`（`preV4Backup` + `dailyBackup` + 临时文件 + rename）。

## 4. 数据模型（v4）

```json
{
  "v": 4,
  "tasks": [{
    "id": "string", "title": "string", "note": "string",
    "status": "todo|doing|done",
    "scheduledDate": "YYYY-MM-DD", "startDate": "YYYY-MM-DD|null", "dueDate": "YYYY-MM-DD|null",
    "completedAt": "ISO|null", "important": true, "urgent": false,
    "estimate": "分钟|null", "progress": "0-100",
    "subtasks": [{ "id": "string", "title": "string", "done": true }],
    "projectId": "string|null",
    "remindTime": "HH:MM|null",
    "repeat": { "freq": "daily|weekly|monthly|days", "days": 1, "anchorDay": 22 },
    "repeatOf": "string|null",
    "createdAt": "ISO", "updatedAt": "ISO", "deletedAt": "ISO|null"
  }],
  "habits": [{ "id": "string", "title": "string", "every": 1, "startDate": "YYYY-MM-DD", "estimate": "分钟|null", "history": { "YYYY-MM-DD": true } }],
  "projects": [{ "id": "string", "name": "string" }]
}
```

要点：
- `remindTime` 只接受 `^([01]\d|2[0-3]):[0-5]\d$`，否则归一化为 `null`。
- 软删除用 `deletedAt`；`activeTasks()` 会排除已删除项。
- 每月重复保存 `anchorDay`（原始号数），避免 31 → 28 → 28 漂移。
- 版本仍是 v4，新增可选字段不需要迁移，但主进程写盘时需完整序列化。

## 5. 核心机制

**数据可靠性**
- 原子写：`tasks.json.tmp` 写完后 `rename` 覆盖。
- 每日首次写入前快照到 `backups/tasks-YYYY-MM-DD.json`，保留最近 7 份。
- 读取失败时回退最近备份。
- 首次从 v0/v3 写入 v4 前保留 `tasks.json.pre-v4.bak`，已存在不覆盖。
- 数据目录优先用户自选；不可写时回退系统目录。

**重复任务**
- 完成后保留历史实例，立即生成下一条；撤销完成时删除未被改动的下一条。
- 开始/截止日期按计划日推进的天数同步顺延。
- 漏做按周期逐条补生成，以「延续」呈现，不批量跳过。

**ICS 导出（`buildICS`）**
- 只导出有计划日期的未完成任务（调用方传 `activeTasks()`）。
- 无 `remindTime`：`VALUE=DATE` 全天事件；`DTEND` 为 max(计划日, 截止日) 的次日。
- 有 `remindTime`：本地浮动时间（不加 TZID），结束时间 = 提醒时间 + `estimate`，缺省 30 分钟。
- 定时事件附 `VALARM / TRIGGER;RELATED=START:PT0M`。
- RRULE：`FREQ=DAILY` / `FREQ=WEEKLY` / `FREQ=MONTHLY;BYMONTHDAY=<anchorDay>` / `FREQ=DAILY;INTERVAL=<days>`。
- CRLF 行尾，转义反斜杠/换行/分号/逗号，超过 73 字符折行（续行以空格开头）。
- UID 为 `<task.id>@workbench.local`。

**导出格式映射**
- 渲染层 `exportBackup('json'|'md'|'ics')` → `exportData(content, format)` → 主进程 `data:export` → 保存对话框，扩展名 ics/md/json。

## 6. 开发与验证

```powershell
npm test                 # 66 项单元测试
npm start                # 开发运行（数据写到工作区根目录 WorkbenchData）
npm run dist             # 构建 NSIS 安装包
npm run dist:portable    # 构建便携版（备用）
node --check main.js; node --check preload.js
```

前端语法检查（不执行 DOM 初始化）：

```powershell
node -e "const fs=require('fs');const h=fs.readFileSync('index.html','utf8');new Function(h.match(/<script>([\s\S]*?)<\/script>/)[1]);console.log('ok')"
```

已完成的交付验证（2.5.0）：
- 66 项单元测试全通过。
- 便携版真实窗口：新建任务、提醒时间保存与回填、ICS 按钮、无运行时异常。
- 安装版：静默安装到临时目录 → 启动（版本 2.5.0、数据目录在安装目录、3 列看板、提醒字段与 ICS 按钮存在、无异常）→ 静默卸载（目录与快捷方式无残留）。

## 7. 决策与边界

- 导出优先级：JSON（完整备份）> Markdown（阅读归档）> ICS（日历互通）> CSV（暂缓）。
- 多端同步暂缓；若做，优先「同步文件夹 + 冲突另存」，不做账号体系。
- 不做应用内系统通知；`remindTime` 只用于 ICS 提醒。
- 安装版按用户安装、可改目录；卸载会删除安装目录内的 `WorkbenchData`，指南已注明需先导出。

已知限制：无云同步、无手机版、无代码签名（Windows 会提示 SmartScreen）、无自动更新。

## 8. 工作日志

1. v4 数据模型重构 + 看板/四象限/时间线/月日历（2.3.0）。
2. 47 项初始单元测试与测试报告。
3. 产品定位与边界文档（明确不做清单）。
4. 重复任务：每天 / 每周 / 每月 / 每 N 天、锚点防漂移、漏做补录、撤销联动（2.4.0，59 项测试）。
5. ICS 导出：`remindTime` 字段、全天/定时事件、VALARM、RRULE、转义折行、设置页按钮、主进程三格式保存（2.5.0，66 项测试）。
6. 分发方式由便携版改为 NSIS 安装包，并完成安装/启动/卸载验证；旧包与构建中间产物已清理。

## 9. 修改须知

- 升版本要同步三处：`package.json` 的 `version`、`package-lock.json` 根 `version` 与 `packages[""].version`。
- 新增前端函数若需测试，必须加入 `test/helper.js` 的 `FRONTEND_FUNCTIONS` 白名单，否则提取会失败。
- `test/helper.js` 的函数提取基于大括号配对，支持 `async function`，避免同名函数重复定义。
- 渲染层脚本包在 `(function(){ 'use strict'; ... })()` 内，CDP 无法直接调用内部函数，端到端验证要用真实 DOM 点击/输入。
- 测试与验证只使用临时目录，禁止读写 `dist/WorkbenchData`。
- 代码注释与界面文案使用简体中文。
