'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFrontendContext } = require('./helper');

const NOW = '2026-11-22T04:00:00.000Z';
function task(overrides = {}) {
  return {
    id: 't1', title: '任务', note: '', status: 'todo',
    scheduledDate: '2026-11-22', startDate: null, dueDate: null,
    completedAt: null, important: false, urgent: false, estimate: null,
    progress: 0, subtasks: [], projectId: null,
    createdAt: NOW, updatedAt: NOW, deletedAt: null,
    ...overrides
  };
}
function habit(overrides = {}) {
  return { id: 'h1', title: '阅读', note: '', every: 1, startDate: '2026-11-22', estimate: 20, history: {}, ...overrides };
}

test('v3 urgent 日期和状态迁移为 v4，并补本地完成时间', () => {
  const c = createFrontendContext();
  const result = c.normalizeTask({ id: 'old', title: '旧任务', date: '2026-11-21', status: 'done', priority: 'urgent' }, 0);
  assert.equal(result.scheduledDate, '2026-11-21');
  assert.equal(result.important, false);
  assert.equal(result.urgent, true);
  assert.equal(result.completedAt, '2026-11-21T04:00:00.000Z');
  assert.equal('date' in result, false);
  assert.equal('priority' in result, false);
});

test('important 和 normal 旧优先级映射正确', () => {
  const c = createFrontendContext();
  const important = c.normalizeTask({ title: '重要', priority: 'important' }, 0);
  const normal = c.normalizeTask({ title: '普通', priority: 'normal' }, 1);
  assert.equal(important.important, true);
  assert.equal(important.urgent, false);
  assert.equal(normal.important, false);
  assert.equal(normal.urgent, false);
});

test('新字段优先于旧字段，重要和紧急可同时成立', () => {
  const c = createFrontendContext();
  const result = c.normalizeTask(task({
    date: '2026-01-01', priority: 'normal', important: true, urgent: true,
    scheduledDate: '2026-11-20', startDate: '2026-11-19', dueDate: '2026-11-25'
  }), 0);
  assert.equal(result.scheduledDate, '2026-11-20');
  assert.equal(result.startDate, '2026-11-19');
  assert.equal(result.dueDate, '2026-11-25');
  assert.equal(result.important, true);
  assert.equal(result.urgent, true);
});

test('非法日期、状态和时间戳安全回退', () => {
  const c = createFrontendContext();
  const result = c.normalizeTask({
    title: '非法输入', status: 'unknown', scheduledDate: '2026-02-30', date: '2025-02-29',
    startDate: 'not-a-date', dueDate: '2026-13-01', createdAt: 'bad', updatedAt: 'bad', deletedAt: 'bad'
  }, 0);
  assert.equal(result.status, 'todo');
  assert.equal(result.scheduledDate, '2026-11-22');
  assert.equal(result.startDate, null);
  assert.equal(result.dueDate, null);
  assert.equal(result.createdAt, NOW);
  assert.equal(result.updatedAt, NOW);
  assert.equal(result.deletedAt, null);
  assert.equal(result.completedAt, null);
});

test('子任务被清洗并自动推导进度', () => {
  const c = createFrontendContext();
  const result = c.normalizeTask(task({
    progress: 90,
    subtasks: [
      { id: 'a', title: '一', done: true },
      { title: '二', done: false },
      { title: '三', done: true },
      { done: true },
      null
    ]
  }), 2);
  assert.equal(result.subtasks.length, 3);
  assert.equal(result.progress, 67);
  assert.equal(result.subtasks[1].id.startsWith('st'), true);
  assert.equal(result.subtasks[1].done, false);
});

test('子任务进度始终覆盖手动进度并正确取整', () => {
  const c = createFrontendContext();
  assert.equal(c.taskProgress({ progress: 90, subtasks: [{ done: true }, { done: false }, { done: false }] }), 33);
  assert.equal(c.taskProgress({ progress: 10, subtasks: [] }), 10);
});

test('无子任务时手动进度截断到 0–100', () => {
  const c = createFrontendContext();
  assert.equal(c.taskProgress({ progress: -8 }), 0);
  assert.equal(c.taskProgress({ progress: 120 }), 100);
  assert.equal(c.taskProgress({ progress: '42.6' }), 43);
  assert.equal(c.taskProgress({ progress: 'bad' }), 0);
  assert.equal(c.taskProgress({ progress: Infinity }), 0);
});

test('非法目标状态不会修改任务', () => {
  const c = createFrontendContext();
  const value = task();
  const before = JSON.stringify(value);
  c.setTaskStatus(value, 'blocked');
  assert.equal(JSON.stringify(value), before);
});

