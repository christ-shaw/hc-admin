const path = require('node:path');
const fs = require('node:fs');
const { createFullRuntime } = require('./full-runtime.cjs');
const root = path.resolve(__dirname, '../..');
const port = Number(process.env.LOCAL_APP_PORT || 5173);
const origin = `http://127.0.0.1:${port}`;
(async () => {
  const runtime = await createFullRuntime();
  if (process.env.LOCAL_DATA_FILE) {
    const snapshot = JSON.parse(fs.readFileSync(process.env.LOCAL_DATA_FILE, 'utf8'));
    const allowed = ['orders', 'after_sale_cases', 'inbound_records', 'outbound_records', 'operation_logs', 'after_sale_receipts', 'after_sale_receipt_refs', 'system_counters'];
    if (!snapshot.tables || typeof snapshot.tables !== 'object' || Array.isArray(snapshot.tables)) throw new Error('Invalid local data snapshot');
    for (const [name, rows] of Object.entries(snapshot.tables)) {
      if (!allowed.includes(name) || !rows || typeof rows !== 'object' || Array.isArray(rows)) throw new Error(`Invalid local snapshot table: ${name}`);
    }
    // Restore business data while retaining the fixture's local login permissions.
    for (const name of Object.keys(runtime.app.tables)) {
      if (!['user_roles', 'roles'].includes(name)) runtime.app.tables[name] = {};
    }
    for (const name of allowed) runtime.app.tables[name] = snapshot.tables[name] || {};
  } else if (process.env.LOCAL_EMPTY_DATA === '1') {
    // Keep local login permissions; clear all business records and restart order numbering.
    for (const name of Object.keys(runtime.app.tables)) {
      if (!['user_roles', 'roles', 'system_counters'].includes(name)) runtime.app.tables[name] = {};
    }
    runtime.app.tables.system_counters = { orderSerialNumber: { _id: 'orderSerialNumber', value: 0 } };
  }
  const { createServer } = await import('vite');
  const react = (await import('@vitejs/plugin-react')).default;
  const server = await createServer({ configFile: false, root, cacheDir: path.join(root, 'tmp/full-local-vite'),
    plugins: [react(), { name: 'full-local-api',
      enforce: 'pre',
      resolveId(id, importer) {
        // 同目录导入也必须经过本地模拟服务，避免财务页连接线上 SDK。
        if (id === './cloudbase' && importer && path.dirname(importer) === path.join(root, 'src/lib')) {
          return path.join(__dirname, 'full-cloudbase.ts');
        }
      },
      transformIndexHtml(html) {
        return html.replace('</body>', '<div style="position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#fff3cd;color:#664d03;text-align:center;font-size:12px;padding:5px;pointer-events:none">完整前端 · 本地售后联调 · 示例数据，仅存本机内存；不连接生产云服务</div></body>');
      },
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin && req.headers.origin !== origin)) { res.statusCode = 403; res.end('Local requests only'); return; }
          if (req.url !== '/__local-api') return next();
          res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store');
          if (req.method !== 'POST') { res.statusCode = 405; res.end('{}'); return; }
          try {
            let body = ''; for await (const part of req) { body += part; if (body.length > 1024 * 1024) throw new Error('本地请求过大'); }
            const { name, payload } = JSON.parse(body);
            const result = await runtime.invoke(name, payload);
            if (result.code === 'LOCAL_UNSUPPORTED') console.log(`[local unsupported] ${name}`);
            res.end(JSON.stringify(result));
          } catch (error) { console.error('[local-api]', error.message); res.end(JSON.stringify({ success: false, errMsg: error.message })); }
        });
      },
    }],
    resolve: { alias: [{ find: /^(?:\.\.\/|\.\/)+lib\/cloudbase$/, replacement: path.join(__dirname, 'full-cloudbase.ts') }] },
    server: { host: '127.0.0.1', port, strictPort: true },
  });
  const { reconcilePending } = require('../../cloud_functions/manageAfterSaleOrders/saleReturns');
  let reconciling = false;
  const timer = setInterval(async () => {
    if (reconciling) return;
    reconciling = true;
    try { await reconcilePending(runtime.app.db); }
    catch (error) { console.error('[local-sale-returns]', error.message); }
    finally { reconciling = false; }
  }, 60000);
  server.httpServer.once('close', () => clearInterval(timer));
  await server.listen(); console.log(`完整应用及本地订单/售后接口：${origin}/#/orders`);
})().catch(error => { console.error(error); process.exitCode = 1; });
