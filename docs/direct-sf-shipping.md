# 独立直接寄件

2026-12-04：已提交代码并部署 CloudBase 云函数、CloudBase 静态托管及 Cloudflare Pages；未创建真实运单。

## 使用

左侧“直接寄件” → 新建寄件 → 选择现有寄件人 → 填写收件姓名、电话、完整地址、物品数量、运费方式 → 核对信息 → 确认生成单号。

一条记录对应一个包裹，物品数量是包裹内的物品数量。运费支持寄付月结和到付；月结卡未配置时禁用寄付月结。收件资料只保存在直接寄件记录中。已出单可下载面单 PDF，再用浏览器或 PDF 阅读器打印，Mac/Windows 都可使用。下载次数是服务端返回 PDF 的次数，不代表打印机实际出纸次数。本版不接 Windows 顺丰插件会话，也不加入现有订单合包、追加或交接清单。

可按收件人姓名、电话、单号及状态查询。取消结果以顺丰回执为准，保留原记录、运单号及操作日志。

## 隔离边界

- 页面 `/direct-shipping`，云函数 `manageDirectSf`。
- 仅写 `sf_direct_shipments` 和 `sf_direct_events`。
- 不创建、读取或修改业务订单、出库、入库、库存记录；不调用旧申请、查询、取消或打印业务处理器。
- 共用 `system_config` 中的账号/环境及寄件人配置、`sf_tokens`、`getSfAccessToken`。每条寄件保存原始账号、环境、寄件人/收件人快照及运费方式。
- `scripts/sync-direct-sf-modules.cjs` 将账号路由、寄件人配置、身份读取及 PDF 传输工具复制到独立函数目录。只抽取无业务记录副作用的打印工具；`--check` 检测副本漂移，不改动旧顺丰函数。
- 旧订单域权限不会自动取得直接寄件权限。管理员 `*` 自动可用；普通角色需要页面 `/direct-shipping` 和 `directSf:read`，新增/面单下载/取消分别增加 `directSf:create`、`directSf:print`、`directSf:cancel`。前端与后端都校验。

## 状态与防重

- 生成中 `pending` → 已出单 `applied` / 明确失败 `failed` / 待确认 `unknown`。
- 待确认只查询同一顺丰客户订单号；查到运单后改为已出单，查询失败继续待确认，禁止换号重下。
- 已出单 → 已取消 `cancelled` / 取消待确认 `cancel_unknown`。首次取消有明确失败回执时保留已出单；网络结果不明时只能重试取消，不能下载面单或被普通查询恢复。
- 云函数以登录身份和客户端 requestId 生成确定性的记录 ID、`DIRECT` 前缀的顺丰客户订单号。事务先占用记录，再请求顺丰。重复请求返回原记录；同一 requestId 改内容会拒绝。
- 浏览器按登录用户在 sessionStorage 保存未确认请求。刷新页面后可“恢复上次请求”；明确未提交的校验/配置错误才自动清除。记录落库后即使浏览器关掉，也可在列表继续查询。
- 单条记录的查询、PDF、取消均使用事务租约，180 秒后才可恢复中断操作。部署云函数超时 120 秒；最终写回校验租约，旧请求不会覆盖后来的操作。
- 操作日志与最终状态同事务保存。面单下载失败可重新下载，不重新申请单号。没有删除/编辑已生成寄件接口。

## 部署准备

