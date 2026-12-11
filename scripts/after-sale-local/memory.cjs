const clone = value => value === undefined ? undefined : structuredClone(value);
function memory(initial = {}) {
  let tables = clone(initial), versions = {}, serial = 0;
  const command = { gt: value => ({ op: 'gt', value }), exists: value => ({ op: 'exists', value }), nin: value => ({ op: 'nin', value }), and: args => ({ op: 'and', args }), or: args => ({ op: 'or', args }), neq: value => ({ op: 'neq', value }), in: value => ({ op: 'in', value }) };
  const matches = (row, condition) => {
    if (condition.op === 'and') return condition.args.every(c => matches(row, c));
    if (condition.op === 'or') return condition.args.some(c => matches(row, c));
    return Object.entries(condition).every(([k, v]) => {
      const values = k.split('.').reduce((items, key) => items.flatMap(item => {
        const value = item?.[key];
        return Array.isArray(value) ? value : [value];
      }), [row]);
      if (v?.op === 'gt') return values.some(value => value > v.value);
      if (v?.op === 'exists') return values.some(value => value !== undefined) === v.value;
      if (v?.op === 'regex') return values.some(value => new RegExp(v.regexp, v.options).test(String(value || '')));
      if (v?.op === 'neq') return !values.includes(v.value);
      if (v?.op === 'nin') return !values.some(value => v.value.includes(value));
      if (v?.op === 'in') return values.some(value => v.value.includes(value));
      return values.includes(v);
    });
  };
  function store(pending, reads) {
    const key = (name, id) => name + ':' + id;
    const read = (name, id) => {
      const k = key(name, id);
      if (reads && !reads.has(k)) reads.set(k, versions[k] || 0);
      return clone(pending && pending.has(k) ? pending.get(k).value : tables[name]?.[id]);
    };
    const write = (name, id, value) => {
      const k = key(name, id);
      if (pending) pending.set(k, { name, id, value: clone(value) });
      else { tables[name] ||= {}; if (value === null) delete tables[name][id]; else tables[name][id] = clone(value); versions[k] = (versions[k] || 0) + 1; }
    };
    return { collection(name) {
      const doc = id => ({
        async get() { return { data: read(name, id) || null }; },
        async update({ data }) { const old = read(name, id); if (!old) throw new Error('document not exist'); write(name, id, { ...old, ...data }); return { stats: { updated: 1 } }; },
        async set({ data }) { read(name, id); write(name, id, { ...data, _id: id }); },
        async remove() { read(name, id); write(name, id, null); return { stats: { removed: 1 } }; },
      });
      const query = condition => {
        let offset = 0, limit = 100, sort = null, fields = null;
        return {
          skip(n) { offset = n; return this; }, limit(n) { limit = n; return this; }, orderBy(field, direction) { sort = [field, direction]; return this; },
          field(projection) { fields = Object.keys(projection).filter(key => projection[key]); return this; },
          async count() { return { total: Object.values(tables[name] || {}).filter(row => matches(row, condition)).length }; },
          async get() {
            let data = Object.values(tables[name] || {}).filter(row => matches(row, condition));
            if (sort) data.sort((a,b) => String(a[sort[0]]).localeCompare(String(b[sort[0]])) * (sort[1] === 'desc' ? -1 : 1));
            data = data.slice(offset, offset + limit);
            if (fields) data = data.map(row => Object.fromEntries(fields.filter(key => key in row).map(key => [key, row[key]])));
            return { data: clone(data) };
          },
        };
      };
      return { doc, where: query, ...query({}), async add({ data }) { const id = data._id || `generated_${++serial}`; if (read(name, id)) throw new Error('duplicate document'); write(name, id, { ...data, _id: id }); return { _id: id }; } };
    } };
  }
  const db = { ...store(), command, RegExp: ({ regexp, options }) => ({ op: 'regex', regexp, options }), serverDate: () => '2026-11-09T01:00:00.000Z', async startTransaction() {
    const pending = new Map(), reads = new Map();
    return { ...store(pending, reads), async commit() {
      for (const [k,v] of reads) if ((versions[k] || 0) !== v) throw new Error('transaction conflict');
      for (const [k, { name, id, value }] of pending) { tables[name] ||= {}; if (value === null) delete tables[name][id]; else tables[name][id] = clone(value); versions[k] = (versions[k] || 0) + 1; }
    }, async rollback() {} };
  } };
  return { db, get tables() { return tables; } };
}
module.exports = { memory };