test('首次完成写完成时间和更新时间，计划日期不变', () => {
  const c = createFrontendContext();
  const value = task({ updatedAt: '2026-01-01T00:00:00.000Z' });
  c.setTaskStatus(value, 'done', '2026-11-22T02:00:00.000Z');
  assert.equal(value.status, 'done');
  assert.equal(value.completedAt, '2026-11-22T02:00:00.000Z');
  assert.equal(value.updatedAt, NOW);
  assert.equal(value.scheduledDate, '2026-11-22');
});

test('重复完成保留完成时间且不刷新更新时间', () => {
  const c = createFrontendContext();
  const value = task({ status: 'done', completedAt: '2026-11-21T03:00:00.000Z', updatedAt: '2026-11-21T03:00:00.000Z' });
  c.setTaskStatus(value, 'done', '2026-11-22T01:00:00.000Z');
  assert.equal(value.completedAt, '2026-11-21T03:00:00.000Z');
  assert.equal(value.updatedAt, '2026-11-21T03:00:00.000Z');
});

test('未完成状态清除完成时间，已完成但缺失时间则补齐', () => {
  const c = createFrontendContext();
  const reopened = task({ status: 'done', completedAt: NOW, updatedAt: 'old' });
  c.setTaskStatus(reopened, 'doing');
  assert.equal(reopened.completedAt, null);
  assert.equal(reopened.updatedAt, NOW);

  const missing = task({ status: 'done', completedAt: null, updatedAt: 'old' });
  c.setTaskStatus(missing, 'done');
  assert.equal(missing.completedAt, NOW);
  assert.equal(missing.updatedAt, 'old');
});

test('任务按完成日、计划日和延续规则归属', () => {
  const c = createFrontendContext();
  assert.equal(c.visibleOn(task({ deletedAt: NOW }), '2026-11-22'), false);
  assert.equal(c.visibleOn(task({ status: 'done', completedAt: '2026-11-21T02:00:00.000Z' }), '2026-11-21'), true);
  assert.equal(c.visibleOn(task({ status: 'done', completedAt: '2026-11-21T02:00:00.000Z' }), '2026-11-22'), false);
  assert.equal(c.visibleOn(task({ scheduledDate: '2026-11-20' }), '2026-11-22'), true);
  assert.equal(c.visibleOn(task({ scheduledDate: '2026-11-20' }), '2026-11-23'), false);
  assert.equal(c.visibleOn(task({ scheduledDate: '2026-11-23' }), '2026-11-22'), false);
});

test('itemsOn 合并任务和间隔习惯并标记延续', () => {
  const c = createFrontendContext({
    tasks: [task({ scheduledDate: '2026-11-20' })],
    habits: [habit({ every: 2, startDate: '2026-11-20', history: { '2026-11-22': true } })]
  });
  const items = c.itemsOn('2026-11-22');
  assert.equal(items.length, 2);
  assert.equal(items[0]._carried, true);
  assert.equal(items[1]._kind, 'habit');
  assert.equal(items[1].status, 'done');
  assert.equal(items[1].id, 'h:h1:2026-11-22');
  assert.equal(c.itemsOn('2026-11-21').length, 1);
});

test('截止状态覆盖完成、无截止、逾期、今天和普通日期', () => {
  const c = createFrontendContext();
  assert.equal(c.dueMeta(task({ status: 'done' })).cls, 'due-done');
  assert.equal(c.dueMeta(task()), null);
  assert.deepEqual({ ...c.dueMeta(task({ dueDate: '2026-11-19' })) }, { cls: 'due-over', icon: '!', text: '已逾期 3 天' });
  assert.equal(c.dueMeta(task({ dueDate: '2026-11-22' })).cls, 'due-soon');
  assert.equal(c.dueMeta(task({ dueDate: '2026-11-26' })).cls, 'due-later');
});

test('24 小时和 72 小时截止边界正确', () => {
  const at24 = createFrontendContext({ now: '2026-11-22T23:59:59.999+08:00' });
  assert.equal(at24.dueMeta(task({ dueDate: '2026-11-23' })).cls, 'due-soon');
  const c = createFrontendContext();
  assert.equal(c.dueMeta(task({ dueDate: '2026-11-24' })).cls, 'due-near');
  assert.equal(c.dueMeta(task({ dueDate: '2026-11-25' })).cls, 'due-later');
});

test('moveTask 跨列完成并保存，计划日期不变', () => {
  const value = task();
  const c = createFrontendContext({ tasks: [value, task({ id: 't2' })] });
  c.moveTask('t1', 'done', 0);
  assert.equal(value.status, 'done');
  assert.equal(value.completedAt, NOW);
  assert.equal(value.scheduledDate, '2026-11-22');
  assert.equal(c.calls.save, 1);
  assert.equal(c.calls.toasts.length, 1);
  assert.equal(typeof c.calls.toasts[0].undo, 'function');
});

