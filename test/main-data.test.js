'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createMainContext, createTempDir } = require('./helper');

function storeIn(dir) {
  return path.join(dir, 'tasks.json');
}
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

test('normalizeRaw 保留旧数组并标记 legacy', () => {
  const c = createMainContext('unused.json');
  const old = [{ id: 'old', date: '2026-11-22' }];
  const result = c.normalizeRaw(old);
  assert.equal(result.v, 0);
  assert.equal(result.tasks, old);
  assert.equal(result.habits.length, 0);
  assert.equal(result.projects.length, 0);
  assert.equal(result.legacy, true);
});

test('normalizeRaw 对 null 和缺失字段返回安全空数据', () => {
  const c = createMainContext('unused.json');
  const empty = c.normalizeRaw(null);
  assert.equal(empty.v, 0);
  assert.equal(empty.tasks.length, 0);
  assert.equal(empty.habits.length, 0);
  assert.equal(empty.projects.length, 0);
  assert.equal(empty.legacy, true);

  const malformed = c.normalizeRaw({ v: '4', tasks: {}, habits: null, projects: 'bad' });
  assert.equal(malformed.v, 4);
  assert.equal(malformed.tasks.length, 0);
  assert.equal(malformed.habits.length, 0);
  assert.equal(malformed.projects.length, 0);
  assert.equal(malformed.legacy, false);
});

test('normalizeRaw 区分 v3 和 v4 对象并保留版本', () => {
  const c = createMainContext('unused.json');
  const v3 = c.normalizeRaw({ v: 3, tasks: [{ id: 'a' }] });
  assert.equal(v3.v, 3);
  assert.equal(v3.legacy, true);
  assert.equal(v3.tasks.length, 1);

  const v4 = c.normalizeRaw({ v: 4, tasks: [{ id: 'a' }], habits: [{ id: 'h' }], projects: [{ id: 'p' }] });
  assert.equal(v4.v, 4);
  assert.equal(v4.legacy, false);
  assert.equal(v4.habits.length, 1);
  assert.equal(v4.projects.length, 1);
});

test('preV4Backup 在文件缺失时不创建备份', t => {
  const dir = createTempDir(t);
  const file = storeIn(dir);
  const c = createMainContext(file);
  c.preV4Backup(file);
  assert.equal(fs.existsSync(file + '.pre-v4.bak'), false);
});

test('preV4Backup 忽略损坏 JSON 且不修改原文件', t => {
  const dir = createTempDir(t);
  const file = storeIn(dir);
  fs.writeFileSync(file, '{broken');
  const c = createMainContext(file);
  c.preV4Backup(file);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
  assert.equal(fs.existsSync(file + '.pre-v4.bak'), false);
});

test('preV4Backup 为 v3 和旧数组保留字节级原件', t => {
  const dir = createTempDir(t);
  const c = createMainContext(storeIn(dir));
  for (const [name, raw] of [
    ['v3', JSON.stringify({ v: 3, tasks: [{ id: 'old' }] }, null, 2)],
    ['array', JSON.stringify([{ id: 'older', date: '2026-11-22' }], null, 2)]
  ]) {
    const file = path.join(dir, name + '.json');
    fs.writeFileSync(file, raw);
    c.preV4Backup(file);
    assert.equal(fs.readFileSync(file + '.pre-v4.bak', 'utf8'), raw);
  }
});

test('preV4Backup 不为 v4 创建多余备份', t => {
  const dir = createTempDir(t);
  const file = storeIn(dir);
  fs.writeFileSync(file, JSON.stringify({ v: 4, tasks: [], habits: [], projects: [] }));
  const c = createMainContext(file);
  c.preV4Backup(file);
  assert.equal(fs.existsSync(file + '.pre-v4.bak'), false);
});

test('preV4Backup 已有备份时绝不覆盖', t => {
  const dir = createTempDir(t);
  const file = storeIn(dir);
  fs.writeFileSync(file, JSON.stringify({ v: 3, tasks: [{ id: 'new' }] }));
  fs.writeFileSync(file + '.pre-v4.bak', 'original-backup');
  const c = createMainContext(file);
  c.preV4Backup(file);
  assert.equal(fs.readFileSync(file + '.pre-v4.bak', 'utf8'), 'original-backup');
});

