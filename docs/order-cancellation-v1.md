# 订单撤销首版

订单列表「更多 → 撤销订单」和订单详情可打开预检，显示涉及的设备数量、订单、出库单及运单。授予角色订单页面及 `orders:cancel` 操作权限后可使用。当前订单域按角色授予全表访问。原删除权限不会自动转换为撤销权限。角色持有通配操作权限时也可使用。

无运单且未发货的订单可以整单撤销。独占待出库单和订单在同一事务内终止，保留原发货状态、双向关联和导入日志。通过「更多筛选 → 撤销状态 → 已撤销」查看处理记录。历史导入单须有完整的首次导入快照和逐项日志；已追加、批次不清、涉及收款、发票、售后、遗留运单或共享的记录需要人工核实。首版保留原导入去重键，重放原货品返回原结果，新货品无法追加到撤销单。

复制订单时，货品行不再继承原单的 `sourceOrderItemNo`。编辑原单时保留该字段。旧版手工副本如果仍带有原单的货品导入键，系统会检查创建人、订单来源和导入日志。只有副本没有自己的导入记录，且全部遗留键都能通过唯一成功日志指向同渠道、同网店单号的另一张有效单批次原单，才按手工单预检。确认撤销时再次核对归属，原单及其导入日志不参与副本的撤销。出库、物流、财务、发票和售后检查仍然生效。

## 部署顺序

1. 使用 `node scripts/audit-order-cancellation.cjs --env <环境ID>` 只读扫描订单、出库及顺丰关联。输出异常类型和单据编号供运营核对。离线检查可传 `--input <文件>`，JSON 顶层需提供 `orders`、`outbound_records`、`sf_express_orders` 三个完整数组。
2. 运行 `node scripts/initialize-order-cancellation-schema.cjs --env <环境ID>` 检查任务集合和索引。核对后追加 `--apply --confirm <环境ID>` 创建。预检依赖已有的顺丰、售后、发票及导入日志集合，读取异常时服务端会中止。
3. 先部署旧删除接口和履约写入口的保护，包括实际在用的小程序云函数副本，再部署 `manageOrderCancellation`、查询和统计函数，最后发布前端并向试点角色授予撤销权限。
4. 试点验证无运单撤销、发货竞争、旧预览失效、重复提交及作废单查询。逐单核对任务、订单及出库状态。顺丰远端取消、异常恢复、按批次撤回追加和重导属于后续阶段。

## 云函数契约

以 `{ data: { action, ... } }` 调用 `manageOrderCancellation`。操作人由服务端登录态取得。

| action | 参数 | 成功结果 |
| --- | --- | --- |
| previewOrderCancellation | orderId | preview 中的 allowed、reasons、受影响单号、数量和 previewVersion |
| cancelOrder | orderId、requestId、reason、previewVersion | 已提交的 task，重复提交返回同一任务 |
| getOrderCancellation | taskId | 任务阶段、关联快照、经办人、原因和完成时间 |

本地执行 `node --test scripts/orderCancellation.test.cjs` 验证撤销场景。
