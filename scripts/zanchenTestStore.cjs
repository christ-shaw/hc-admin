// In-memory transaction fixture. Serialize concurrent callbacks and publish only committed state.
function memory() {
  let rows = new Map();
  let tail = Promise.resolve();
  const transact = run => {
    const next = tail.then(async () => {
      const draft = structuredClone(rows);
      const result = await run({
        get: async (id, table = '') => structuredClone(draft.get(table + id)),
        put: async (id, row, table = '') => draft.set(table + id, structuredClone(row)),
      });
      rows = draft;
      return result;
    });
    tail = next.catch(() => {});
    return next;
  };
  transact.scan = async (table, fields, options = {}) => structuredClone([...rows.entries()]
    .filter(([key,row])=>key.startsWith(table) && Object.entries(fields).every(([k,v])=>row[k]===v) &&
      (!options.start || (row.bizDate >= options.start && row.bizDate <= options.end)) &&
      (!options.ids || options.ids.includes(row[options.key])))
    .map(([,row]) => row));
  return { transact, rows: () => Array.from(rows.values()) };
}
module.exports = { memory };
