# 租赁2 退货登记与换机补发功能文档

2026-12-07 · 已完成本地测试、生产构建，并已部署 4 个云函数及双生产前端站点。

## 概述

租赁2按销售业务处理（续租仅适用于租赁1）。原订单上的「退货 / 换机」统一收口**旧机退货登记核对**与**新机换机补发**两条并行进度：

- **旧机退回**通过退货快递单号自动核对仓库已有入库记录，仓库无需在售后流程重复确认。
- **新机补发**沿用生成金额为 `¥0` 的关联售后订单（`postRentalShip`），可自动或手动生成待出库单，接入现有出库与顺丰面单发货流程。
- 允许**先补发再收旧机**，也支持**先登记退货再按该笔退货安排补发**；两者进度在原订单同一弹窗内独立追踪、互不覆盖原单成交事实。

---

## 适用范围与入口

### 适用订单

仅对满足以下条件的原订单开放「退货 / 换机」入口：

- `orderAttribute` 为 `rental2` / `租赁2`
- `orderType` 为 `newBusiness` / `新增业务` / `新业务`
- 非售后衍生单、非续租单、非插件导入售后单（无 `afterSaleSourceOrderId`、`afterSaleCaseId`、`renewalSourceOrderId`）
- 订单未处于撤销中或已撤销状态（`cancellationState` 为空或 `active`）
- **发起换机补发额外要求**：原订单已发货（`shipped` / `已发货`），且至少包含 1 台实体货品（排除纯虚拟的转租赁2单）

### 页面入口

- 订单列表操作列：「更多 → 退货 / 换机」
- 订单详情弹窗顶部：「退货 / 换机」按钮
- 订单列表客户名称下方快捷进度徽标：
  - 有退货登记时显示 `退货 · 待核对/部分入库/已全部入库 · 已收/应退 台`（有待确认异常或未确认少收时附带 `· 异常待确认`）
  - 有换机补发记录时显示 `换机补发 · N 单`
  - 点击任一徽标均可直接打开该原单的「退货与换机补发」弹窗
- 补发订单行在客户名称下方标注 `换机补发 · 原单 #序号`，详情页可通过「来源订单」一键跳转回原订单。

---

## 一、旧机退货登记与自动入库核对

### 1. 新增退货登记

- 从原订单实体货品明细中勾选一个或多个型号（保留规格），填写本次应退台数。
- 自动扣减历史有效退货登记已占数量，不允许超出原单剩余可登记台数。
- 支持一次录入多个退货快递单号（按空格、换行或中英文逗号/分号/顿号分隔并自动去重）。
- 前端在 `sessionStorage` 缓存稳定 `requestId`，超时或重试不会重复创建登记。

### 2. 自动核对与定时追平

- **保存即核对**：登记保存后立即按退货快递单号查询 `inbound_records` 并核对；尚未到货的单号显示「等待入库」。
- **后台定时核对**：`manageAfterSaleOrders` 定时触发器调用 `reconcilePending`，自动分批核对处于「待核对 / 部分入库」状态的订单。
- **页面刷新**：打开弹窗自动触发一次核对（编辑权限）或读取（只读权限），弹窗开启期间每 15 秒轮询一次，也支持手动点击「刷新进度」。
- **匹配规则**：
  - 型号名称经规范化比较，兼容历史入库记录省略品牌的写法（仅在原单型号无歧义时匹配）。
  - 单号归属唯一、型号规格匹配、入库未分配余量在待收范围内时，事务内自动计入实收，并在 `inbound_records.afterSaleAllocated` 记录已分配数量及 `afterSaleLinked: true`。
  - 重复扫描或重复提交同一入库记录不重复计入。

### 3. 异常确认

遇到以下任一情况时不自动计入，在对应单号下展示「待确认异常」、原因、入库日期、实际入库明细及最大可计入数量：

- 入库型号或规格与本次应退不符
- 单批或合并到货数量超出该型号待收数量
- 同一快递单号同时归属多笔有效退货登记
- 该入库记录已有数量被分配至其他记录
- 入库记录缺少型号明细或数量异常

