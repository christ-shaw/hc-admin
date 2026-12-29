'use strict';
const { tables } = require('./raw');
const { Rejection } = require('./protocol');

async function get(db, id, table) {
  try {
    const { data } = await db.collection(table).doc(id).get();
    if (!data) return null;
    const { _id, ...row } = data;
    return row;
  } catch (e) {
    if (/document.*(not exist|not found)|DATABASE_DOCUMENT_NOT_EXIST/i.test(e.message)) return null;
    throw e;
  }
}

function storage(db) {
  return {
    get: (id, table) => get(db, id, table),
    async readBatches(ids) {
      const { data } = await db.collection(tables.batches).where({ _id: db.command.in(ids) }).limit(ids.length).get();
      const rows = new Map(data.map(row => [row._id, row]));
      return ids.map(id => rows.get(id));
    },
    async transact(run) {
      for (let attempt = 0; ; attempt++) {
        const tx = await db.startTransaction();
        try {
          const result = await run({
            get: (id, table) => get(tx, id, table),
            put: (id, row, table) => tx.collection(table).doc(id).set({ data: row }),
          });
          await tx.commit();
          return result;
        } catch (e) {
          await tx.rollback().catch(() => {});
          if (e instanceof Rejection || attempt >= 2 || !/conflict|duplicate key/i.test(e.message)) throw e;
        }
      }
    },
  };
}
module.exports = { storage };
