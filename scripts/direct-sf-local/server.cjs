const path = require('node:path');
const { createDirectRuntime } = require('./runtime.cjs');
const root = path.resolve(__dirname, '../..');
const port = Number(process.env.DIRECT_SF_PORT || 5194), origin = `http://127.0.0.1:${port}`;
(async () => {
  const mockPlugin = process.env.DIRECT_SF_PLUGIN_MOCK === '1';
  const direct = createDirectRuntime({ mockPlugin });
  const { createServer } = await import('vite'), react = (await import('@vitejs/plugin-react')).default;
  const server = await createServer({ configFile: false, root, cacheDir: path.join(root, `tmp/direct-sf-vite-${port}`), optimizeDeps: { entries: ['scripts/direct-sf-local/ui.html'] },
    plugins: [react(), { name: 'direct-sf-local', transformIndexHtml: html => html.replace('</body>', '<div style="position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#fff3cd;color:#664d03;text-align:center;font-size:12px;padding:5px;pointer-events:none">直接寄件本地测试 · 内存数据 · 模拟单号不可寄件，不连接生产服务</div></body>'), configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin && req.headers.origin !== origin)) { res.statusCode = 403; res.end('Local requests only'); return; }
        if (req.url === '/' || req.url?.split('?')[0] === '/direct-shipping') req.url = '/scripts/direct-sf-local/ui.html';
        if (req.url !== '/__local-api') return next();
        res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store');
        if (req.method !== 'POST') { res.statusCode = 405; res.end('{}'); return; }
        try {
          let body = ''; for await (const part of req) { body += part; if (body.length > 65536) throw new Error('请求过大'); }
          const { name, payload } = JSON.parse(body);
          if (name !== 'manageDirectSf') throw new Error('本地测试仅支持直接寄件');
          const result = await direct.main(payload);
          res.end(JSON.stringify(result));
        } catch (error) { res.end(JSON.stringify({ success: false, errMsg: error.message })); }
      });
    } }], resolve: { alias: [...(mockPlugin ? [{ find: /^(?:\.\.\/|\.\/)+utils\/sfPrintPlugin$/, replacement: path.join(__dirname, 'print-plugin-mock.ts') }] : []), { find: /^(?:\.\.\/|\.\/)+lib\/cloudbase$/, replacement: path.join(__dirname, 'ui-mocks.ts') }, { find: /^(?:\.\.\/)+contexts\/PermissionContext$/, replacement: path.join(__dirname, 'ui-mocks.ts') }] },
    server: { host: '127.0.0.1', port, strictPort: true } });
  await server.listen(); console.log(`直接寄件本地测试：${origin}/#/direct-shipping`);
})().catch(error => { console.error(error); process.exitCode = 1; });