具备 `orders:update` 权限的用户可在异常卡片内为匹配型号指定本次计入台数（错型明细只可计入 `0` 台）并确认；确认前服务端重新校验入库快照防并发篡改，并记录经办人与时间。

### 4. 少收确认与补寄单号

- **少收提示**：当某笔退货的所有登记单号均已有到货核对记录、无待确认异常但仍有型号短缺时，提示「少收待确认」及短缺明细；用户确认少收后保留待收数量，后续到货仍可自动补足。
- **补寄单号**：只要该笔退货仍有待收数量且未取消，可点击「补寄单号」一次追加一个或多个新单号。原单号、历史核对与已确认少收记录（归档至 `pastShortages`）均保留，保存后立即核对新单号入库。

### 5. 取消退货登记

- 允许条件：
  1. 该笔退货登记所有型号的已核对实收数量均为 `0` 台（错型包裹已确认计入 0 台也满足）；
  2. 该笔退货登记下不存在未撤销/未取消的关联换机补发订单。
- 取消后状态变为「已取消」，停止核对其单号，原单恢复可登记台数（原单号可重新登记），并保留原登记明细、异常记录、取消人与时间。

### 6. 退货状态口径

| 退货状态 | 判定条件 |
| --- | --- |
| 待核对 | 有效登记各型号已核对入库均为 0 台 |
| 部分入库 | 已核对入库至少 1 台，仍有型号未收齐 |
| 已全部入库 | 本次登记的每个型号均已按应退数量收齐 |
| 已取消 | 已执行取消退货登记，不计入原单有效退货汇总 |

---

## 二、新机换机补发

### 1. 两种发起方式

| 发起方式 | 入口 | 关联关系 | 上限口径 |
| --- | --- | --- | --- |
| 按退货登记安排补发 | 退货登记卡片上的「安排换机补发」 | 写入 `afterSaleReturnId`，归属在该退货卡片下展示 | 不超过该笔退货剩余可补发台数，且不超过原单剩余可补发台数 |
| 直接换机补发（先补发再收旧机） | 弹窗顶部「直接换机补发」 | `afterSaleReturnId` 为空，归属在「独立 / 先发换机补发」区块展示 | 不超过原单剩余可补发台数 |

### 2. 换型号与数量规则

- 补发表单接入 `manageProductModels` 型号目录，支持自由更换品牌、型号、规格，也支持同一笔补发拆分为多行不同型号（金额固定为 `¥0`）。
- 数量**可少发、不可超发**：
  - 仅统计有效补发单（排除 `cancellationState === 'cancelled'` 或存在 `afterSaleReshipCancellationTaskId` 的补发单）。
  - 事务内并发建单时通过更新原单 `afterSaleReshipOrderIds` 触发事务冲突重试，防止并发超发。
  - 前端在 `sessionStorage` 持久化 `requestId`，网络超时重试返回原补发单（`duplicated: true`），不会重复建单。

### 3. 补发单落库与出库联动

- 补发单落库于 `orders` 集合，关键字段：
  - `orderSource: 'service'`、`orderAttribute: 'rental2'`、`orderType: 'postRentalShip'`
  - `importSource: 'manual-after-sale'`
  - `afterSaleSourceOrderId`（原订单 `_id`）、`afterSaleSourceSerialNumber`（原订单序号快照）、`afterSaleReturnId`（可选）
  - 继承原单客户名称、销售渠道、销售人员、网店订单号及客户归属（临时修改收件信息不污染客户主档案）
- 收件与出库：
  - 默认带入原单收货人、电话、地址与邮寄方式（包邮 / 到付 / 自提），均可按需修改；选择「自提」时不强制填收件地址。
  - 勾选「需要仓库出库发货」时，订单状态为「待发货」：
    - 同时勾选「创建后自动生成待出库单」会在建单后自动创建待出库单；
    - 取消勾选「创建后自动生成待出库单」（或自动生成待出库单失败）时，可在补发单卡片上随时点击「生成待出库单」手动补建。
  - 取消勾选「需要仓库出库发货」时，订单状态为「不用发货」，不参与仓库出库流程，补发单卡片不提供「生成待出库单」按钮。