test('writeData 首次写入 v4 且不留原子写临时文件', t => {
  const dir = createTempDir(t);
  const file = storeIn(dir);
  const c = createMainContext(file);
  const deleted = { id: 'deleted', deletedAt: '2026-11-22T04:00:00.000Z' };
  assert.equal(c.writeData({ tasks: [deleted], habits: [{ id: 'h' }], projects: [{ id: 'p' }] }), true);
  const disk = readJson(file);
  assert.equal(disk.v, 4);
  assert.equal(disk.tasks[0].deletedAt, deleted.deletedAt);
  assert.equal(disk.habits.length, 1);
  assert.equal(disk.projects.length, 1);
  assert.equal(fs.existsSync(file + '.tmp'), false);
  assert.equal(fs.existsSync(file + '.pre-v4.bak'), false);
});

test('writeData 对空输入写入完整 v4 空结构', t => {
  const dir = createTempDir(t);
  const file = storeIn(dir);
  const c = createMainContext(file);
  c.writeData(null);
  assert.deepEqual(readJson(file), { v: 4, tasks: [], habits: [], projects: [] });
});

test('writeData 升级前备份和每日快照均保留旧版原件', t => {
  const dir = createTempDir(t);
  const file = storeIn(dir);
  const original = JSON.stringify({ v: 3, tasks: [{ id: 'old' }], habits: [], projects: [] }, null, 2);
  fs.writeFileSync(file, original);
  const c = createMainContext(file);
  c.writeData({ tasks: [{ id: 'new' }], habits: [], projects: [] });
  assert.equal(fs.readFileSync(file + '.pre-v4.bak', 'utf8'), original);
  const daily = path.join(dir, 'backups', 'tasks-2026-11-22.json');
  assert.equal(fs.readFileSync(daily, 'utf8'), original);
  assert.equal(readJson(file).v, 4);
  assert.equal(readJson(file).tasks[0].id, 'new');
});

test('重复保存不会覆盖升级备份和当天首份快照', t => {
  const dir = createTempDir(t);
  const file = storeIn(dir);
  const original = JSON.stringify({ v: 3, tasks: [{ id: 'old' }], habits: [], projects: [] });
  fs.writeFileSync(file, original);
  const c = createMainContext(file);
  c.writeData({ tasks: [{ id: 'first' }] });
  c.writeData({ tasks: [{ id: 'second' }] });
  assert.equal(fs.readFileSync(file + '.pre-v4.bak', 'utf8'), original);
  assert.equal(fs.readFileSync(path.join(dir, 'backups', 'tasks-2026-11-22.json'), 'utf8'), original);
  assert.equal(readJson(file).tasks[0].id, 'second');
  assert.equal(fs.existsSync(file + '.tmp'), false);
});

test('dailyBackup 最多保留最近七份日期快照', t => {
  const dir = createTempDir(t);
  const file = storeIn(dir);
  const backup = path.join(dir, 'backups');
  fs.mkdirSync(backup, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ v: 4, tasks: [], habits: [], projects: [] }));
  for (let day = 1; day <= 8; day++) {
    fs.writeFileSync(path.join(backup, `tasks-2026-11-${String(day).padStart(2, '0')}.json`), String(day));
  }
  const c = createMainContext(file);
  c.dailyBackup(file);
  const names = fs.readdirSync(backup).sort();
  assert.equal(names.length, 7);
  assert.equal(names.includes('tasks-2026-11-01.json'), false);
  assert.equal(names.includes('tasks-2026-11-02.json'), false);
  assert.equal(names.includes('tasks-2026-11-03.json'), true);
  assert.equal(names.includes('tasks-2026-11-22.json'), true);
});

test('latestBackup 选择最新日期快照，缺失时返回 null', t => {
  const dir = createTempDir(t);
  const file = storeIn(dir);
  const c = createMainContext(file);
  assert.equal(c.latestBackup(dir), null);
  const backup = path.join(dir, 'backups');
  fs.mkdirSync(backup, { recursive: true });
  fs.writeFileSync(path.join(backup, 'tasks-2026-11-01.json'), '1');
  fs.writeFileSync(path.join(backup, 'tasks-2026-11-20.json'), '20');
  fs.writeFileSync(path.join(backup, 'other.json'), 'ignored');
  assert.equal(c.latestBackup(dir), path.join(backup, 'tasks-2026-11-20.json'));
});
