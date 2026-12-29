'use strict';
const cloud = require('wx-server-sdk');
const { clients, handle } = require('./http');
const { storage } = require('./storage');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const store = storage(cloud.database());
let allowed;
try { allowed = clients(process.env.ZANCHEN_INGEST_CLIENTS); }
catch { console.error('Invalid ZANCHEN_INGEST_CLIENTS'); allowed = new Map(); }
exports.main = event => handle(event, store, allowed);