- 归还状态隔离：
  - 租赁2换机补发单的旧机退回统一在原订单「退货 / 换机」中登记与核对，补发单不再写入 `returnStatus: 'notReturned'`，不展示旧「售后回库确认」入口，也不计入首页/订单页的旧「未退回」异常提醒。

### 4. 进度展示与联动操作

- 弹窗顶部双栏总览同时展示：
  - **旧机退回核对**：应退 / 已入库 / 待收台数
  - **换机补发进度**：原单台数 / 已补发台数（已发台数）/ 可补发余量
- 每张补发单卡片展示：补发单序号、日期、订单状态（待发货 / 已发货 / 不用发货 / 撤销中 / 已撤销 / 补发已取消）、出库状态（未建出库单 / 待出库 / 已出库 / 出库已作废）、货品明细、收件与邮寄方式、补发快递单号及备注。
- 卡片快捷操作：
  - **生成待出库单**（未建出库单且待发货的有效补发单）
  - **查看订单**（跳转订单详情）
  - **查看出库单**（已建出库单时跳转出库详情）
  - **撤销订单 / 取消补发**（调用现有 `OrderCancellationDialog` 预检与撤销；撤销完成后自动释放原单及对应退货登记的可补发台数）

---

## 三、数据一致性与防呆保护

- **原单锁定（含历史补发单）**：一旦原单存在退货登记（`afterSaleReturns`）、原单补发索引（`afterSaleReshipOrderIds`）或通过子单 `afterSaleSourceOrderId` 反查到历史补发单，`updateOrder` 均禁止修改原单的订单属性、订单类型、续租来源及货品明细/数量；`queryOrders` 按页批量反查历史补发单，确保旧数据同样展示「换机补发」徽标。
- **补发单编辑限额（Fail-Closed）**：通过 `updateOrder` 编辑有效补发单并调增货品数量时，服务端在事务内重新核对原单剩余可补发台数及关联退货登记可补发台数；若原订单缺失、关联退货登记缺失或已取消，一律拒绝调增数量。
- **租赁2补发单回库状态保护**：`updateOrder` 拒绝改写租赁2手工补发单的 `returnStatus` / `returnTrackingNumbers`，防止旧入口或旧客户端覆盖客服备注及改变撤销口径。
- **同原单多笔补发单独立撤销**：`manageOrderCancellation` 对同一原单（`afterSaleSourceOrderId` 相同）下的多笔 `manual-after-sale` 补发单放行同网店单号拦截，确保未发货补发单可逐笔独立撤销。
- **入库删除保护**：已分配至退货核对的入库记录（`afterSaleAllocated` / `afterSaleLinked`）受 `deleteInboundRecord` 保护，不允许直接删除。

---

## 四、权限要求

| 操作 | 所需权限 |
| --- | --- |
| 查看退货登记与换机补发进度 | `orders:read` |
| 新增退货登记、刷新并自动核对、确认异常、确认少收、补寄单号、取消退货登记 | `orders:read` + `orders:update` |
| 创建换机补发订单 | `orders:create` |
| 自动或手动生成补发待出库单 | `outbound:create` |
| 撤销未发货补发单 / 取消补发 | 页面 `/orders` + `orders:cancel` |

---

## 五、涉及代码与云函数变更

