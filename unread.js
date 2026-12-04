const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

function sessionKey(row) {
  return row.agent + '/' + row.id;
}

function attentionToken(row) {
  if (row.requestId) return 'request/' + row.requestId;
  if (row.state === 'Draft ready') return 'draft/' + (row.managedId || row.id);
  if (row.state === 'Launch failed') return 'failure/' + (row.completion || row.updatedAt || row.id);
  return '';
}

function displaySession(row, marks) {
  const key = sessionKey(row);
  if (!Object.hasOwn(marks, key)) marks[key] = row.completion || '';
  const token = attentionToken(row);
  const acknowledged = Boolean(token && marks[key + '/attention'] === token);
  const unread = row.state === 'Idle' && row.completion && marks[key] !== row.completion;
  return { ...row, state: unread ? 'Unread result' : row.state, acknowledged };
}

function sessionColor(row) {
  if (row.acknowledged) return 'idle';
  return {
    'Waiting for approval': 'review', 'Waiting for input': 'review', 'Unread result': 'review',
    'Launch failed': 'review', 'Draft ready': 'review', Running: 'running', Starting: 'running'
  }[row.state] || 'idle';
}

function attentionBadge(rows) {
  const count = rows.filter(row => !row.hidden && sessionColor(row) === 'review').length;
  return count ? { value: count, tooltip: count === 1 ? '1 session needs attention' : count + ' sessions need attention' } : undefined;
}

function markRead(row, marks) {
  const key = sessionKey(row);
  marks[key] = row.completion || '';
  marks[key + '/attention'] = attentionToken(row);
}

function markFile(directory, row) {
  return path.join(directory, createHash('sha256').update(sessionKey(row)).digest('hex') + '.json');
}

async function restoreMarks(directory, rows, marks, legacy = {}) {
  await fs.mkdir(directory, { recursive: true });
  await Promise.all(rows.map(async row => {
    const key = sessionKey(row);
    const file = markFile(directory, row);
    let value;
    try { value = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      let completion = legacy[key] ?? row.completion ?? '';
      // Earlier releases used the Claude process's idle timestamp as the read marker.
      if (row.agent === 'Claude' && /^\d+$/.test(completion) && Number(completion) >= Date.parse(row.completion)) completion = row.completion;
      value = { completion, attention: legacy[key + '/attention'] || '', readAt: 0 };
      try { await fs.writeFile(file, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); }
      catch (writeError) {
        if (writeError.code !== 'EEXIST') throw writeError;
        value = JSON.parse(await fs.readFile(file, 'utf8'));
      }
    }
    if ((value.readAt || 0) >= (marks[key + '/readAt'] || 0)) {
      marks[key] = value.completion || '';
      marks[key + '/attention'] = value.attention || '';
      marks[key + '/readAt'] = value.readAt || 0;
    }
  }));
}

async function saveRead(directory, row, marks) {
  await fs.mkdir(directory, { recursive: true });
  const value = { completion: row.completion || '', attention: attentionToken(row), readAt: Date.now() };
  const file = markFile(directory, row);
  const temporary = file + '.' + randomUUID() + '.tmp';
  await fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(temporary, file);
  markRead(row, marks);
  marks[sessionKey(row) + '/readAt'] = value.readAt;
}

module.exports = { displaySession, markRead, restoreMarks, saveRead, sessionColor, attentionBadge };
