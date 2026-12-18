'use strict';

process.env.TZ = 'Asia/Shanghai';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const inlineMatch = html.match(/<script>([\s\S]*?)<\/script>/);
if (!inlineMatch) throw new Error('index.html 中未找到内联脚本');
const frontendSource = inlineMatch[1];
const mainSource = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 只提取指定函数，不执行包含 Electron 和 DOM 初始化的完整脚本。
function extractFunction(source, name) {
  const pattern = new RegExp('(?:^|\\n)\\s*(?:async\\s+)?function\\s+' + escapeRegExp(name) + '\\s*\\(', 'g');
  const matches = Array.from(source.matchAll(pattern));
  if (matches.length !== 1) throw new Error(`函数 ${name} 应恰好出现一次，实际为 ${matches.length}`);
  const start = matches[0].index + (source[matches[0].index] === '\n' ? 1 : 0);
  const open = source.indexOf('{', matches[0].index);
  if (open < 0) throw new Error(`函数 ${name} 缺少函数体`);

  let depth = 0;
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  let regex = false;
  let regexClass = false;
  let previous = '';
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (c === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (c === '*' && next === '/') { blockComment = false; i++; }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) quote = '';
      continue;
    }
    if (regex) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '[') regexClass = true;
      else if (c === ']') regexClass = false;
      else if (c === '/' && !regexClass) regex = false;
      continue;
    }
    if (c === '/' && next === '/') { lineComment = true; i++; continue; }
    if (c === '/' && next === '*') { blockComment = true; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '/' && (!previous || '(=:[,!&|?{};>'.includes(previous))) {
      regex = true;
      regexClass = false;
      continue;
    }
    if (c === '{') depth++;
    if (c === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
    if (!/\s/.test(c)) previous = c;
  }
  throw new Error(`函数 ${name} 的函数体未闭合`);
}

function extractConst(source, name) {
  const pattern = new RegExp('(?:^|\\n)\\s*const\\s+' + escapeRegExp(name) + '\\s*=.*;', 'g');
  const matches = Array.from(source.matchAll(pattern));
  if (matches.length !== 1) throw new Error(`常量 ${name} 应恰好出现一次，实际为 ${matches.length}`);
  return matches[0][0].trim();
}

function fixedDate(iso = '2026-11-22T12:00:00+08:00') {
  const NativeDate = Date;
  const now = new NativeDate(iso).getTime();
  return class FixedDate extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
}

function createElement() {
  const element = {
    innerHTML: '',
    textContent: '',
    className: '',
    children: [],
    dataset: {},
    style: {},
    hidden: false,
    disabled: false,
    scrollTop: 0,
    appendChild(child) {
      this.children.push(child);
      this.firstElementChild = this.children[0] || null;
      this.childElementCount = this.children.length;
      return child;
    },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    setAttribute(name, value) { this[name] = String(value); }
  };
  element.childElementCount = 0;
  element.firstElementChild = null;
  element.classList = {
    contains(name) { return element.className.split(/\s+/).includes(name); },
    add(name) { if (!this.contains(name)) element.className = (element.className + ' ' + name).trim(); },
    remove(name) { element.className = element.className.split(/\s+/).filter(x => x && x !== name).join(' '); }
  };
  return element;
}

const FRONTEND_FUNCTIONS = [
  'pad2', 'todayStr', 'toStr', 'isDateStr', 'parseDate', 'validTime',
  'dayOfTimestamp', 'localDayTime', 'addDays', 'dayDiff', 'minDate', 'maxDate',
  'clampDate', 'prettyDate', 'shortDate', 'weekday', 'activeTasks', 'plannedOn',
  'touchTask', 'taskProgress', 'setTaskStatus', 'dueMeta', 'visibleOn', 'habitOn',
  'itemsOn', 'normalizeTask', 'cardHTML', 'renderBoard', 'renderQuadrant',
  'timelineWindow', 'renderTimeline', 'renderTaskCalendar', 'calendarMatrix',
  'paintStats', 'countUp', 'projectName', 'moveTask',
  'normalizeRepeat', 'repeatLabel', 'nextOccurrence', 'shiftOptionalDate',
  'ensureNextOccurrence', 'isPristineOccurrence', 'revertNextOccurrence',
  'icsEscape', 'icsFold', 'icsDay', 'icsDateTime', 'icsAddMinutes', 'icsRRule',
  'buildICS', 'exportBackup'
];
const FRONTEND_CONSTS = ['esc', 'clip', 'deepClone', 'currentItems', 'byStatus', 'REPEAT_FREQS'];
const frontendBundle = FRONTEND_FUNCTIONS.map(name => extractFunction(frontendSource, name)).join('\n')
  + '\n' + FRONTEND_CONSTS.map(name => extractConst(frontendSource, name)).join('\n');

