'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFrontendContext } = require('./helper');

const NOW = '2026-11-22T04:00:00.000Z';
const STAMP = '2026-11-22T04:05:06.000Z';
function task(id, overrides = {}) {
  return {
    id, title: id, note: '', status: 'todo', scheduledDate: '2026-11-22',
    startDate: null, dueDate: null, completedAt: null, important: false, urgent: false,
    estimate: null, remindTime: null, progress: 0, subtasks: [], projectId: null,
    repeat: null, createdAt: NOW, updatedAt: NOW, deletedAt: null, ...overrides
  };
}
function eventBlock(ics, id) {
  const blocks = ics.split('BEGIN:VEVENT\r\n').slice(1);
  const block = blocks.find(value => value.includes('UID:' + id + '@workbench.local'));
  assert.ok(block, '缺少事件 ' + id);
  return block.split('END:VEVENT')[0];
}
function unfold(ics) {
  return ics.replace(/\r\n /g, '');
}

test('提醒时间仅接受合法的 HH:MM，其他值归一化为 null', () => {
  const c = createFrontendContext();
  assert.equal(c.normalizeTask(task('valid', { remindTime: '09:05' }), 0).remindTime, '09:05');
  assert.equal(c.normalizeTask(task('midnight', { remindTime: '00:00' }), 0).remindTime, '00:00');
  for (const value of ['24:00', '9:05', '12:60', 'abc', '', null]) {
    assert.equal(c.normalizeTask(task('invalid', { remindTime: value }), 0).remindTime, null);
  }
});

test('全天事件使用日期值，截止日转换为排他的结束日', () => {
  const c = createFrontendContext();
  const single = c.buildICS([task('single')], STAMP);
  assert.match(single, /^BEGIN:VCALENDAR\r\n/);
  assert.match(single, /VERSION:2\.0\r\n/);
  assert.match(single, /DTSTAMP:20261122T040506Z\r\n/);
  assert.match(single, /DTSTART;VALUE=DATE:20261122\r\nDTEND;VALUE=DATE:20261123\r\n/);
  assert.equal(single.endsWith('END:VCALENDAR\r\n'), true);
  assert.equal(single.replace(/\r\n/g, '').includes('\n'), false);

  const spanning = c.buildICS([task('span', { dueDate: '2026-11-25' })], STAMP);
  assert.match(spanning, /DTSTART;VALUE=DATE:20261122\r\nDTEND;VALUE=DATE:20261126\r\n/);
});

test('定时事件按耗时计算结束时间并包含开始时的 VALARM', () => {
  const c = createFrontendContext();
  const ics = c.buildICS([
    task('timed', { title: '专注', remindTime: '23:30', estimate: 90 }),
    task('default', { remindTime: '09:15' })
  ], STAMP);
  const timed = eventBlock(ics, 'timed');
  assert.match(timed, /DTSTART:20261122T233000\r\nDTEND:20261123T010000\r\n/);
  assert.match(timed, /BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER;RELATED=START:PT0M\r\nDESCRIPTION:专注\r\nEND:VALARM\r\n/);
  assert.doesNotMatch(timed, /VALUE=DATE/);

  const fallback = eventBlock(ics, 'default');
  assert.match(fallback, /DTSTART:20261122T091500\r\nDTEND:20261122T094500\r\n/);
});

test('四种重复规则映射为标准 RRULE', () => {
  const c = createFrontendContext();
  const ics = c.buildICS([
    task('daily', { repeat: { freq: 'daily', days: 1, anchorDay: 22 } }),
    task('weekly', { repeat: { freq: 'weekly', days: 1, anchorDay: 22 } }),
    task('monthly', { repeat: { freq: 'monthly', days: 1, anchorDay: 31 } }),
    task('days', { repeat: { freq: 'days', days: 3, anchorDay: 22 } })
  ], STAMP);
  assert.match(eventBlock(ics, 'daily'), /RRULE:FREQ=DAILY\r\n/);
  assert.match(eventBlock(ics, 'weekly'), /RRULE:FREQ=WEEKLY\r\n/);
  assert.match(eventBlock(ics, 'monthly'), /RRULE:FREQ=MONTHLY;BYMONTHDAY=31\r\n/);
  assert.match(eventBlock(ics, 'days'), /RRULE:FREQ=DAILY;INTERVAL=3\r\n/);
});

test('ICS 文本转义备注、子任务和项目，长行可无损展开', () => {
  const c = createFrontendContext({ projects: [{ id: 'p1', name: '项目,A;B' }] });
  const title = '标题\\路径,甲;乙' + '长'.repeat(90);
  const ics = c.buildICS([task('escape', {
    title,
    note: '第一行\n第二行,含;符号\\尾',
    subtasks: [{ title: '子任务,一', done: true }],
    projectId: 'p1'
  })], STAMP);
  const plain = unfold(ics);
  assert.match(plain, new RegExp('SUMMARY:' + c.icsEscape(title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\r\n'));
  assert.match(plain, /DESCRIPTION:第一行\\n第二行\\,含\\;符号\\\\尾\\n\[x\] 子任务\\,一\r\n/);
  assert.match(plain, /CATEGORIES:项目\\,A\\;B\r\n/);
  assert.match(ics, /\r\n /);
  assert.equal(plain.includes(title), false, '转义后的标题不应等于原始标题');
  assert.ok(ics.split('\r\n').every(line => line.length <= 74));
});

test('已完成和日期非法任务不进入 ICS', () => {
  const c = createFrontendContext();
  const ics = c.buildICS([
    task('valid'),
    task('done', { status: 'done', completedAt: NOW }),
    task('bad-date', { scheduledDate: '2026-02-30' })
  ], STAMP);
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.match(ics, /UID:valid@workbench\.local/);
  assert.doesNotMatch(ics, /UID:done@/);
  assert.doesNotMatch(ics, /UID:bad-date@/);
});

test('导出 ICS 使用 activeTasks 并传递 ics 文件格式', async () => {
  const c = createFrontendContext({
    tasks: [
      task('open', { remindTime: '08:30' }),
      task('deleted', { deletedAt: NOW }),
      task('done', { status: 'done', completedAt: NOW })
    ]
  });
  await c.exportBackup('ics');
  assert.equal(c.calls.exported.format, 'ics');
  assert.match(c.calls.exported.content, /^BEGIN:VCALENDAR\r\n/);
  assert.match(c.calls.exported.content, /UID:open@workbench\.local/);
  assert.doesNotMatch(c.calls.exported.content, /UID:deleted@/);
  assert.doesNotMatch(c.calls.exported.content, /UID:done@/);
  assert.equal(c.calls.toasts[0].message, '已导出到 test.md');
});