1. `npm run direct-sf:sync` 后运行 `npm run test:direct-sf`、现有顺丰回归及 `npm run build`。
2. 使用 `npm run direct-sf:schema -- --env <环境ID>` 预览结构；明确部署时使用 `--apply --confirm <同一环境ID>`。脚本只初始化两个直接寄件集合/索引，将这两个集合设为 `ADMINONLY` 并读回验证。浏览器不能直接读写集合，必须经云函数鉴权。不迁移历史业务数据。
3. 新函数必须配置与现有顺丰函数一致的账号环境变量。数据库配置共用，但云函数私有环境变量不会自动从旧函数继承。按现有约定设置 `SF_[HONGCHENG_|HUICHUAN_][SANDBOX_|PROD_]CLIENT_CODE`、`MONTHLY_CARD`、`PRINT_TEMPLATE_CODE`（可选 `CUSTOM_TEMPLATE_CODE`/`SERVICE_URL`）；鸿城兼容原 `SF_PROD_*` / `SF_SANDBOX_*` 变量。不要改变现有凭据或在仓库写入密钥。`getSfAccessToken` 使用现有凭据和账号路由能力。
4. 寄件人优先读取 `system_config/sf_senders_<profile>_<env>`。尚未使用数据库寄件人配置时，新函数需补齐旧 `SENDER_MAP_BASE64` / `SENDER_MAP` / `SENDER_*` 环境变量。无有效寄件人时不允许出单。
5. 部署 `manageDirectSf`（Nodejs18.15、120 秒、512 MiB），再发布前端；在角色管理中为需要使用的普通角色分配权限。现有管理员无需角色迁移。
6. 线上验收应先用顺丰沙箱确认账号、模板、地址和实际 PDF 输出。本地验证替代了顺丰网络调用，没有产生真实运单。本次发布已完成集合初始化及云端鉴权验证；真实下单和打印需使用已授权账号验收。

Cloudflare 访问地址只使用 https://hc-admin-4s3.pages.dev 。CloudBase 静态托管地址为 https://cloud1-8gvbotkt966e5e19-1405003451.tcloudbaseapp.com 。

## 本地测试

`npm run dev:direct-sf` 启动直接寄件页面及隔离内存后端，入口 http://127.0.0.1:5194/#/direct-shipping 。直接寄件使用真实业务服务和模拟顺丰服务；本地预览独立运行，不依赖其他功能的未提交代码。服务重启后模拟数据清空。生成的 `LOCAL-DIRECT-*` 单号及 PDF 仅供测试。

- 新建寄件，核对信息后生成，下载面单，按姓名/电话/单号筛选，再取消。
- 在备注填写“模拟超时”：顺丰替身已创建，但接口模拟超时；列表应显示待确认，点查询结果后恢复原单号。
- `npm run test:direct-sf` 覆盖并发防重、异常恢复、配置快照、权限、字段校验、PDF/取消互斥、列表查询以及禁止访问旧业务集合。

## 2026-12-04 发布记录

- 功能提交：`07700422058124145abd4640aa2089832d761c39`，已推送 `christ-shaw/hc-admin` 的 `feature/order-outbound` 分支。
- 发布基线为线上 `customer-reconciliation`。先复现基线首页 SHA-256 `e64bb62bc926e980921b3ad0f4c807aae4bc229e719e167735851b2e52bf95fe`，仅叠加直接寄件页面、路由及权限配置，保留其他已上线功能。工作区中的其他未提交业务改动没有随本次发布。
- 新函数 `manageDirectSf` 状态 `Active`，Nodejs18.15 / 120 秒 / 512 MiB；既有账号、寄件及面单配置已安全复制并逐项比较一致。未更新旧顺丰业务函数。
- 两个直接寄件集合及三个索引已创建，权限读回确认为 `ADMINONLY`。匿名调用返回“请先登录”。
- 发布标识 `direct-sf-shipping`；新首页 SHA-256 `2d3e9bad2a4afc499edbdf8eea8be4a448ee38d07450243dff14dbf011830cc7`。两个固定生产域名各 40 项首页、版本标识及静态文件校验通过。
- 独立提交副本的 17 项测试及构建通过；功能实现阶段另有 89 项现有顺丰回归通过。生产浏览器验证登录与权限隔离正常，普通账号未获新权限时拒绝进入；没有自动扩展既有角色权限，未创建真实运单。
- 发布补丁和核验结果保存于 `output/releases/direct-sf-shipping-20261204/`；发布源码、构建和回滚文件位于本机 `/private/tmp/hc-direct-shipping-20261204/`。Cloudflare 上一生产部署 ID 为 `991757b1-a92f-485d-a934-6dd625810088`。