function createFrontendContext(options = {}) {
  const elements = {};
  const elementNames = [
    'board', 'segbar', 'pct', 'mTodo', 'mDoing', 'mDone', 'mHabit',
    'heroCaption', 'heroTotal', 'heroSub', 'live', 'projectCount'
  ];
  elementNames.forEach(id => { elements[id] = createElement(); });
  const document = {
    getElementById(id) { return elements[id] || null; },
    createElement() { return createElement(); },
    querySelectorAll() { return []; }
  };
  const calls = { save: 0, toasts: [], restores: 0, exported: null };
  const context = vm.createContext({
    console,
    Date: fixedDate(options.now),
    crypto: { randomUUID: () => 'test-uuid' },
    document,
    window: {
      electronAPI: {
        exportData(content, format) {
          calls.exported = { content, format };
          return Promise.resolve({ ok: true, file: 'test.md' });
        }
      }
    },
    hasElectron: true,
    STATUSES: ['todo', 'doing', 'done'],
    LABEL: { todo: '待开始', doing: '进行中', done: '已完成' },
    EN: { todo: 'TO DO', doing: 'IN PROGRESS', done: 'DONE' },
    EMPTY: {
      todo: { t: '暂无待办', s: '添加第一项任务' },
      doing: { t: '暂无进行中', s: '拖到这里开始' },
      done: { t: '暂无完成', s: '完成的任务会在这里' }
    },
    VIEWS: ['board', 'quadrant', 'timeline', 'calendar'],
    RANGE_DAYS: 365,
    SEG_COUNT: 16,
    tasks: options.tasks || [],
    habits: options.habits || [],
    projects: options.projects || [],
    viewDate: options.viewDate || '2026-11-22',
    mainCalMonth: options.mainCalMonth || '2026-11-01',
    activeView: options.activeView || 'board',
    quadrantShowDone: !!options.quadrantShowDone,
    timelineDays: options.timelineDays || 14,
    board: elements.board,
    segbar: elements.segbar,
    pctEl: elements.pct,
    mTodo: elements.mTodo,
    mDoing: elements.mDoing,
    mDone: elements.mDone,
    mHabit: elements.mHabit,
    heroCaption: elements.heroCaption,
    heroTotal: elements.heroTotal,
    heroSub: elements.heroSub,
    live: elements.live,
    colTabs: null,
    reduceMotion: { matches: true },
    displayedPct: 0,
    pctRAF: 0,
    cancelAnimationFrame() {},
    requestAnimationFrame() { return 0; },
    performance: { now: () => 0 },
    save() { calls.save++; },
    snapState() {
      return JSON.parse(JSON.stringify({ tasks: context.tasks, habits: context.habits, projects: context.projects }));
    },
    restoreState() { calls.restores++; },
    showToast(message, undo) { calls.toasts.push({ message, undo }); },
    calls,
    elements
  });
  vm.runInContext(frontendBundle, context, { filename: 'index.inline.test.js' });
  return context;
}

const MAIN_FUNCTIONS = [
  'normalizeRaw', 'backupDir', 'pad2', 'dayKey', 'dailyBackup',
  'latestBackup', 'preV4Backup', 'writeData'
];
const mainBundle = MAIN_FUNCTIONS.map(name => extractFunction(mainSource, name)).join('\n');

function createMainContext(file) {
  const context = vm.createContext({
    console,
    fs,
    path,
    Date: fixedDate(),
    storePath: () => file
  });
  vm.runInContext(mainBundle, context, { filename: 'main.data.test.js' });
  return context;
}

function createTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

module.exports = {
  ROOT,
  createFrontendContext,
  createMainContext,
  createTempDir,
  extractFunction
};
