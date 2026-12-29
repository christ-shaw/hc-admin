# 顺丰合并出单与已有运单追加

## 操作流程

- 勾选 2–20 条未生成过单号、未打印的顺丰待发货订单，点击「合并出单」。已取消的历史运单也不能重新加入新合并。
- 弹窗展示每条订单的收件人、电话、地址和收费方式，必须主动选择一组。该订单作为主单，也沿用其人员的寄件配置。
- 全部货品汇总为一个包裹，只申请一个顺丰单号、打印一张面单。原始订单的收件资料不变，统一回填单号和共享关系。
- 单独下单时，可选「确认下单并打印」或「仅生成单号」。没有面单打印权限时只能下单。
- 已成功生成单号、处于打包中或已封箱的当前主单，打印前后均可通过「更多 → 追加订单」合寄。按日期或完整网店订单号查询，勾选 1–20 条未发货且无有效运单的订单，确认使用主单收件信息后追加。
- 追加不重新申请顺丰单号，也不会自动打印。追加后从主单统一打印，货品和订单备注按主单在前、追加单在后的顺序合并，面单取前 100 个字符。已打印的纸质面单需重新打印才能显示更新。
- 包裹回到打包中，清除原包裹照片。全部关联订单均生成出库单并完成出库后才能确认交接；已交接、已揽收、已取消或历史锁定运单不可追加。

## 接口与一致性

- `applySfExpress` 新增 `mergeOrderIds` 和 `recipientChoice`，`sourceOrderId` 必须属于所选订单。服务端复核用户确认的四项资料，并校验历史出单和打印记录。
- 调用顺丰前，通过事务占用订单和已有出库记录。单独申请也参与占用，避免和合并或追加请求重复出单。
- 顺丰申请失败或超时后，成员关联保留。使用主单的「查询」或「重试」恢复；查询成功会同时回填所有成员。
- `manageSfShipment.listAppendOrders` 接收 `sfExpressOrderId`、`date` 和可选的 `onlineOrderNumber`。日期查询最多检查 100 条，返回 `truncated` 提示精确查询。
- `manageSfShipment.appendOrders` 接收 `sourceOrderIds`、`shipmentVersion`、`requestId` 和 `confirmShipmentRecipient: true`。版本冲突拒绝写入，相同请求重试幂等；一次事务更新全部成员、备注、出库记录和操作历史。
- 订单可在出单或追加之后再生成出库单，`generateOutboundFromOrders` 会补上运单关联和包裹版本。
- 已移除旧操作 `enableReuse`、`disableReuse`、`listReusable`、`attach`。旧版页面需刷新后从主单追加。解除共享和确认交接继续使用 `detach` 和 `confirmHandover`。
- 新包裹不写入旧开关及时间字段。共享多张订单的包裹需要确认交接。历史单订单包裹如有开放标记、开放时间或开放操作历史，仍保留确认交接入口。查询接口通过 `needsHandoverConfirmation` 返回此判断，历史数据无需迁移。

## 发布与验证

需一起发布前端及以下云函数：`applySfExpress`、`querySfExpressOrders`、`querySfOrderResult`、`manageSfShipment`、`generateOutboundFromOrders`。

`applySfExpress` 新增 `permissionAuth.js` 和 `@cloudbase/node-sdk` 依赖，部署需安装云端依赖。无需迁移现有数据或更改顺丰账号配置。

本地验证：`npm run build`、`npm run test:sf-data-model`、`npm run test:sf-profiles`、`npm run test:sf-plugin-print`、`npm run test:sf-print`。新增场景位于 `scripts/sf-local/shipments.test.cjs`，使用模拟接口，不创建真实运单。

## 2026-11-10 生产发布

- 发布标识：`sf-merged-shipments-20261110`。顺丰代码来源 `b4c806c3cbd4f7b29961d5bb99969e6ac8015648`。
- 前端以当时线上 `bcf2420` 为基础，仅加入 `SfExpress.tsx`、`SfAppendOrdersDialog.tsx` 及顺丰相关类型字段。第一阶段售后及其他工作区改动未随本次发布。
- 已更新 CloudBase 环境 `cloud1-8gvbotkt966e5e19` 的上述 5 个云函数，均核验为 `Active / Available`，入口代码与发布源码一致，运行时、超时和环境变量配置保持原值。
- 5 个函数部署前均保存为不可变版本 `1`，供必要时回滚。Cloudflare 原生产部署 ID：`65a95ae5-b759-413a-bd75-4f2675ee0aff`；CloudBase 原首页及构建产物保存在 `output/releases/sf-merged-shipments-20261110/`。
- 同一份前端已发布到 CloudBase 静态托管与 Cloudflare Pages 生产分支 `codex/cloudflare-deploy`。固定地址分别为 `https://cloud1-8gvbotkt966e5e19-1405003451.tcloudbaseapp.com`、`https://hc-admin-4s3.pages.dev`。
- 已从两个固定地址读取 `release.json`、首页及顺丰页面脚本，与本地发布包逐字节一致；构建通过，顺丰数据模型 51 项、账号配置 18 项、PDF 打印 11 项、插件打印 7 项、Token 9 项，共 96 项测试通过。
- 云端空参数校验及未登录权限校验正常返回；未创建真实运单，未执行实体打印。完整业务操作仍需登录后按实际订单验证。
