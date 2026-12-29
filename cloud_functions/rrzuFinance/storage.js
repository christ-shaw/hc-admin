'use strict';
const { tables: T } = require('./contract');
function adapter(db) {
  function access(client) {
    return {
      async get(name, id) {
        let result;
        try {
          result = await client.collection(name).doc(id).get();
        } catch (e) {
          if (e.code === 'DATABASE_DOCUMENT_NOT_EXIST' || /document.*(not exist|not found)/i.test(e.message))
            return null;
          throw e;
        }
        if (result.code || !Object.hasOwn(result, 'data')) throw Error('read');
        const row = Array.isArray(result.data) ? result.data[0] : result.data;
        if (!row) return null;
        const { _id, ...data } = row;
        return data;
      },
      async put(name, id, data) {
        if (![T.days, T.ids, T.details, T.inbox, T.versions].includes(name)) throw Error('readonly');
        if ((await client.collection(name).doc(id).set(data)).code) throw Error('write');
      },
    };
  }
  const _ = db.command;
  async function query(name, where, field, limit) {
    const result = await db.collection(name).where(where).orderBy(field, 'asc').limit(limit).get();
    if (result.code || !Array.isArray(result.data)) throw Error('query');
    return result.data.map(({ _id, ...row }) => row);
  }
  return {
    ...access(db),
    async transaction(fn) {
      const tx = await db.startTransaction();
      try {
        const result = await fn(access(tx));
        if ((await tx.commit())?.code) throw Error('commit');
        return result;
      } catch (e) {
        await tx.rollback().catch(() => {});
        throw e;
      }
    },
    async due(merchant, now) {
      return query(T.inbox, { merchant, nextAt: _.lte(now) }, 'nextAt', 5);
    },
    async range(name, merchant, start, end) {
      const rows = [];
      let last;
      for (;;) {
        const day = (last ? _.gt(last) : _.gte(start)).and(_.lte(end));
        const batch = await query(name, { merchant, day }, 'day', 50);
        for (const r of batch) {
          if (r.merchant !== merchant || r.day < start || r.day > end || (last && r.day <= last))
            throw Error('range');
          rows.push(r);
          last = r.day;
        }
        if (batch.length < 50) return rows;
      }
    },
  };
}
module.exports = { adapter };