test('moveTask 同位置不重复保存', () => {
  const c = createFrontendContext({ tasks: [task(), task({ id: 't2' })] });
  c.moveTask('t1', 'todo', 0);
  assert.equal(c.calls.save, 0);
  assert.equal(c.calls.toasts.length, 0);
});

test('moveTask 同列重排到锚点之前', () => {
  const c = createFrontendContext({ tasks: [task(), task({ id: 't2' }), task({ id: 't3' })] });
  c.moveTask('t3', 'todo', 0);
  assert.deepEqual(Array.from(c.tasks, t => t.id), ['t3', 't1', 't2']);
  assert.equal(c.calls.save, 1);
  assert.equal(c.calls.toasts.length, 0);
});

test('未来日期不能直接标记完成', () => {
  const value = task({ scheduledDate: '2026-11-23' });
  const c = createFrontendContext({ tasks: [value], viewDate: '2026-11-23' });
  c.moveTask('t1', 'done', 0);
  assert.equal(value.status, 'todo');
  assert.equal(value.completedAt, null);
  assert.equal(c.calls.save, 0);
  assert.equal(c.calls.toasts[0].message, '未来日期还不能标记完成');
});

test('空计划完成率为零，延续事项单独显示', () => {
  const c = createFrontendContext({ tasks: [task({ scheduledDate: '2026-11-21' })] });
  c.paintStats();
  assert.equal(c.elements.pct.textContent, 0);
  assert.equal(c.elements.heroCaption.innerHTML, '当天暂无计划');
  assert.equal(c.elements.heroTotal.textContent, '另有 1 项延续');
  assert.equal(c.elements.live.textContent, '当天计划已完成 0 / 0 项，完成率 0%，另有 1 项延续');
  assert.equal(c.elements.segbar.children.length, 16);
});

test('计划完成率只统计当天任务和习惯，排除延续与软删除', () => {
  const c = createFrontendContext({
    tasks: [
      task({ id: 'done', status: 'done', completedAt: NOW }),
      task({ id: 'doing', status: 'doing' }),
      task({ id: 'carried', scheduledDate: '2026-11-21' }),
      task({ id: 'deleted', status: 'done', completedAt: NOW, deletedAt: NOW })
    ],
    habits: [habit({ history: { '2026-11-22': true } })]
  });
  c.paintStats();
  assert.equal(c.elements.pct.textContent, 67);
  assert.equal(c.elements.mDone.textContent, 2);
  assert.equal(c.elements.mDoing.textContent, 1);
  assert.equal(c.elements.mTodo.textContent, 0);
  assert.equal(c.elements.mHabit.textContent, 1);
  assert.equal(c.elements.heroTotal.textContent, '共 3 项 · 另有 1 项延续');
  assert.equal(c.elements.live.textContent.includes('2 / 3 项，完成率 67%'), true);
  assert.equal(c.elements.segbar.children[10].firstElementChild.style.transform, 'scaleX(0.720)');
  assert.equal(c.elements.segbar.children[11].firstElementChild.style.transform, 'scaleX(0.000)');
});

/* ---------- 重复任务 ---------- */

test('重复规则只接受四种频率并裁剪间隔与锚点', () => {
  const c = createFrontendContext();
  assert.equal(c.normalizeRepeat(null), null);
  assert.equal(c.normalizeRepeat({ freq: 'yearly' }), null);
  assert.equal(c.normalizeRepeat({ freq: 'daily' }).freq, 'daily');
  assert.equal(c.normalizeRepeat({ freq: 'days', days: 0 }).days, 1);
  assert.equal(c.normalizeRepeat({ freq: 'days', days: 999 }).days, 90);
  assert.equal(c.normalizeRepeat({ freq: 'days', days: 'abc' }).days, 1);
  assert.equal(c.normalizeRepeat({ freq: 'monthly' }, '2026-01-31').anchorDay, 31);
});

test('normalizeTask 保留合法重复规则并清洗非法值', () => {
  const c = createFrontendContext();
  const ok = c.normalizeTask(task({ repeat: { freq: 'days', days: 3 }, repeatOf: 't0' }), 0);
  assert.equal(ok.repeat.freq, 'days');
  assert.equal(ok.repeat.days, 3);
  assert.equal(ok.repeatOf, 't0');
  const bad = c.normalizeTask(task({ repeat: { freq: 'x' }, repeatOf: 9 }), 0);
  assert.equal(bad.repeat, null);
  assert.equal(bad.repeatOf, null);
});