本次未新增数据库集合，仅在 `orders` 文档上新增可选字段 `afterSaleReturnId`（补发单）与 `afterSaleReshipOrderIds`（原单）。

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| 云函数 `manageAfterSaleOrders` | [index.js](file:///Users/zhibinxiao/CodeBuddy/hc-admin/cloud_functions/manageAfterSaleOrders/index.js) | 换机补发建单（`action=create`）、额度与并发校验、补发列表与出库状态聚合（`listBySource` 及退货视图附带） |
| 云函数 `manageAfterSaleOrders` | [saleReturns.js](file:///Users/zhibinxiao/CodeBuddy/hc-admin/cloud_functions/manageAfterSaleOrders/saleReturns.js) | 退货登记、自动/定时核对、异常与少收确认、补寄单号、取消退货及关联补发拦截 |
| 云函数 `updateOrder` | [index.js](file:///Users/zhibinxiao/CodeBuddy/hc-admin/cloud_functions/updateOrder/index.js) | 原单货品锁定（含反查历史子单）、补发单调增数量 Fail-Closed 校验、禁止改写租赁2补发单旧归还状态 |
| 云函数 `manageOrderCancellation` | [cancellation.js](file:///Users/zhibinxiao/CodeBuddy/hc-admin/cloud_functions/manageOrderCancellation/cancellation.js) | 允许同原单多笔 `manual-after-sale` 补发单独立撤销 |
| 云函数 `queryOrders` | [index.js](file:///Users/zhibinxiao/CodeBuddy/hc-admin/cloud_functions/queryOrders/index.js)、[dynamicMessages.js](file:///Users/zhibinxiao/CodeBuddy/hc-admin/cloud_functions/queryOrders/dynamicMessages.js) | 批量反查历史补发单补齐列表徽标，旧「未退回」筛选与动态消息排除租赁2手工补发单 |
| 前端组件与页面 | [SaleReturnDialog.tsx](file:///Users/zhibinxiao/CodeBuddy/hc-admin/src/components/SaleReturnDialog.tsx)、[Orders.tsx](file:///Users/zhibinxiao/CodeBuddy/hc-admin/src/pages/Orders.tsx)、[cloudbase.ts](file:///Users/zhibinxiao/CodeBuddy/hc-admin/src/lib/cloudbase.ts)、[types/index.ts](file:///Users/zhibinxiao/CodeBuddy/hc-admin/src/types/index.ts)、[useOrders.ts](file:///Users/zhibinxiao/CodeBuddy/hc-admin/src/hooks/useOrders.ts) | 统一退货与换机补发弹窗、订单列表/详情入口与进度徽标、`LOGIN_REQUIRED` 自动提示并跳回登录页 |

---

## 六、本地测试与部署顺序

### 本地预览与测试

- 本地联调预览（内存模拟数据，不连接生产 CloudBase）：
  ```sh
  npm run dev:after-sale
  ```
- 自动化测试与构建：
  ```sh
  npm run test:after-sale
  node --test scripts/orderCancellation.test.cjs
  npm run test:customers
  npm run build
  ```
- 2026-12-07 验证结果：
  - `npm run test:after-sale`：18/18 通过（[sale-returns.test.cjs](file:///Users/zhibinxiao/CodeBuddy/hc-admin/scripts/after-sale-local/sale-returns.test.cjs)）
  - `cloud_functions/queryOrders/dynamicMessages.test.cjs`：5/5 通过
  - `scripts/orderCancellation.test.cjs`：59/59 通过
  - `npm run test:customers`：137/137 通过（含 `sync-customer-order-modules.cjs --check`）
  - `scripts/useInbound.test.cjs` & `scripts/useOutbound.test.cjs`：11/11 通过
  - `npm run build`：通过

### 上线部署顺序

1. 部署 4 个云函数（先后端后前端）：
   - `manageAfterSaleOrders`
   - `updateOrder`
   - `manageOrderCancellation`
   - `queryOrders`
2. 构建并发布前端到 Cloudflare Pages（固定生产地址 `https://hc-admin-4s3.pages.dev`）及 CloudBase 静态托管（`https://cloud1-8gvbotkt966e5e19-1405003451.tcloudbaseapp.com`）。
3. 核对相关角色的 `orders:create`、`orders:update`、`outbound:create`、`orders:cancel` 权限。

---

## 七、当前边界与暂未实现范围

- **退货退款 / 金额结算**：尚未实现（协商扣费、应退核定、分次实退与凭证登记）。
- **二次换机**：暂不支持对补发单再次发起退货登记或换机补发，当前仅支持在原订单发起。
- **独立验机结论**：入库直接复用仓库已有 `inbound_records`，未引入独立验机流程。
