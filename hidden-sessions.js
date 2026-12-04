function hiddenKey(row) {
  return 'hiddenSession/' + row.agent + '/' + (row.managedId || row.id);
}

async function revealActiveSessions(rows, state) {
  for (const row of rows) {
    if (!['Running', 'Starting'].includes(row.state)) continue;
    const key = hiddenKey(row);
    if (state.get(key, false)) await state.update(key, undefined);
  }
}

module.exports = { hiddenKey, revealActiveSessions };