test('四种频率推进到下一次计划日期', () => {
  const c = createFrontendContext();
  assert.equal(c.nextOccurrence(task({ repeat: { freq: 'daily' } })), '2026-11-23');
  assert.equal(c.nextOccurrence(task({ repeat: { freq: 'weekly' } })), '2026-11-29');
  assert.equal(c.nextOccurrence(task({ repeat: { freq: 'days', days: 10 } })), '2026-12-02');
  assert.equal(c.nextOccurrence(task({ repeat: { freq: 'monthly', anchorDay: 22 } })), '2026-12-22');
  assert.equal(c.nextOccurrence(task({ repeat: null })), null);
});

test('每月重复按锚点取日，月末不漂移', () => {
  const c = createFrontendContext();
  const jan = task({ scheduledDate: '2026-01-31', repeat: { freq: 'monthly', anchorDay: 31 } });
  assert.equal(c.nextOccurrence(jan), '2026-02-28');
  const feb = task({ scheduledDate: '2026-02-28', repeat: { freq: 'monthly', anchorDay: 31 } });
  assert.equal(c.nextOccurrence(feb), '2026-03-31');
});

test('闰年 2 月按锚点正确回落到 29 日', () => {
  const c = createFrontendContext();
  const jan = task({ scheduledDate: '2028-01-31', repeat: { freq: 'monthly', anchorDay: 31 } });
  assert.equal(c.nextOccurrence(jan), '2028-02-29');
  const leap = task({ scheduledDate: '2028-02-29', repeat: { freq: 'monthly', anchorDay: 31 } });
  assert.equal(c.nextOccurrence(leap), '2028-03-31');
});

test('完成重复任务生成下一条，保留跨度并重置进度与子任务', () => {
  const source = task({
    status: 'done', completedAt: NOW, progress: 100, estimate: 45,
    startDate: '2026-11-21', dueDate: '2026-11-24',
    repeat: { freq: 'daily' },
    subtasks: [{ id: 'st1', title: '第一步', done: true }]
  });
  const c = createFrontendContext({ tasks: [source] });
  const next = c.ensureNextOccurrence(source);
  assert.ok(next);
  assert.notEqual(next.id, source.id);
  assert.equal(next.status, 'todo');
  assert.equal(next.scheduledDate, '2026-11-23');
  assert.equal(next.startDate, '2026-11-22');
  assert.equal(next.dueDate, '2026-11-25');
  assert.equal(next.completedAt, null);
  assert.equal(next.progress, 0);
  assert.equal(next.subtasks.length, 1);
  assert.equal(next.subtasks[0].done, false);
  assert.equal(next.repeat.freq, 'daily');
  assert.equal(next.repeatOf, 't1');
  assert.equal(next.estimate, 45);
  assert.equal(c.tasks.length, 2);
});

test('同一条重复任务不会重复生成下一次', () => {
  const source = task({ status: 'done', completedAt: NOW, repeat: { freq: 'weekly' } });
  const c = createFrontendContext({ tasks: [source] });
  c.ensureNextOccurrence(source);
  c.ensureNextOccurrence(source);
  assert.equal(c.tasks.length, 2);
});

test('非重复任务完成时不生成下一条', () => {
  const source = task({ status: 'done', completedAt: NOW });
  const c = createFrontendContext({ tasks: [source] });
  assert.equal(c.ensureNextOccurrence(source), null);
  assert.equal(c.tasks.length, 1);
});

test('拖到已完成会生成下一条并提供撤销', () => {
  const source = task({ repeat: { freq: 'weekly' } });
  const c = createFrontendContext({ tasks: [source] });
  c.moveTask('t1', 'done', 0);
  assert.equal(source.status, 'done');
  assert.equal(c.tasks.length, 2);
  assert.equal(c.tasks[1].scheduledDate, '2026-11-29');
  assert.equal(c.tasks[1].repeatOf, 't1');
  assert.equal(typeof c.calls.toasts[0].undo, 'function');
});

test('取消完成只删除未改动的下一条', () => {
  const source = task({ repeat: { freq: 'daily' } });
  const c = createFrontendContext({ tasks: [source] });
  const next = c.ensureNextOccurrence(source);
  next.progress = 40;
  assert.equal(c.revertNextOccurrence(source), false);
  next.progress = 0;
  assert.equal(c.revertNextOccurrence(source), true);
  assert.equal(c.tasks.length, 1);
});

test('Markdown 导出包含重复规则', async () => {
  const c = createFrontendContext({ tasks: [task({ repeat: { freq: 'days', days: 3 } })] });
  await c.exportBackup('md');
  assert.equal(c.calls.exported.format, 'md');
  assert.match(c.calls.exported.content, /重复 每 3 天/);
});
