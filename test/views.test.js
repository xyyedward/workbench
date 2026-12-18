'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFrontendContext } = require('./helper');

const NOW = '2026-11-22T04:00:00.000Z';
function task(id, overrides = {}) {
  return {
    id, title: id, note: '', status: 'todo', scheduledDate: '2026-11-22',
    startDate: null, dueDate: null, completedAt: null, important: false, urgent: false,
    estimate: null, progress: 0, subtasks: [], projectId: null,
    createdAt: NOW, updatedAt: NOW, deletedAt: null, ...overrides
  };
}
function count(html, pattern) {
  return (html.match(pattern) || []).length;
}

test('看板渲染三列、空态和添加任务入口', () => {
  const c = createFrontendContext();
  c.renderBoard();
  const html = c.elements.board.innerHTML;
  assert.equal(count(html, /<section class="column"/g), 3);
  assert.equal(count(html, /data-empty="/g), 3);
  assert.match(html, /data-status="todo"/);
  assert.match(html, /data-status="doing"/);
  assert.match(html, /data-status="done"/);
  assert.equal(count(html, /data-add="/g), 6);
});

test('看板显示当天完成、习惯与延续事项，并转义 HTML', () => {
  const c = createFrontendContext({
    tasks: [
      task('unsafe', { title: '<脚本>&"', note: '<b>备注</b>' }),
      task('carry', { scheduledDate: '2026-11-21', status: 'doing' }),
      task('done', { status: 'done', completedAt: NOW }),
      task('old-done', { scheduledDate: '2026-11-21', status: 'done', completedAt: '2026-11-21T04:00:00.000Z' })
    ],
    habits: [{ id: 'h1', title: '阅读', note: '', every: 1, startDate: '2026-11-22', estimate: 20, history: {} }]
  });
  c.renderBoard();
  const html = c.elements.board.innerHTML;
  assert.match(html, /&lt;脚本&gt;&amp;&quot;/);
  assert.match(html, /&lt;b&gt;备注&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<脚本>/);
  assert.match(html, /延续 · 11\/21/);
  assert.match(html, /data-kind="habit"/);
  assert.match(html, /data-act="habit"/);
  assert.match(html, /data-id="done"/);
  assert.doesNotMatch(html, /data-id="old-done"/);
});

test('四象限按重要紧急分格并默认隐藏已完成', () => {
  const c = createFrontendContext({
    tasks: [
      task('iu', { important: true, urgent: true }),
      task('i', { important: true }),
      task('u', { urgent: true }),
      task('none'),
      task('done', { important: true, urgent: true, status: 'done', completedAt: NOW })
    ]
  });
  c.renderQuadrant();
  const html = c.elements.board.innerHTML;
  assert.equal(count(html, /<section class="quadrant-cell"/g), 4);
  const both = html.match(/<section class="quadrant-cell" data-important="true" data-urgent="true">[\s\S]*?<\/section>/)[0];
  assert.match(both, /data-id="iu"/);
  assert.doesNotMatch(both, /data-id="i"/);
  assert.doesNotMatch(html, /data-id="done"/);
  assert.match(html, /data-q-done aria-pressed="false"/);
  assert.match(html, /data-important="true" data-urgent="false"/);
  assert.match(html, /data-important="false" data-urgent="true"/);
});

test('四象限可切换显示已完成任务', () => {
  const c = createFrontendContext({
    tasks: [task('done', { status: 'done', completedAt: NOW })],
    quadrantShowDone: true
  });
  c.renderQuadrant();
  assert.match(c.elements.board.innerHTML, /data-id="done"/);
  assert.match(c.elements.board.innerHTML, /data-q-done aria-pressed="true"/);
  assert.match(c.elements.board.innerHTML, /隐藏已完成/);
});

test('14 天时间线保留跨天起止和左右手柄', () => {
  const c = createFrontendContext({
    tasks: [task('span', { startDate: '2026-11-18', dueDate: '2026-11-24' })],
    timelineDays: 14
  });
  const win = c.timelineWindow();
  assert.equal(win.start, '2026-11-16');
  assert.equal(win.end, '2026-11-29');
  c.renderTimeline();
  const html = c.elements.board.innerHTML;
  assert.equal(count(html, /class="tl-day(?:\s|")/g), 14);
  assert.match(html, /data-tl-id="span" data-start="2026-11-18" data-end="2026-11-24"/);
  const position = html.match(/data-tl-id="span"[\s\S]*?style="left:([\d.]+)%;width:([\d.]+)%"/);
  assert.ok(Math.abs(Number(position[1]) - 200 / 14) < 1e-10);
  assert.equal(Number(position[2]), 50);
  assert.equal(count(html, /data-tl-handle="/g), 2);
  assert.match(html, /data-tl-days="14" aria-pressed="true"/);
  assert.match(html, /data-tl-days="30" aria-pressed="false"/);
});

test('时间线裁切窗口外跨度并保留原始日期', () => {
  const c = createFrontendContext({
    tasks: [task('clipped', { startDate: '2026-11-01', dueDate: '2026-12-10' })],
    timelineDays: 14
  });
  c.renderTimeline();
  const html = c.elements.board.innerHTML;
  assert.match(html, /data-start="2026-11-01" data-end="2026-12-10"/);
  assert.match(html, /style="left:0%;width:100%"/);
  assert.match(html, /<span class="tl-clip">‹<\/span>/);
  assert.match(html, /<span class="tl-clip">›<\/span>/);
});

test('30 天时间线跨月且单日任务使用紧凑条', () => {
  const c = createFrontendContext({
    tasks: [
      task('single', { scheduledDate: '2026-11-20' }),
      task('outside', { scheduledDate: '2026-12-20' })
    ],
    timelineDays: 30
  });
  const win = c.timelineWindow();
  assert.equal(win.start, '2026-11-08');
  assert.equal(win.end, '2026-12-07');
  c.renderTimeline();
  const html = c.elements.board.innerHTML;
  assert.equal(count(html, /class="tl-day(?:\s|")/g), 30);
  assert.match(html, /11\/8 – 12\/7/);
  assert.match(html, /class="tl-bar[^"]*is-compact[^"]*" data-tl-id="single"/);
  assert.doesNotMatch(html, /data-tl-id="outside"/);
  assert.match(html, /title="single · 2026-11-20 至 2026-11-20"/);
});

test('时间线空窗口显示明确空态', () => {
  const c = createFrontendContext();
  c.renderTimeline();
  assert.match(c.elements.board.innerHTML, /这个时间窗口内没有跨天或已计划任务/);
});

test('月日历按周一开头生成 11 月网格', () => {
  const c = createFrontendContext({ mainCalMonth: '2026-11-01' });
  c.renderTaskCalendar();
  const html = c.elements.board.innerHTML;
  assert.equal(count(html, /class="month-blank"/g), 6);
  assert.equal(count(html, /class="month-day/g), 30);
  assert.match(html, /2026 年 11 月/);
  assert.equal(count(html, /class="cal-dow"/g), 7);
  assert.match(html, /class="month-day is-today" data-date="2026-11-22"/);
});

test('月日历仅在计划日显示跨天任务并限制每天三项', () => {
  const tasks = ['a', 'b', 'c', 'd'].map(id => task(id));
  tasks.push(task('span', { scheduledDate: '2026-11-23', startDate: '2026-11-20', dueDate: '2026-11-25', important: true, urgent: true }));
  tasks.push(task('deleted', { deletedAt: NOW }));
  const c = createFrontendContext({ tasks });
  c.renderTaskCalendar();
  const html = c.elements.board.innerHTML;
  const day22 = html.match(/<div class="month-day is-today" data-date="2026-11-22"[\s\S]*?<\/div>/)[0];
  assert.equal(count(day22, /data-cal-task="/g), 3);
  assert.match(day22, /aria-label="今天，4 项任务"/);
  assert.match(day22, /另有 1 项/);
  assert.equal(count(html, /data-cal-task="span"/g), 1);
  assert.match(html, /class="month-task is-important is-urgent" data-cal-task="span"/);
  assert.doesNotMatch(html, /data-cal-task="deleted"/);
});

test('月日历范围外日期禁用且上个月按钮到边界后禁用', () => {
  const c = createFrontendContext({ mainCalMonth: '2025-11-01' });
  c.renderTaskCalendar();
  const html = c.elements.board.innerHTML;
  assert.match(html, /data-month-nav="-1" disabled/);
  assert.doesNotMatch(html, /data-month-nav="1" disabled/);
  assert.match(html, /data-date="2025-11-01" role="button" tabindex="-1"/);
  assert.match(html, /class="month-day is-out" data-date="2025-11-21"/);
  assert.match(html, /class="month-day" data-date="2025-11-22" role="button" tabindex="0"/);
});

test('日历矩阵正确处理闰二月', () => {
  const c = createFrontendContext();
  const leap = c.calendarMatrix('2024-02-01');
  const common = c.calendarMatrix('2023-02-01');
  assert.equal(leap.days, 29);
  assert.equal(leap.offset, 3);
  assert.equal(common.days, 28);
});

test('重复任务卡片显示重复徽标且按规则文案区分', () => {
  const c = createFrontendContext({
    tasks: [
      task('daily', { repeat: { freq: 'daily' } }),
      task('every3', { repeat: { freq: 'days', days: 3 } })
    ]
  });
  c.renderBoard();
  const html = c.elements.board.innerHTML;
  assert.equal(count(html, /badge-repeat/g), 2);
  assert.match(html, /badge-repeat">每天</);
  assert.match(html, /badge-repeat">每 3 天</);
});
