'use strict';
const cloud = require('wx-server-sdk');
const { getCurrentUser } = require('./permissionAuth');
const { createProvider } = require('./provider');
const { createService } = require('./service');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
exports.main = createService({ db, provider: createProvider({ db, cloud }), getUser: getCurrentUser });
