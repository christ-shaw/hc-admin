# Project instructions

## Deployment URLs

- Cloudflare Pages 的固定生产地址是 `https://hc-admin-4s3.pages.dev`。
- 向用户提供或打开 Cloudflare 线上版本时，只使用上述固定生产地址。
- Wrangler 返回的 `https://<deployment-id>.hc-admin-4s3.pages.dev` 是一次性部署地址，不得作为用户访问地址。该地址不在 CloudBase 安全域名白名单中，会导致 Web SDK 请求失败并显示 `network request error`。
- CloudBase 静态托管地址是 `https://cloud1-8gvbotkt966e5e19-1405003451.tcloudbaseapp.com`。

## 在 macOS 上运行 Edge 测试

- 从 Codex 运行会启动 Microsoft Edge 的 Playwright 测试时，首次执行就用 `sandbox_permissions: "require_escalated"` 请求运行该测试命令，包括无头模式。Edge 在默认命令沙箱内注册 macOS 应用时会异常退出并弹出崩溃报告。
- 混合测试批次中，把会启动 Edge 的测试文件单独运行，其余测试照常在默认沙箱内执行。注意 `scripts/paijitang-local/*.test.mjs` 会匹配到 Edge 测试。
