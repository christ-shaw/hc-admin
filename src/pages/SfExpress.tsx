import { useEffect, useMemo, useRef, useState } from 'react';
import { FilterCard, DataTableCard } from '../components/ui/TableCards';
import { StatusPill } from '../components/ui/StatusPill';
import { Button, Dialog, Dropdown, Input, MessagePlugin, Select, Table, Tag } from 'tdesign-react';
import { Link2, LoaderCircle, PackageCheck, Printer, RotateCcw, Search, Truck, Unlink, Unlock } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import type {
  OrderRecord,
  SfExpressOrderRecord,
  SfExpressWorkbenchRow,
  SfShipmentStatus,
  SfWorkbenchStatus,
} from '../types';
import { callFunction } from '../lib/cloudbase';
import { printSfPdf } from '../utils/sfPdfPrint';
import { useDictionaries, DICT_CODES } from '../contexts/DictionaryContext';
import { formatDate } from '../utils/format';
import { getOrderProducts } from '../utils/orderProducts';
import { getBrandLabel, getProductLabel } from '../data/dict';
import { usePermission } from '../hooks/usePermission';
import { SfPrintDialog } from '../components/SfPrintDialog';
import { useTabWorkspace } from '../contexts/TabWorkspaceContext';
import { detectSfPrintPlatform } from '../utils/sfPrintPlugin';
import { SfAppendOrdersDialog } from '../components/SfAppendOrdersDialog';

interface SfFilters {
  date: string;
  waybillNo?: string;
  serialNumber?: string;
  onlineOrderNumber?: string;
  consignee?: string;
  salesperson?: string;
  shippingFee?: string;
}

interface SfRouteState {
  filter?: Partial<SfFilters>;
}

type TableRow = SfExpressWorkbenchRow & { _id: string };

interface QueryResult {
  sfConfigProfile?: 'hongcheng' | 'huichuan';
  success?: boolean;
  data?: SfExpressWorkbenchRow[];
  cursor?: string | null;
  hasMore?: boolean;
  env?: 'sandbox' | 'production';
  dataModelVersion?: number;
  dataModelCutoverDate?: string;
  errMsg?: string;
}

interface SfActionResult {
  success: boolean;
  env?: string;
  sourceOrderId?: string;
  sfExpressOrderId?: string;
  sfOrderId?: string;
  waybillNo?: string;
  outboundSync?: {
    action?: string;
    outboundRecordId?: string;
    existingTrackingNumber?: string;
    targetTrackingNumber?: string;
  };
  errMsg?: string;
}

interface SfBatchApplyResult extends SfActionResult {
  sourceOrderId: string;
  orderLabel: string;
}

interface SfPrintResult extends SfActionResult {
  fileName?: string;
  mimeType?: string;
  pdfBase64?: string;
  printedAt?: string;
}

interface ReusableShipmentCandidate {
  _id: string;
  waybillNo: string;
  sfOrderId: string;
  shipmentStatus: 'packing' | 'sealed';
  shipmentVersion: number;
  sourceOrderId: string;
  sourceSerialNumber: number;
  sourceOnlineOrderNumber: string;
  salesperson: string;
  consignee: string;
  consigneePhone: string;
  consigneeAddress: string;
  shippingFee: string;
  linkedOrderCount: number;
  linkedOutboundCount: number;
  applyTime: string;
  reuseEnabledAt: string;
}

interface ShipmentActionResult {
  success: boolean;
  data?: ReusableShipmentCandidate[];
  waybillNo?: string;
  shipmentStatus?: SfShipmentStatus;
  shipmentVersion?: number;
  reuseEnabled?: boolean;
  linkedOrderCount?: number;
  linkedOutboundCount?: number;
  duplicated?: boolean;
  errMsg?: string;
}

const PAGE_SIZE = 20;
const SF_PRINT_PLATFORM = detectSfPrintPlatform();

const STATUS_META: Record<SfWorkbenchStatus, {
  label: string;
  theme: 'default' | 'primary' | 'warning' | 'success' | 'danger';
}> = {
  not_required: { label: '无需顺丰', theme: 'default' },
  not_created: { label: '未下单', theme: 'primary' },
  applying: { label: '申请中', theme: 'warning' },
  applied: { label: '申请成功', theme: 'success' },
  failed: { label: '申请失败', theme: 'danger' },
  cancelled: { label: '已取消', theme: 'default' },
  other_express: { label: '其他快递', theme: 'default' },
  legacy_unmanaged: { label: '历史未纳入', theme: 'warning' },
};

const SHIPMENT_STATUS_META: Record<SfShipmentStatus, {
  label: string;
  theme: 'default' | 'primary' | 'warning' | 'success' | 'danger';
}> = {
  packing: { label: '打包中', theme: 'primary' },
  sealed: { label: '已封箱', theme: 'warning' },
  handed_over: { label: '已交顺丰', theme: 'success' },
  picked_up: { label: '已揽收', theme: 'success' },
  cancelled: { label: '已取消', theme: 'default' },
  legacy_locked: { label: '历史锁定', theme: 'default' },
};

function today(): string {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function createShipmentRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `sf-shipment-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function normalizeShippingFee(value: unknown): 'prepaid' | 'cod' | 'pickup' | '' {
  const normalized = String(value || '').trim();
  if (['prepaid', '包邮', '寄付月结'].includes(normalized)) return 'prepaid';
  if (['cod', '到付', '收方付'].includes(normalized)) return 'cod';
  if (['pickup', '自提'].includes(normalized)) return 'pickup';
  return '';
}

function getPaymentLabel(value: unknown) {
  const normalized = normalizeShippingFee(value);
  if (normalized === 'prepaid') return '寄付月结';
  if (normalized === 'cod') return '收方付';
  if (normalized === 'pickup') return '自提';
  return '未设置';
}

function getMissingFields(record: OrderRecord): string[] {
  const missing: string[] = [];
  if (!record.consignee?.trim()) missing.push('收件人');
  if (!record.consigneePhone?.trim() || !/^\d{6,20}$/.test(record.consigneePhone.trim())) missing.push('有效电话');
  if (!record.consigneeAddress?.trim()) missing.push('地址');
  if (!['prepaid', 'cod'].includes(normalizeShippingFee(record.shippingFee))) missing.push('付款方式');
  if (!getOrderProducts(record).some(item => String(item.productName || '').trim())) missing.push('货品');
  return missing;
}

function getProductSummary(record: OrderRecord) {
  return getOrderProducts(record).map(item => {
    const name = [
      getBrandLabel(item.brand),
      getProductLabel(item.productName),
      item.specification === '默认' ? '' : item.specification,
    ].filter(Boolean).join(' ');
    return `${name || '-'} ×${Number(item.quantity) || 0}`;
  }).join('、') || '-';
}

function getOrderLabel(record: OrderRecord) {
  return record.onlineOrderNumber || `序号 ${record.serialNumber}`;
}

function canBatchApply(row: SfExpressWorkbenchRow) {
  return ['not_created', 'failed', 'cancelled'].includes(row.sfStatus)
    && getMissingFields(row.order).length === 0;
}

function canMergeOrder(row: SfExpressWorkbenchRow) {
  return row.mergeEligible !== false
    && ['not_created', 'failed'].includes(row.sfStatus)
    && !row.order.trackingNumber
    && !row.currentSfOrder?.waybillNo
    && !row.currentSfOrder?.printCount
    && !row.currentSfOrder?.lastPrintTime
    && (row.currentSfOrder?.linkedOrderIds.length || 0) <= 1
    && row.order.needsOutbound !== false
    && ['prepaid', 'cod'].includes(normalizeShippingFee(row.order.shippingFee));
}

function canBatchPrint(row: SfExpressWorkbenchRow) {
  return row.sfStatus === 'applied'
    && !!row.currentSfOrder?.waybillNo
    && row.currentSfOrder.sourceOrderId === row.order._id;
}

function createAppliedPrintRow(row: TableRow, result: SfActionResult): TableRow | null {
  if (!result.success || !result.sfExpressOrderId || !result.waybillNo) return null;
  return {
    ...row,
    sfStatus: 'applied',
    currentSfOrder: {
      ...(row.currentSfOrder || {}),
      _id: result.sfExpressOrderId,
      sourceOrderId: row.order._id,
      sfOrderId: result.sfOrderId || '',
      status: 'applied',
      waybillNo: result.waybillNo,
    } as SfExpressOrderRecord,
  };
}

export function SfExpress({ embedded = false }: { embedded?: boolean } = {}) {
  const dictionaries = useDictionaries();
  const location = useLocation();
  const { can } = usePermission();
  const { openTab } = useTabWorkspace();
  const canPrintWaybill = can('sf:print');
  const canReuseWaybill = can('orders:create') || can('orders:update');
  const [filters, setFilters] = useState<SfFilters>({ date: today() });
  const submittedFilters = useRef(filters);
  const latestRequest = useRef(0);
  const [rows, setRows] = useState<TableRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCursors, setPageCursors] = useState<Array<string | null>>([null]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const selectedCursors = useRef(new Map<string, string | null>());
  const verification = useRef(0);
  const [checkingSelection, setCheckingSelection] = useState(false);
  const [selectedRows, setSelectedRows] = useState<Record<string, TableRow>>({});
  const [mergeTargets, setMergeTargets] = useState<TableRow[]>([]);
  const [mergeRecipientId, setMergeRecipientId] = useState('');
  const [merging, setMerging] = useState(false);
  const [appendTarget, setAppendTarget] = useState<TableRow | null>(null);
  const selectedApplyRows = useMemo(
    () => Object.values(selectedRows).filter(canBatchApply),
    [selectedRows],
  );
  const selectedPrintRows = useMemo(
    () => Object.values(selectedRows).filter(canBatchPrint),
    [selectedRows],
  );
  const selectedBatchCount = selectedApplyRows.length + selectedPrintRows.length;
  const [sfProfile, setSfProfile] = useState<'hongcheng' | 'huichuan'>('hongcheng');
  const [sfEnv, setSfEnv] = useState<'sandbox' | 'production' | ''>('');
  const [dataModelVersion, setDataModelVersion] = useState(1);
  const [cutoverDate, setCutoverDate] = useState('');

  const [applyTarget, setApplyTarget] = useState<TableRow | null>(null);
  const [applying, setApplying] = useState(false);
  const [batchApplyVisible, setBatchApplyVisible] = useState(false);
  const [batchApplyTargets, setBatchApplyTargets] = useState<TableRow[]>([]);
  const [batchExistingPrintTargets, setBatchExistingPrintTargets] = useState<TableRow[]>([]);
  const [batchApplying, setBatchApplying] = useState(false);
  const [batchApplyProgress, setBatchApplyProgress] = useState(0);
  const [batchApplyingOrderId, setBatchApplyingOrderId] = useState('');
  const [batchApplyResults, setBatchApplyResults] = useState<SfBatchApplyResult[]>([]);
  const [queryingId, setQueryingId] = useState('');
  const [printingId, setPrintingId] = useState('');
  const [printTarget, setPrintTarget] = useState<TableRow | null>(null);
  const [batchPrintTargets, setBatchPrintTargets] = useState<TableRow[]>([]);
  const [batchPrintAutoStart, setBatchPrintAutoStart] = useState(false);
  const preparedPdfWindowsRef = useRef<Record<string, Window>>({});
  const [cancelTarget, setCancelTarget] = useState<TableRow | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reuseTarget, setReuseTarget] = useState<TableRow | null>(null);
  const [reuseCandidates, setReuseCandidates] = useState<ReusableShipmentCandidate[]>([]);
  const [reuseLoading, setReuseLoading] = useState(false);
  const [attachingShipmentId, setAttachingShipmentId] = useState('');
  const [shipmentConfirm, setShipmentConfirm] = useState<{
    row: TableRow;
    action: 'enableReuse' | 'disableReuse' | 'detach' | 'confirmHandover';
  } | null>(null);
  const [shipmentActionLoading, setShipmentActionLoading] = useState(false);

  const salespersonOptions = useMemo(() => [
    { label: '全部人员', value: '' },
    ...dictionaries.getItems(DICT_CODES.salesperson).map(item => ({ label: item.label, value: item.value })),
  ], [dictionaries]);

  const loadRows = async (targetFilters: SfFilters, cursor: string | null, targetPageIndex: number) => {
    ++verification.current;
    setCheckingSelection(false);
    const request = ++latestRequest.current;
    submittedFilters.current = targetFilters;
    setLoading(true);
    try {
      const result = await callFunction<QueryResult>('querySfExpressOrders', {
        data: { limit: PAGE_SIZE, cursor, ...targetFilters },
      });
      if (request !== latestRequest.current) return;
      if (result.success === false) throw new Error(result.errMsg || '查询失败');
      const updated = (result.data || []).filter(row => row.sfStatus !== 'not_required')
        .map(row => ({ ...row, _id: row.order._id }));
      setRows(updated);
      setSelectedRows(previous => {
        const next = { ...previous };
        for (const row of updated) {
          if (!previous[row._id]) continue;
          if (canMergeOrder(row)) next[row._id] = row;
          else delete next[row._id];
        }
        return next;
      });
      setNextCursor(result.cursor || null);
      setHasMore(!!result.hasMore && !!result.cursor);
      setPageIndex(targetPageIndex);
      setSfEnv(result.env || '');
      setSfProfile(result.sfConfigProfile || 'hongcheng');
      setDataModelVersion(Number(result.dataModelVersion || 1));
      setCutoverDate(result.dataModelCutoverDate || '');
    } catch (error) {
      if (request !== latestRequest.current) return;
      setRows([]);
      setNextCursor(null);
      setHasMore(false);
      MessagePlugin.error('顺丰订单查询失败：' + (error instanceof Error ? error.message : String(error)));
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  };

  const initialized = useRef(false);
  useEffect(() => {
    if (location.pathname !== '/sf-express') return;
    const routeFilter = (location.state as SfRouteState | null)?.filter;
    if (initialized.current && !routeFilter) return;
    initialized.current = true;
    const routeDate = String(routeFilter?.date || '');
    const next: SfFilters = {
      date: /^\d{4}-\d{2}-\d{2}$/.test(routeDate) ? routeDate : today(),
    };
    if (routeFilter?.onlineOrderNumber) next.onlineOrderNumber = String(routeFilter.onlineOrderNumber);
    if (routeFilter?.serialNumber) next.serialNumber = String(routeFilter.serialNumber);

    setFilters(next);
    selectedCursors.current.clear();
    setSelectedRows({});
    setPageCursors([null]);
    void loadRows(next, null, 0);
  }, [location.key, location.pathname, location.state]);

  const resetPaginationAndLoad = (targetFilters: SfFilters) => {
    selectedCursors.current.clear();
    setSelectedRows({});
    setPageCursors([null]);
    void loadRows(targetFilters, null, 0);
  };

  const handleSearch = () => {
    const next = Object.fromEntries(
      Object.entries(filters).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value])
    ) as unknown as SfFilters;
    setFilters(next);
    resetPaginationAndLoad(next);
  };

  const handleReset = () => {
    const next = { date: today() };
    setFilters(next);
    resetPaginationAndLoad(next);
  };

  const reloadCurrentPage = () => loadRows(submittedFilters.current, pageCursors[pageIndex] || null, pageIndex);

  const prepareBatchPdfWindows = (targets: TableRow[]): boolean => {
    preparedPdfWindowsRef.current = {};
    if (SF_PRINT_PLATFORM === 'windows') return true;

    const prepared: Record<string, Window> = {};
    for (const target of targets) {
      const printWindow = window.open('', '_blank');
      if (!printWindow) {
        Object.values(prepared).forEach(openedWindow => openedWindow.close());
        MessagePlugin.warning('浏览器已拦截批量打印窗口，请允许本站弹出多个窗口后重试');
        return false;
      }
      printWindow.document.title = '等待生成顺丰丰密面单';
      printWindow.document.body.innerHTML = '<p style="font:14px sans-serif;padding:24px;color:#4b5563">正在生成顺丰单号，完成后将自动生成面单…</p>';
      prepared[target.order._id] = printWindow;
    }
    preparedPdfWindowsRef.current = prepared;
    return true;
  };

  const handleOpenMasterShipment = (shipment: NonNullable<TableRow['currentSfOrder']>) => {
    const masterFilters: SfFilters = {
      date: /^\d{4}-\d{2}-\d{2}$/.test(shipment.sourceOrderDate || '')
        ? shipment.sourceOrderDate
        : filters.date,
    };
    if (shipment.sourceOnlineOrderNumber) {
      masterFilters.onlineOrderNumber = shipment.sourceOnlineOrderNumber;
    } else if (shipment.sourceSerialNumber) {
      masterFilters.serialNumber = String(shipment.sourceSerialNumber);
    }
    openTab('/sf-express', { state: { filter: masterFilters } });
  };

  const handleNextPage = () => {
    if (!hasMore || !nextCursor) return;
    const cursors = [...pageCursors.slice(0, pageIndex + 1), nextCursor];
    setPageCursors(cursors);
    void loadRows(submittedFilters.current, nextCursor, pageIndex + 1);
  };

  const handlePrevPage = () => {
    if (pageIndex <= 0) return;
    void loadRows(submittedFilters.current, pageCursors[pageIndex - 1] || null, pageIndex - 1);
  };

  const handleSelectionChange = (keys: Array<string | number>) => {
    if (checkingSelection || loading) return;
    const selectedKeys = new Set(keys.map(String));
    for (const row of rows) {
      if (selectedKeys.has(row._id)) selectedCursors.current.set(row._id, pageCursors[pageIndex] || null);
      else selectedCursors.current.delete(row._id);
    }
    setSelectedRows(previous => {
      const next = { ...previous };
      for (const row of rows) {
        if (selectedKeys.has(row._id) && canMergeOrder(row)) next[row._id] = row;
        else delete next[row._id];
      }
      return next;
    });
  };

  // 只复核勾选涉及的分页。任一订单或环境变化时先返回列表，禁止按旧快照出单。
  const verifySelection = async (open: () => void) => {
    if (checkingSelection || loading || applying || batchApplying || merging) return;
    const id = ++verification.current;
    const targets = Object.values(selectedRows);
    const cursors = new Set(targets.map(row => selectedCursors.current.get(row._id) ?? null));
    const fresh = new Map<string, SfExpressWorkbenchRow>();
    setCheckingSelection(true);
    try {
      for (const cursor of cursors) {
        const result = await callFunction<QueryResult>('querySfExpressOrders', {
          data: { limit: PAGE_SIZE, cursor, ...submittedFilters.current },
        });
        if (id !== verification.current) return;
        if (!result?.success || !Array.isArray(result.data)) throw new Error(result?.errMsg || '订单复核失败，请重试');
        if (!sfEnv || result.env !== sfEnv || (result.sfConfigProfile || 'hongcheng') !== sfProfile
          || Number(result.dataModelVersion) !== dataModelVersion) {
          throw new Error('顺丰账号、环境或版本已变化，请重新查询');
        }
        for (const row of result.data) fresh.set(row.order._id, row);
      }
      const changed = targets.filter(row => {
        const next = fresh.get(row._id);
        if (!next || !canMergeOrder(next) || next.sfStatus !== row.sfStatus) return true;
        return next.order.consignee !== row.order.consignee || next.order.consigneePhone !== row.order.consigneePhone
          || next.order.consigneeAddress !== row.order.consigneeAddress || next.order.shippingFee !== row.order.shippingFee
          || getProductSummary(next.order) !== getProductSummary(row.order);
      });
      if (changed.length) {
        MessagePlugin.warning(`订单 ${changed.map(row => row.order.serialNumber).join('、')} 已变化，请重新勾选`);
        setSelectedRows({});
        selectedCursors.current.clear();
        void reloadCurrentPage();
        return;
      }
      open();
    } catch (error) {
      if (id === verification.current) MessagePlugin.error(error instanceof Error ? error.message : '订单复核失败，请重试');
    } finally {
      if (id === verification.current) setCheckingSelection(false);
    }
  };

  const handleMerge = async () => {
    const primary = mergeTargets.find(row => row.order._id === mergeRecipientId);
    if (!primary || merging || batchApplying || applying || !canPrintWaybill || !canReuseWaybill
      || dataModelVersion !== 2 || mergeTargets.length < 2 || mergeTargets.length > 20) return;
    if (!prepareBatchPdfWindows([primary])) return;
    setMerging(true);
    try {
      const result = await callFunction<SfActionResult>('applySfExpress', { data: {
        sourceOrderId: primary.order._id,
        mergeOrderIds: mergeTargets.map(row => row.order._id),
        recipientChoice: {
          consignee: primary.order.consignee, consigneePhone: primary.order.consigneePhone,
          consigneeAddress: primary.order.consigneeAddress, shippingFee: primary.order.shippingFee,
        },
      } });
      if (!result.success) throw new Error(result.errMsg || '合并出单失败');
      const printRow = createAppliedPrintRow(primary, result);
      setMergeTargets([]);
      setSelectedRows({});
      MessagePlugin.success(`已合并为一张顺丰面单：${result.waybillNo}`);
      if (printRow) {
        setBatchPrintTargets([printRow]);
        setBatchPrintAutoStart(true);
      }
    } catch (error) {
      Object.values(preparedPdfWindowsRef.current).forEach(opened => opened.close());
      preparedPdfWindowsRef.current = {};
      setMergeTargets([]);
      setSelectedRows({});
      MessagePlugin.error((error instanceof Error ? error.message : String(error)) + '；如已发起申请，请在主订单查询结果或重试');
    } finally {
      setMerging(false);
      await reloadCurrentPage();
    }
  };

  const handleOpenApply = (row: TableRow) => {
    const missing = getMissingFields(row.order);
    if (missing.length > 0) {
      MessagePlugin.warning(`请先在订单中补全：${missing.join('、')}`);
      return;
    }
    if (!sfEnv) {
      MessagePlugin.error('无法确认当前顺丰环境');
      return;
    }
    if (dataModelVersion !== 2) {
      MessagePlugin.error('顺丰独立订单模型尚未启用');
      return;
    }
    setApplyTarget(row);
  };

  const handleApply = async () => {
    if (!applyTarget) return;
    setApplying(true);
    try {
      const result = await callFunction<SfActionResult>('applySfExpress', {
        data: { sourceOrderId: applyTarget.order._id },
      });
      if (!result.success) throw new Error(result.errMsg || '顺丰下单失败');
      if (result.outboundSync?.action === 'conflict') {
        MessagePlugin.warning(
          `顺丰下单成功，运单号：${result.waybillNo || '-'}；但待出库记录已有其他单号 ${result.outboundSync.existingTrackingNumber || '-'}，请人工核对`
        );
      } else {
        MessagePlugin.success(`顺丰下单成功，运单号：${result.waybillNo || '-'}`);
      }
      setApplyTarget(null);
      await reloadCurrentPage();
    } catch (error) {
      MessagePlugin.error(error instanceof Error ? error.message : String(error));
      await reloadCurrentPage();
    } finally {
      setApplying(false);
    }
  };

  const handleOpenBatchApply = () => {
    if (selectedBatchCount < 2) {
      MessagePlugin.warning('请至少勾选 2 条可生成或打印的订单');
      return;
    }
    if (!canPrintWaybill) {
      MessagePlugin.warning('当前角色没有顺丰面单打印权限');
      return;
    }
    if (selectedApplyRows.length === 0) {
      if (!prepareBatchPdfWindows(selectedPrintRows)) return;
      setSelectedRows({});
      setBatchPrintAutoStart(true);
      setBatchPrintTargets([...selectedPrintRows]);
      return;
    }
    if (!sfEnv) {
      MessagePlugin.error('无法确认当前顺丰环境');
      return;
    }
    if (dataModelVersion !== 2) {
      MessagePlugin.error('顺丰独立订单模型尚未启用');
      return;
    }
    const invalidRow = selectedApplyRows.find(row => getMissingFields(row.order).length > 0);
    if (invalidRow) {
      MessagePlugin.warning(
        `${getOrderLabel(invalidRow.order)} 请先补全：${getMissingFields(invalidRow.order).join('、')}`
      );
      return;
    }
    setBatchApplyTargets([...selectedApplyRows]);
    setBatchExistingPrintTargets([...selectedPrintRows]);
    setBatchApplyProgress(0);
    setBatchApplyResults([]);
    setBatchApplyVisible(true);
  };

  const closeBatchApply = () => {
    if (batchApplying) return;
    setBatchApplyVisible(false);
    setBatchApplyTargets([]);
    setBatchExistingPrintTargets([]);
    setBatchApplyProgress(0);
    setBatchApplyingOrderId('');
    setBatchApplyResults([]);
  };

  const handleBatchApply = async () => {
    if (!batchApplyTargets.length || batchApplying) return;
    const pendingPrintTargets = [...batchExistingPrintTargets, ...batchApplyTargets];
    if (!prepareBatchPdfWindows(pendingPrintTargets)) return;
    setBatchApplying(true);
    setBatchApplyProgress(0);
    setBatchApplyingOrderId('');
    setBatchApplyResults([]);

    const results = new Array<SfBatchApplyResult>(batchApplyTargets.length);
    try {
      for (let index = 0; index < batchApplyTargets.length; index += 1) {
        const row = batchApplyTargets[index];
        const order = row.order;
        setBatchApplyingOrderId(order._id);
        try {
          const result = await callFunction<SfActionResult>('applySfExpress', {
            data: { sourceOrderId: order._id },
          });
          results[index] = {
            ...result,
            sourceOrderId: order._id,
            orderLabel: getOrderLabel(order),
          };
        } catch (error) {
          results[index] = {
            success: false,
            sourceOrderId: order._id,
            orderLabel: getOrderLabel(order),
            errMsg: error instanceof Error ? error.message : String(error),
          };
        } finally {
          setBatchApplyProgress(index + 1);
          setBatchApplyResults(results.filter((result): result is SfBatchApplyResult => !!result));
        }
      }
      setBatchApplyingOrderId('');

      const succeeded = results.filter(result => result.success);
      const failed = results.filter(result => !result.success);
      const conflicts = succeeded.filter(result => result.outboundSync?.action === 'conflict');
      const resultByOrderId = new Map(results.map(result => [result.sourceOrderId, result]));
      const newlyPrintableRows = batchApplyTargets
        .map(row => createAppliedPrintRow(row, resultByOrderId.get(row.order._id)!))
        .filter((row): row is TableRow => !!row);
      const printTargets = [...batchExistingPrintTargets, ...newlyPrintableRows];
      const printableOrderIds = new Set(printTargets.map(row => row.order._id));
      Object.entries(preparedPdfWindowsRef.current).forEach(([orderId, printWindow]) => {
        if (!printableOrderIds.has(orderId)) {
          printWindow.close();
          delete preparedPdfWindowsRef.current[orderId];
        }
      });
      setSelectedRows({});

      if (failed.length > 0) {
        MessagePlugin.warning(`批量申请完成：成功 ${succeeded.length} 条，失败 ${failed.length} 条`);
      } else if (conflicts.length > 0) {
        MessagePlugin.warning(`已生成 ${succeeded.length} 个运单，其中 ${conflicts.length} 条出库单号存在冲突`);
      } else {
        MessagePlugin.success(`已成功生成 ${succeeded.length} 个顺丰运单号`);
      }
      await reloadCurrentPage();
      if (printTargets.length > 0) {
        setBatchApplyVisible(false);
        setBatchApplyTargets([]);
        setBatchExistingPrintTargets([]);
        setBatchApplyProgress(0);
        setBatchApplyResults([]);
        setBatchPrintAutoStart(true);
        setBatchPrintTargets(printTargets);
      }
    } finally {
      setBatchApplyingOrderId('');
      setBatchApplying(false);
    }
  };

  const handleQuery = async (row: TableRow) => {
    if (!row.currentSfOrder || queryingId) return;
    setQueryingId(row._id);
    try {
      const result = await callFunction<SfActionResult>('querySfOrderResult', {
        data: { sfExpressOrderId: row.currentSfOrder._id },
      });
      if (!result.success) throw new Error(result.errMsg || '查询顺丰订单失败');
      if (result.outboundSync?.action === 'conflict') {
        MessagePlugin.warning(
          `顺丰订单已更新，运单号：${result.waybillNo || '-'}；但待出库记录已有其他单号 ${result.outboundSync.existingTrackingNumber || '-'}，请人工核对`
        );
      } else {
        MessagePlugin.success(`顺丰订单已更新，运单号：${result.waybillNo || '-'}`);
      }
      await reloadCurrentPage();
    } catch (error) {
      MessagePlugin.error(error instanceof Error ? error.message : String(error));
      await reloadCurrentPage();
    } finally {
      setQueryingId('');
    }
  };

  const handleCancel = async () => {
    if (!cancelTarget?.currentSfOrder) return;
    setCancelling(true);
    try {
      const result = await callFunction<SfActionResult>('cancelSfExpress', {
        data: { sfExpressOrderId: cancelTarget.currentSfOrder._id },
      });
      if (!result.success) throw new Error(result.errMsg || '取消顺丰订单失败');
      MessagePlugin.success('顺丰发货已取消');
      setCancelTarget(null);
      await reloadCurrentPage();
    } catch (error) {
      MessagePlugin.error(error instanceof Error ? error.message : String(error));
    } finally {
      setCancelling(false);
    }
  };

  const handleOpenReuse = async (row: TableRow) => {
    if (!canReuseWaybill) {
      MessagePlugin.warning('当前角色没有复用顺丰运单的权限');
      return;
    }
    if (!row.order.outboundRecordId) {
      MessagePlugin.warning('请先为该订单生成待出库单');
      return;
    }
    setReuseTarget(row);
    setReuseCandidates([]);
    setReuseLoading(true);
    try {
      const result = await callFunction<ShipmentActionResult>('manageSfShipment', {
        data: { action: 'listReusable', sourceOrderId: row.order._id },
      });
      if (!result.success) throw new Error(result.errMsg || '查询可复用运单失败');
      setReuseCandidates(result.data || []);
      if (!result.data?.length) {
        MessagePlugin.warning('没有找到已开放追加且收件信息完全一致的顺丰包裹');
      }
    } catch (error) {
      setReuseTarget(null);
      MessagePlugin.error(error instanceof Error ? error.message : String(error));
    } finally {
      setReuseLoading(false);
    }
  };

  const handleAttachShipment = async (candidate: ReusableShipmentCandidate) => {
    if (!reuseTarget || attachingShipmentId) return;
    setAttachingShipmentId(candidate._id);
    try {
      const result = await callFunction<ShipmentActionResult>('manageSfShipment', {
        data: {
          action: 'attach',
          sourceOrderId: reuseTarget.order._id,
          sfExpressOrderId: candidate._id,
          shipmentVersion: candidate.shipmentVersion,
          requestId: createShipmentRequestId(),
        },
      });
      if (!result.success) throw new Error(result.errMsg || '复用顺丰运单失败');
      MessagePlugin.success(
        `订单已关联顺丰运单 ${result.waybillNo || candidate.waybillNo}，请完成新增出库单拍照`
      );
      setReuseTarget(null);
      setReuseCandidates([]);
      await reloadCurrentPage();
    } catch (error) {
      MessagePlugin.error(error instanceof Error ? error.message : String(error));
      if (reuseTarget) await handleOpenReuse(reuseTarget);
    } finally {
      setAttachingShipmentId('');
    }
  };

  const handleShipmentAction = async () => {
    if (!shipmentConfirm) return;
    const { row, action } = shipmentConfirm;
    const sfOrder = row.currentSfOrder;
    if (!sfOrder) return;
    setShipmentActionLoading(true);
    try {
      const result = await callFunction<ShipmentActionResult>('manageSfShipment', {
        data: {
          action,
          sfExpressOrderId: sfOrder._id,
          ...(action === 'detach'
            ? { sourceOrderId: row.order._id, requestId: createShipmentRequestId() }
            : {}),
        },
      });
      if (!result.success) throw new Error(result.errMsg || '包裹操作失败');
      const message = action === 'enableReuse'
        ? '该顺丰包裹已开放一次订单追加'
        : action === 'disableReuse'
          ? '已关闭该顺丰包裹的订单追加'
          : action === 'detach'
            ? '已解除该订单的共享运单，请重新安排物流'
            : '已确认包裹交接顺丰，后续不能再追加订单';
      MessagePlugin.success(message);
      setShipmentConfirm(null);
      await reloadCurrentPage();
    } catch (error) {
      MessagePlugin.error(error instanceof Error ? error.message : String(error));
    } finally {
      setShipmentActionLoading(false);
    }
  };

  const handlePdfPrint = async (
    row: SfExpressWorkbenchRow,
    preparedWindow?: Window | null,
  ): Promise<boolean> => {
    if (!row.currentSfOrder || printingId) {
      preparedWindow?.close();
      return false;
    }
    if (row.currentSfOrder.sourceOrderId !== row.order._id) {
      preparedWindow?.close();
      MessagePlugin.warning('子订单不单独打印面单，请在主顺丰单上打印');
      return false;
    }
    setPrintingId(row.order._id);
    try {
      const result = await printSfPdf(async () => {
        const response = await callFunction<SfPrintResult>('printSfWaybill', {
          data: { sfExpressOrderId: row.currentSfOrder!._id },
        });
        if (!response.success || !response.pdfBase64) throw new Error(response.errMsg || '顺丰未返回面单 PDF');
        return response;
      }, preparedWindow);
      if (!preparedWindow) {
        MessagePlugin.success(`丰密面单已生成：${result.waybillNo || row.currentSfOrder.waybillNo}`);
        await reloadCurrentPage();
      }
      return true;
    } catch (error) {
      MessagePlugin.error('丰密面单打印失败：' + (error instanceof Error ? error.message : String(error)));
      return false;
    } finally {
      setPrintingId('');
    }
  };

  const handlePluginPrinted = () => {
    void reloadCurrentPage();
  };

  const columns = [
    {
      colKey: 'row-select',
      type: 'multiple' as const,
      width: 46,
      checkProps: ({ row }: { row: TableRow }) => ({
        disabled: loading || checkingSelection || batchApplying || merging || !canMergeOrder(row),
        title: !canMergeOrder(row)
          ? '仅未生成过快递单号、未打印的顺丰订单可以勾选'
          : '',
      }),
    },
    { colKey: 'serialNumber', title: '订单 / 网店单号', width: 170, cell: ({ row }: { row: TableRow }) => (
      <div className="tabular-nums">#{row.order.serialNumber}
        <p className="break-all text-xs text-muted">{row.order.onlineOrderNumber || '—'}</p></div>) },
    { colKey: 'consignee', title: '收件人 / 电话', width: 136, cell: ({ row }: { row: TableRow }) => (
      <div className="break-all">{row.order.consignee || '—'}
        <p className="text-xs tabular-nums text-muted">{row.order.consigneePhone || '—'}</p></div>) },
    { colKey: 'products', title: '货品', width: 190, ellipsis: true, cell: ({ row }: { row: TableRow }) => getProductSummary(row.order) },
    { colKey: 'salesperson', title: '人员', width: 75, cell: ({ row }: { row: TableRow }) => row.order.salesperson || '-' },
    { colKey: 'shippingFee', title: '付款', width: 95, cell: ({ row }: { row: TableRow }) => getPaymentLabel(row.order.shippingFee) },
    {
      colKey: 'sfStatus',
      title: '顺丰状态',
      width: 150,
      cell: ({ row }: { row: TableRow }) => {
        const meta = STATUS_META[row.sfStatus];
        return (
          <div>
            <StatusPill theme={meta.theme === 'primary' ? 'info' : meta.theme} label={meta.label} />
            {row.otherEnvSummary.map(item => (
              <Tag key={item.env} className="ml-1" theme="warning" variant="light">
                {item.env === 'production' ? '生产' : '沙箱'}有记录
              </Tag>
            ))}
          </div>
        );
      },
    },
    { colKey: 'waybillNo', title: '顺丰运单号', width: 205, cell: ({ row }: { row: TableRow }) => row.currentSfOrder?.waybillNo || (row.order.expressProvider?.toLowerCase() === 'sf' && row.order.trackingNumber) || '-' },
    { colKey: 'sfConfigProfile', title: '运单所属配置', width: 125, cell: ({ row }: { row: TableRow }) => row.currentSfOrder
      ? `${row.currentSfOrder.sfConfigProfile === 'huichuan' ? '汇川' : '鸿城'} / ${row.currentSfOrder.env === 'production' ? '生产' : '沙箱'}` : '-' },
    {
      colKey: 'shipment',
      title: '包裹关联',
      width: 225,
      cell: ({ row }: { row: TableRow }) => {
        const shipment = row.currentSfOrder;
        if (!shipment) return '-';
        const meta = SHIPMENT_STATUS_META[shipment.shipmentStatus];
        const isSharedShipment = shipment.linkedOrderIds.length > 1;
        const isPrimaryOrder = shipment.sourceOrderId === row.order._id;
        const masterShipmentLabel = shipment.sourceOnlineOrderNumber
          || (shipment.sourceSerialNumber ? `序号 ${shipment.sourceSerialNumber}` : '主顺丰单');
        return (
          <div className="text-xs text-gray-500">
            <StatusPill theme={meta.theme === 'primary' ? 'info' : meta.theme} label={meta.label} />
            {shipment.reuseEnabled && (
              <Tag className="ml-1" theme="success" variant="light">可追加</Tag>
            )}
            <div className="mt-1">
              {shipment.linkedOrderIds.length} 张订单 / {shipment.linkedOutboundIds.length} 张出库单
            </div>
            {isSharedShipment && (
              isPrimaryOrder ? (
                <div className="mt-1 text-primary">主顺丰单：当前订单</div>
              ) : (
                <button
                  type="button"
                  className="mt-1 inline-flex max-w-full items-center gap-1 truncate text-left text-primary hover:underline"
                  title={`点击查看主顺丰单：${masterShipmentLabel}`}
                  onClick={() => handleOpenMasterShipment(shipment)}
                >
                  <Link2 size={12} className="flex-shrink-0" />
                  <span className="truncate">主顺丰单：{masterShipmentLabel}</span>
                </button>
              )
            )}
            {shipment.isLegacyShipment && (
              <div className="mt-1 text-muted" title="历史顺丰记录默认禁止追加订单">
                默认不可追加
              </div>
            )}
          </div>
        );
      },
    },
    {
      colKey: 'records',
      title: '记录',
      width: 155,
      cell: ({ row }: { row: TableRow }) => (
        <div className="text-xs text-gray-500">
          {!row.currentSfOrder ? '—' : row.currentSfOrder.sourceOrderId === row.order._id ? (
            <div>导出 {row.exportSummary.count} 次 / 打印 {row.currentSfOrder?.printCount || 0} 次</div>
          ) : (
            <div>面单：由主顺丰单打印</div>
          )}
          {row.currentSfOrder?.errorMessage && (
            <div className="mt-1 truncate text-rose-600" title={row.currentSfOrder.errorMessage}>
              {row.currentSfOrder.errorMessage}
            </div>
          )}
        </div>
      ),
    },
    {
      colKey: 'actions',
      title: '操作',
      width: 210,
      fixed: 'right' as const,
      cell: ({ row }: { row: TableRow }) => {
        const canApply = ['not_created', 'cancelled'].includes(row.sfStatus);
        const canRetry = row.sfStatus === 'failed' && row.currentSfOrder?.sourceOrderId === row.order._id;
        const canQuery = ['applying', 'failed', 'applied'].includes(row.sfStatus) && !!row.currentSfOrder;
        const isPrimaryShipmentOrder = row.currentSfOrder?.sourceOrderId === row.order._id;
        const canPrint = row.sfStatus === 'applied'
          && !!row.currentSfOrder?.waybillNo
          && isPrimaryShipmentOrder;
        const canManageShipment = row.sfStatus === 'applied'
          && !!row.currentSfOrder
          && !row.currentSfOrder.isLegacyShipment
          && ['packing', 'sealed'].includes(row.currentSfOrder.shipmentStatus);
        const canManageReuse = canManageShipment && isPrimaryShipmentOrder;
        const canDetachShipment = canManageShipment
          && !isPrimaryShipmentOrder
          && row.order.sharedWaybill === true;
        const canOpenMasterOrder = !!row.currentSfOrder
          && !isPrimaryShipmentOrder
          && row.currentSfOrder.linkedOrderIds.length > 1
          && !!row.currentSfOrder.sourceOrderId;
        const needsHandoverConfirmation = canManageShipment
          && (
            !!row.currentSfOrder?.reuseEnabledAt
            || (row.currentSfOrder?.linkedOrderIds.length || 0) > 1
          );
        const canCancel = row.sfStatus === 'applied'
          && (row.currentSfOrder?.linkedOrderIds.length || 0) <= 1;
        const more = [
          ...(canManageReuse && (row.currentSfOrder?.printCount || row.currentSfOrder?.lastPrintTime)
            ? [{ content: '追加订单', value: 'append', disabled: !canReuseWaybill, onClick: () => setAppendTarget(row) }] : []),
          ...(canManageReuse ? [{ content: row.currentSfOrder?.reuseEnabled ? '关闭追加' : '开放追加', value: 'reuse',
            onClick: () => setShipmentConfirm({ row, action: row.currentSfOrder?.reuseEnabled ? 'disableReuse' : 'enableReuse' }) }] : []),
          ...(needsHandoverConfirmation && isPrimaryShipmentOrder ? [{ content: '确认交接', value: 'handover',
            onClick: () => setShipmentConfirm({ row, action: 'confirmHandover' }) }] : []),
          ...(canDetachShipment ? [{ content: '解除共享', value: 'detach', theme: 'error' as const,
            onClick: () => setShipmentConfirm({ row, action: 'detach' }) }] : []),
          ...(canCancel ? [{ content: '取消运单', value: 'cancel', theme: 'error' as const, onClick: () => setCancelTarget(row) }] : []),
        ];
        return (
          <div className="flex flex-wrap items-center gap-1">
            {(canApply || canRetry) && (
              <Button
                size="small"
                theme="primary"
                icon={<Truck size={14} />}
                disabled={applying || batchApplying || dataModelVersion !== 2}
                onClick={() => handleOpenApply(row)}
              >
                {canRetry ? '重试' : row.sfStatus === 'cancelled' ? '重新生成' : '生成顺丰单'}
              </Button>
            )}
            {canApply && (
              <Button
                size="small"
                variant="outline"
                icon={<Link2 size={14} />}
                disabled={!canReuseWaybill || !row.order.outboundRecordId}
                title={!row.order.outboundRecordId ? '请先生成待出库单' : ''}
                onClick={() => handleOpenReuse(row)}
              >
                复用运单
              </Button>
            )}
            {canQuery && (
              <Button
                size="small"
                variant="outline"
                loading={queryingId === row._id}
                disabled={!!queryingId && queryingId !== row._id}
                onClick={() => handleQuery(row)}
              >
                查询
              </Button>
            )}
            {canPrint && (
              <Button
                size="small"
                theme="primary"
                icon={<Printer size={14} />}
                disabled={!canPrintWaybill || !!printingId}
                title={!canPrintWaybill ? '当前角色没有顺丰面单打印权限' : ''}
                onClick={() => setPrintTarget(row)}
              >
                打印
              </Button>
            )}
            {canOpenMasterOrder && row.currentSfOrder && (
              <Button
                size="small"
                theme="primary"
                variant="outline"
                icon={<Link2 size={14} />}
                title={`查看主顺丰单：${row.currentSfOrder.sourceOnlineOrderNumber || `序号 ${row.currentSfOrder.sourceSerialNumber}`}`}
                onClick={() => handleOpenMasterShipment(row.currentSfOrder!)}
              >
                主顺丰单
              </Button>
            )}
            {more.length > 0 && <Dropdown trigger="click" options={more}>
              <Button size="small" variant="text" theme="primary">更多</Button>
            </Dropdown>}
          </div>
        );
      },
    },
  ];

  return (
    <div className="min-w-0 space-y-4 tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          {!embedded && <h1 className="flex items-center gap-2 text-2xl font-semibold text-gray-800">
            <Truck size={24} />顺丰快递
          </h1>}
          <p className="mt-1 text-gray-500">勾选 2–20 条未出单、未打印的顺丰订单可合并出单；已打印面单可在操作栏追加订单。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Tag theme={sfEnv === 'production' ? 'danger' : sfEnv === 'sandbox' ? 'success' : 'warning'} variant="light">
            新下单配置：{sfProfile === 'huichuan' ? '汇川' : '鸿城'} / {sfEnv === 'production' ? '生产环境' : sfEnv === 'sandbox' ? '沙箱测试' : '读取中'}
          </Tag>
          {cutoverDate && <Tag variant="light">V2 切换日：{cutoverDate}</Tag>}
          {dataModelVersion !== 2 && <Tag theme="warning" variant="light">V2 尚未启用</Tag>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button theme="primary" icon={<Link2 size={16} />}
            disabled={checkingSelection || loading || !canPrintWaybill || !canReuseWaybill || Object.keys(selectedRows).length < 2
              || Object.keys(selectedRows).length > 20 || merging || batchApplying || applying || dataModelVersion !== 2}
            onClick={() => void verifySelection(() => { setMergeTargets(Object.values(selectedRows)); setMergeRecipientId(''); })}>
            合并出单（{Object.keys(selectedRows).length}）
          </Button>
          <Button
            theme="primary"
            icon={<Printer size={16} />}
            disabled={
              !canPrintWaybill
              || checkingSelection || loading || merging || selectedBatchCount < 2
              || applying
              || batchApplying
              || (selectedApplyRows.length > 0 && dataModelVersion !== 2)
            }
            title={!canPrintWaybill ? '当前角色没有顺丰面单打印权限' : ''}
            onClick={() => void verifySelection(handleOpenBatchApply)}
          >
            逐单生成并打印（{selectedBatchCount}）
          </Button>
        </div>
      </div>

      {Object.keys(selectedRows).length > 0 && <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
        {checkingSelection && <span role="status">正在核对订单…</span>}
        <span>已选 {Object.keys(selectedRows).length} 条，可逐单生成 {selectedBatchCount} 条</span>
        <Button size="small" variant="text" disabled={checkingSelection || merging || batchApplying} onClick={() => { selectedCursors.current.clear(); setSelectedRows({}); }}>清空选择</Button>
        {Object.values(selectedRows).filter(row => !canBatchApply(row)).map(row =>
          <span key={row._id} className="text-amber-800">#{row.order.serialNumber} 缺少{getMissingFields(row.order).join('、')}</span>)}
      </div>}
      <Dialog className="order-form-dialog" header={`合并出单 · ${mergeTargets.length} 条订单 / 1 张面单`}
        visible={mergeTargets.length > 0} width="880px"
        onClose={() => !merging && setMergeTargets([])} onConfirm={handleMerge}
        confirmBtn={{ content: '确认合并并打印', loading: merging, disabled: !mergeRecipientId }}
        cancelBtn={{ content: '取消', disabled: merging }}>
        <div className="space-y-4 text-sm">
          <p className="rounded-lg bg-blue-50 p-3 text-blue-700">
            请选择一条订单的收件人、电话、地址及收费方式，作为整个包裹的快递信息。各订单原始资料保留不变，所有订单共用一个单号，仅打印一张面单。
          </p>
          <p>新申请配置：{sfProfile === 'huichuan' ? '汇川' : '鸿城'} / {sfEnv === 'production' ? '生产环境（将生成真实运单）' : '沙箱测试'}。所选订单对应人员的寄件配置也将用于本次出单。</p>
          <div className="max-h-[50vh] space-y-2 overflow-auto">
            {mergeTargets.map(row => {
              const missing = getMissingFields(row.order).filter(field => field !== '货品');
              return <label key={row._id} className={`flex cursor-pointer gap-3 rounded-lg border p-3 ${mergeRecipientId === row._id ? 'border-blue-500 bg-blue-50' : 'border-gray-200'}`}>
                <input type="radio" name="merge-recipient" aria-label={`使用 ${getOrderLabel(row.order)} 的收件信息`}
                  checked={mergeRecipientId === row._id} disabled={merging || missing.length > 0}
                  onChange={() => setMergeRecipientId(row._id)} />
                <div className="min-w-0 space-y-1">
                  <div className="font-medium">{getOrderLabel(row.order)}</div>
                  <div>{row.order.consignee || '未填写姓名'} · {row.order.consigneePhone || '未填写电话'} · {getPaymentLabel(row.order.shippingFee)}</div>
                  <div className="break-words">{row.order.consigneeAddress || '未填写地址'}</div>
                  <div className="text-gray-500">{getProductSummary(row.order)}</div>
                  {missing.length > 0 && <div className="text-rose-600">缺少：{missing.join('、')}，不可作为收件信息</div>}
                </div>
              </label>;
            })}
          </div>
        </div>
      </Dialog>

      <SfAppendOrdersDialog target={appendTarget} onClose={() => setAppendTarget(null)}
        onSuccess={() => { setAppendTarget(null); setSelectedRows({}); void reloadCurrentPage(); }} />

      <FilterCard>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(10rem,1fr)_minmax(7rem,0.7fr)_minmax(12rem,1.3fr)_minmax(13rem,1.4fr)]">
          <input
            type="date"
            aria-label="订单日期"
            className="order-filter-date-input h-9 min-w-0 rounded-lg border border-gray-300 px-3 text-sm"
            disabled={!!filters.waybillNo?.trim()}
            value={filters.waybillNo?.trim() ? '' : filters.date}
            onChange={event => setFilters(previous => ({ ...previous, date: event.target.value }))}
          />
          <Input placeholder="序号" type="number" value={filters.serialNumber || ''} onChange={value => setFilters(previous => ({ ...previous, serialNumber: value as string }))} />
          <Input placeholder="网店订单号" value={filters.onlineOrderNumber || ''} onChange={value => setFilters(previous => ({ ...previous, onlineOrderNumber: value as string }))} />
          <Input aria-label="快递单号" placeholder="完整快递单号（跨日期查询）" clearable value={filters.waybillNo || ''}
            onChange={value => setFilters(previous => ({ ...previous, waybillNo: value }))}
            onEnter={handleSearch} />
          <Input placeholder="收件人" value={filters.consignee || ''} onChange={value => setFilters(previous => ({ ...previous, consignee: value as string }))} />
          <Select placeholder="人员" clearable value={filters.salesperson || ''} options={salespersonOptions} onChange={value => setFilters(previous => ({ ...previous, salesperson: value as string }))} />
          <Select placeholder="顺丰付款" clearable value={filters.shippingFee || ''} options={[
            { label: '全部付款方式', value: '' },
            { label: '寄付月结', value: 'prepaid' },
            { label: '收方付', value: 'cod' },
            { label: '自提', value: 'pickup' },
          ]} onChange={value => setFilters(previous => ({ ...previous, shippingFee: value as string }))} />
          <div className="flex gap-2">
            <Button theme="primary" icon={<Search size={16} />} onClick={handleSearch}>查询</Button>
            <Button variant="outline" icon={<RotateCcw size={16} />} onClick={handleReset}>重置</Button>
          </div>
        </div>
      </FilterCard>

      <DataTableCard pagination={<>
        <Button size="small" variant="outline" disabled={pageIndex === 0 || loading} onClick={handlePrevPage}>上一页</Button>
        <span className="text-sm text-muted">第 {pageIndex + 1} 页，每页 {PAGE_SIZE} 条</span>
        <Button size="small" variant="outline" disabled={!hasMore || loading} onClick={handleNextPage}>下一页</Button>
      </>}>
        <Table data={rows} columns={columns} size="small" loading={loading} rowKey="_id" tableLayout="fixed"
          selectedRowKeys={Object.keys(selectedRows)} onSelectChange={handleSelectionChange} hover stripe />
      </DataTableCard>

      <Dialog
        header={applyTarget?.sfStatus === 'failed' ? '确认重试顺丰下单' : applyTarget?.sfStatus === 'cancelled' ? '确认重新生成顺丰单' : '确认生成顺丰单'}
        visible={!!applyTarget}
        onClose={() => !applying && setApplyTarget(null)}
        onConfirm={handleApply}
        confirmBtn={{ content: '确认下单', loading: applying }}
        cancelBtn={{ content: '取消', disabled: applying }}
      >
        {applyTarget && (
          <div className="space-y-3 text-sm">
            <div className={`rounded-lg border px-3 py-2 ${sfEnv === 'production' ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`}>
              本次新申请使用 {sfProfile === 'huichuan' ? '汇川' : '鸿城'} / <strong>{sfEnv === 'production' ? '生产环境（将生成真实运单）' : '沙箱测试环境'}</strong>。
            </div>
            <div>订单：{applyTarget.order.onlineOrderNumber || `序号 ${applyTarget.order.serialNumber}`}</div>
            <div>收件人：{applyTarget.order.consignee}，{applyTarget.order.consigneePhone}</div>
            <div>付款方式：{getPaymentLabel(applyTarget.order.shippingFee)}</div>
            <div>货品：{getProductSummary(applyTarget.order)}</div>
          </div>
        )}
      </Dialog>

      <Dialog
        header={batchApplyResults.length > 0 ? '批量生成结果' : '确认批量生成并打印'}
        visible={batchApplyVisible}
        width="760px"
        onClose={closeBatchApply}
        onConfirm={batchApplyResults.length > 0 ? closeBatchApply : handleBatchApply}
        confirmBtn={{
          content: batchApplyResults.length > 0 ? '关闭' : `生成并继续打印（${batchApplyTargets.length + batchExistingPrintTargets.length}）`,
          loading: batchApplying,
        }}
        cancelBtn={{
          content: '取消',
          disabled: batchApplying,
          style: batchApplyResults.length > 0 ? { display: 'none' } : undefined,
        }}
      >
        <div className="space-y-4 text-sm">
          <div className={`rounded-lg border px-3 py-2 ${sfEnv === 'production' ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`}>
            本次新申请使用 {sfProfile === 'huichuan' ? '汇川' : '鸿城'} / <strong>{sfEnv === 'production' ? '生产环境（将生成真实运单）' : '沙箱测试环境'}</strong>
            为 {batchApplyTargets.length} 条订单申请单号，随后连续打印共 {batchApplyTargets.length + batchExistingPrintTargets.length} 张面单。
            系统将按勾选顺序逐条处理，生成失败的订单会跳过打印。
          </div>
          {batchApplying && (
            <div className="space-y-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-3 text-blue-700">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <LoaderCircle className="shrink-0 animate-spin" size={16} />
                  <span className="truncate">
                    正在处理：{getOrderLabel(
                      (batchApplyTargets.find(row => row.order._id === batchApplyingOrderId)
                        || batchApplyTargets[Math.min(batchApplyProgress, batchApplyTargets.length - 1)]).order
                    )}
                  </span>
                </div>
                <span className="shrink-0 font-medium">
                  {batchApplyProgress} / {batchApplyTargets.length}
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded bg-blue-100">
                <div
                  className="h-full rounded bg-blue-500 transition-[width] duration-300 ease-out"
                  style={{
                    width: `${batchApplyTargets.length
                      ? Math.round((batchApplyProgress / batchApplyTargets.length) * 100)
                      : 0}%`,
                  }}
                />
              </div>
            </div>
          )}
          <div className="max-h-[48vh] space-y-2 overflow-auto pr-1">
            {batchApplyTargets.map(row => {
              const order = row.order;
              const result = batchApplyResults.find(item => item.sourceOrderId === order._id);
              const isApplying = batchApplying && batchApplyingOrderId === order._id;
              return (
                <div
                  key={order._id}
                  className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2 transition-colors ${
                    isApplying ? 'border-blue-300 bg-blue-50/70' : 'border-gray-200'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-medium text-gray-800">
                      {result?.orderLabel || getOrderLabel(order)}
                    </div>
                    <div className="mt-1 truncate text-xs text-gray-500">
                      {order.consignee || '-'}，{order.consigneePhone || '-'}
                    </div>
                    {result && !result.success && (
                      <div className="mt-1 text-xs text-rose-600">{result.errMsg || '申请失败'}</div>
                    )}
                    {result?.outboundSync?.action === 'conflict' && (
                      <div className="mt-1 text-xs text-amber-600">
                        待出库记录已有单号 {result.outboundSync.existingTrackingNumber || '-'}，请人工核对
                      </div>
                    )}
                  </div>
                  {isApplying ? (
                    <Tag theme="warning" variant="light">
                      <span className="inline-flex items-center gap-1">
                        <LoaderCircle className="animate-spin" size={13} />申请中
                      </span>
                    </Tag>
                  ) : result ? (
                    <div className="shrink-0 text-right">
                      <Tag theme={result.success ? 'success' : 'danger'} variant="light">
                        {result.success ? '成功' : '失败'}
                      </Tag>
                      {result.success && <div className="mt-1 text-xs text-gray-600">{result.waybillNo || '-'}</div>}
                    </div>
                  ) : (
                    <Tag theme="default" variant="light">待申请</Tag>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </Dialog>

      <SfPrintDialog
        record={printTarget}
        batchRecords={batchPrintTargets}
        autoStartBatch={batchPrintAutoStart}
        preparedPdfWindows={batchPrintTargets.map(row => preparedPdfWindowsRef.current[row.order._id] || null)}
        onClose={() => {
          setPrintTarget(null);
          setBatchPrintTargets([]);
          setBatchPrintAutoStart(false);
          preparedPdfWindowsRef.current = {};
        }}
        onPdfPrint={handlePdfPrint}
        onPluginPrinted={handlePluginPrinted}
      />

      <Dialog
        header="确认取消顺丰单"
        visible={!!cancelTarget}
        onClose={() => !cancelling && setCancelTarget(null)}
        onConfirm={handleCancel}
        confirmBtn={{ content: '确认取消', theme: 'danger', loading: cancelling }}
        cancelBtn={{ content: '暂不取消', disabled: cancelling }}
      >
        <div className="space-y-2 text-sm">
          <p>取消后当前顺丰客户订单号不能再次使用，重新生成时会自动使用下一序号。</p>
          <p className="text-gray-500">订单：{cancelTarget?.order.onlineOrderNumber || `序号 ${cancelTarget?.order.serialNumber || '-'}`}</p>
          <p className="text-gray-500">运单号：{cancelTarget?.currentSfOrder?.waybillNo || '-'}</p>
        </div>
      </Dialog>

      <Dialog
        header="选择需要复用的顺丰运单"
        visible={!!reuseTarget}
        onClose={() => {
          if (attachingShipmentId) return;
          setReuseTarget(null);
          setReuseCandidates([]);
        }}
        width="780px"
        footer={null}
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-700">
            仅显示已由原订单明确“开放追加”，且收件人、电话、地址和付款方式完全一致的包裹。
            关联成功后，新出库单仍需独立完成拍照。
            {reuseTarget?.sfStatus === 'cancelled' && (
              <p className="mt-1">原顺丰单已取消，可以追加到其他有效包裹，不会恢复原运单。</p>
            )}
          </div>
          {reuseTarget && (
            <div className="text-sm text-gray-600">
              目标订单：{reuseTarget.order.onlineOrderNumber || `序号 ${reuseTarget.order.serialNumber}`}
              <span className="ml-3">收件人：{reuseTarget.order.consignee}</span>
            </div>
          )}
          {reuseLoading ? (
            <div className="py-8 text-center text-muted">正在查询可复用顺丰包裹...</div>
          ) : reuseCandidates.length === 0 ? (
            <div className="py-8 text-center text-muted">
              暂无可复用包裹，请先在原顺丰订单上点击“开放追加”
            </div>
          ) : (
            <div className="max-h-[52vh] space-y-3 overflow-auto pr-1">
              {reuseCandidates.map(candidate => (
                <div key={candidate._id} className="rounded-lg border border-gray-200 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="font-medium text-gray-900">顺丰运单：{candidate.waybillNo}</div>
                      <div className="mt-1 text-sm text-gray-500">
                        原订单：{candidate.sourceOnlineOrderNumber || `序号 ${candidate.sourceSerialNumber}`}
                        <span className="ml-3">人员：{candidate.salesperson || '-'}</span>
                      </div>
                    </div>
                    <Button
                      theme="primary"
                      icon={<Link2 size={14} />}
                      loading={attachingShipmentId === candidate._id}
                      disabled={!!attachingShipmentId && attachingShipmentId !== candidate._id}
                      onClick={() => handleAttachShipment(candidate)}
                    >
                      使用此运单
                    </Button>
                  </div>
                  <div className="mt-3 grid grid-cols-1 gap-2 text-sm text-gray-600 sm:grid-cols-2">
                    <div>收件人：{candidate.consignee}，{candidate.consigneePhone}</div>
                    <div>付款方式：{getPaymentLabel(candidate.shippingFee)}</div>
                    <div className="sm:col-span-2">地址：{candidate.consigneeAddress}</div>
                    <div>已关联：{candidate.linkedOrderCount} 张订单</div>
                    <div>出库单：{candidate.linkedOutboundCount} 张</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Dialog>

      <Dialog
        header={shipmentConfirm?.action === 'confirmHandover'
          ? '确认包裹已交顺丰'
          : shipmentConfirm?.action === 'detach'
            ? '解除共享顺丰运单'
          : shipmentConfirm?.action === 'disableReuse'
            ? '关闭订单追加'
            : '开放订单追加'}
        visible={!!shipmentConfirm}
        onClose={() => !shipmentActionLoading && setShipmentConfirm(null)}
        onConfirm={handleShipmentAction}
        confirmBtn={{
          content: shipmentConfirm?.action === 'confirmHandover' ? '确认交接' : '确认',
          theme: ['confirmHandover', 'detach'].includes(shipmentConfirm?.action || '') ? 'danger' : 'primary',
          loading: shipmentActionLoading,
        }}
        cancelBtn={{ content: '取消', disabled: shipmentActionLoading }}
      >
        <div className="space-y-2 text-sm">
          <p>
            {shipmentConfirm?.action === 'confirmHandover'
              ? '系统会检查全部关联出库单均已完成。确认后该运单永久禁止追加订单。'
              : shipmentConfirm?.action === 'detach'
                ? '仅尚未完成拍照出库的追加订单可以解除。解除后订单和出库单的物流单号将被清空。'
              : shipmentConfirm?.action === 'disableReuse'
                ? '关闭后，新订单将无法再选择此顺丰运单。'
                : '开放后，无需先完成现有出库单拍照；仅收件信息和付款方式完全一致的订单可以选择此运单。'}
          </p>
          <p className="text-gray-500">
            运单号：{shipmentConfirm?.row.currentSfOrder?.waybillNo || '-'}
          </p>
        </div>
      </Dialog>

    </div>
  );
}
