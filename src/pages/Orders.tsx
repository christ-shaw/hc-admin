import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Table, Button, Input, Select, Tag, Dialog, Drawer, Dropdown, MessagePlugin, Textarea, Switch } from 'tdesign-react';
import type { DropdownOption } from 'tdesign-react';
import { Search, RotateCcw, Upload, Plus, Pencil, Trash2, Minus, X, ChevronRight, ChevronLeft, FileDown, Check } from 'lucide-react';
import { OrderRecord, OrderFilters, InboundRecord, OutboundRecord, PhoneBrand, PhoneModelItem, ProductItem, OrderDiscount, TransferProductItem, OrderAttachment, PaymentSplit, dictToOptions, getDictLabel } from '../types';
import { StatusPill } from '../components/ui/StatusPill';
import { PageHeader } from '../components/ui/PageHeader';
import { DataTableCard, FilterCard } from '../components/ui/TableCards';
import { WizardLayout, FieldError, type FieldIssue } from '../components/orders/WizardLayout';
import { CopyableText } from '../components/ui/CopyableText';
import { groupedColumns, useOrderView, OrderSplit } from '../components/orders/OrderWorkspace';
import { getImportOutcome, type ImportOutcome } from '../utils/orderImportResult';
import { useOrders } from '../hooks/useOrders';
import { usePhoneModels } from '../hooks/usePhoneModels';
import { formatCents, formatCNY, formatDate, getTotalQuantity } from '../utils/format';
import { parseOrderExcel, exportOrderExcel } from '../utils/orderExcel';
import { amountInCents, sumCents, getOrderPricing, displayOrderAmount, getOrderProducts, getOrderTotalAmount, getOrderTotalQuantity, getOrderPaymentSplits, hasUnreceivedPayment } from '../utils/orderProducts';
import { getBrandLabel, getProductLabel } from '../data/dict';
import {
  parseConsigneeInfo,
  callFunction,
  getCloudFileURLs,
  getCurrentOperatorName,
  getCurrentPermissionUserPayload,
  uploadToCloudStorage,
} from '../lib/cloudbase';
import { PAGE_SIZE } from '../utils/constants';
import { DICT_CODES, useDictionaries } from '../contexts/DictionaryContext';
import { useTabDirty } from '../contexts/TabWorkspaceContext';
import { usePermission } from '../contexts/PermissionContext';
import { cancellationLabel, OrderCancellationDialog } from '../components/OrderCancellationDialog';
import { SaleReturnDialog, canRegisterReturn, orderReturnProgress } from '../components/SaleReturnDialog';
import { CustomerNameField } from '../components/CustomerNameField';
import { useOrderCustomerArchive, type OrderCustomerArchivePlan } from '../hooks/useOrderCustomerArchive';
import { OrderCustomerArchiveOption } from '../components/OrderCustomerArchiveOption';
import { OrderCustomerArchiveRetry } from '../components/OrderCustomerArchiveRetry';

/** ========== 预计算静态 options（模块级常量，避免每次渲染重建） ========== */
const PLACEHOLDER_OPTION = { label: '请选择', value: '' };

/** 平台渠道的 salesChannel key 集合（人人租系列 + 云途/汇租机/租机乐/倬石电子/云界互联/极客矩阵/极速闪租） */
const PLATFORM_CHANNELS = new Set(['aRrz', 'fRrz', 'lRrz', 'jRrz', 'gRrz', 'yuntu', '云途', 'huizuji', 'zujile', '租机乐', 'zhuoshi', 'yunjie', 'jikejuzhen', 'jisushanzu']);

/** 根据 salesChannel key 推算渠道类别 */
function calcChannelCategory(salesChannel: string, labels: Record<string, string> = {}): 'platform' | 'offline' | '' {
  if (!salesChannel) return '';
  return PLATFORM_CHANNELS.has(salesChannel) || [salesChannel, labels[salesChannel] || ''].some(value => value.trim().toLowerCase() === 'r企业租') ? 'platform' : 'offline';
}

/** 订单类型 → 虚拟产品货品名称白名单 */
const ORDER_TYPE_VIRTUAL_PRODUCTS: Partial<Record<string, string[]>> = {
  newBusiness: ['平台租金', '续期租金'],
  postRentalPayment: ['补收差价', '仅退款', '利润差额', '维修费', '快递费'],
  deposit: ['收押金', '退押金', '押金'],
};

/** 订单来源 → 可选订单类型白名单 */
const ORDER_SOURCE_ORDER_TYPE_MAP: Partial<Record<string, string[]>> = {
  new: ['newBusiness'],
  service: ['postRentalShip', 'postRentalReturn', 'postRentalPayment', 'deposit', 'repair'],
};

/** 货品条目默认值 */
const EMPTY_PRODUCT: ProductItem = {
  brand: '',
  productName: '',
  specification: '',
  quantity: 0,
  unitPrice: 0,
  amount: 0,
};

/** 转租赁2货品条目默认值 */
const EMPTY_TRANSFER_PRODUCT: TransferProductItem = {
  brand: '',
  productName: '',
  specification: '',
  paidPeriod: 0,
  paidRent: 0,
};

/** 新增订单表单 — 公共字段 + 货品列表 */
interface OrderFormData {
  createCustomerArchive?: boolean;
  customerSelectionMode?: 'explicit' | 'none';
  serialNumber: number;
  date: string;
  orderSource: string;
  orderAttribute: string;
  orderType: string;
  salesChannel: string;
  salesperson: string;
  channelCategory: string;
  onlineOrderNumber: string;
  customerName: string;
  customerId: string;
  customerAliasId: string;
  recipientProfileId: string;
  trackingNumber: string;
  consignee: string;
  consigneePhone: string;
  consigneeAddress: string;
  shippingFee: string;
  status: string;
  customerRemark: string;
  transferProducts: TransferProductItem[];
  discounts: OrderDiscount[];
  products: ProductItem[];
  paymentAccount: string;           // 订单级收款账户（展示值，由拆分推导）
  paymentSplits: PaymentSplit[];    // 订单级多账户拆分，合计对齐订单总金额
  attachments: OrderAttachment[];
  returnStatus: string;
  returnTrackingNumbers: string;
  needsOutbound: boolean;
}

/** 新建订单时"保存后自动生成待出库单"选项 */
interface AutoOutboundOption {
  enabled: boolean | null;
}

type Rental2TransferMode = 'partial' | 'full';

interface Rental2TransferSource {
  _id: string;
  serialNumber: number;
  mode: Rental2TransferMode;
}

const DEFAULT_AUTO_OUTBOUND: AutoOutboundOption = { enabled: null };

const CONSIGNEE_PHONE_PATTERN = /^\d{6,20}$/;

/** 续租入口只对租赁1的新增业务开放。 */
function isRenewalEligible(record: OrderRecord): boolean {
  const rental = ['rental1', '租赁1'].includes(record.orderAttribute);
  const newBusiness = ['newBusiness', '新增业务'].includes(record.orderType);
  return rental && newBusiness && !record.afterSaleSourceOrderId && record.importSource !== 'manual-after-sale';
}

/** 新增业务的租赁1实体货品订单可以快捷转为租赁2。 */
function isRental2TransferEligible(record: OrderRecord): boolean {
  const rental1 = record.orderAttribute === 'rental1' || record.orderAttribute === '租赁1';
  const newBusiness = record.orderType === 'newBusiness' || record.orderType === '新增业务';
  const hasPhysicalProduct = getOrderProducts(record).some(product => product.brand && product.brand !== '虚拟产品');
  return rental1
    && newBusiness
    && hasPhysicalProduct
    && !record.afterSaleSourceOrderId
    && !record.rental2TransferSourceOrderId
    && record.importSource !== 'manual-after-sale';
}

function normalizeShippingFeeValue(value: string | undefined): string {
  const normalized = String(value || '').trim();
  if (normalized === 'prepaid' || normalized === '包邮' || normalized === '寄付月结') return 'prepaid';
  if (normalized === 'cod' || normalized === '到付' || normalized === '收方付') return 'cod';
  if (normalized === 'pickup' || normalized === '自提') return 'pickup';
  return '';
}

function hasCompleteOutboundDetails(form: Pick<OrderFormData, 'shippingFee' | 'consignee' | 'consigneePhone' | 'consigneeAddress'>): boolean {
  if (normalizeShippingFeeValue(form.shippingFee) === 'pickup') return true;
  return !!(
    form.consignee.trim()
    && CONSIGNEE_PHONE_PATTERN.test(form.consigneePhone.trim())
    && form.consigneeAddress.trim()
    && form.shippingFee
  );
}

function outboundBlockReason(row: OrderRecord) {
  if (row.cancellationState && row.cancellationState !== 'active') return '订单已撤销或正在撤销';
  if (row.outboundRecordId || row.linkedOutboundId) return '已关联出库单';
  if (!row.needsOutbound || !isPendingShipmentStatus(row.status)) return '仅需出库的待发货订单可合并';
  return '';
}

function needsReturnFollowUp(row: OrderRecord) {
  return (!row.cancellationState || row.cancellationState === 'active') &&
    !row.afterSaleCaseId && row.importSource !== 'manual-after-sale' && !isRental2ReshipOrder(row)
    && (['postRentalShip','postRentalReturn'].includes(row.orderType)
      ? row.returnStatus !== 'returned' : ['notReturned','inTransit'].includes(row.returnStatus || ''));
}

function getRecipientFieldsForSave(form: Pick<OrderFormData,
  'needsOutbound' | 'shippingFee' | 'consignee' | 'consigneePhone' | 'consigneeAddress'> & Partial<Pick<OrderFormData, 'recipientProfileId'>>) {
  const needsRecipient = form.needsOutbound && normalizeShippingFeeValue(form.shippingFee) !== 'pickup';
  return {
    consignee: needsRecipient ? form.consignee.trim() : '',
    consigneePhone: needsRecipient ? form.consigneePhone.trim() : '',
    consigneeAddress: needsRecipient ? form.consigneeAddress.trim() : '',
    recipientProfileId: needsRecipient ? (form.recipientProfileId || '') : '',
  };
}

interface OrderWizardDictionaries {
  ORDER_SOURCE_MAP: Record<string, string>;
  ORDER_ATTRIBUTE_MAP: Record<string, string>;
  ORDER_TYPE_MAP: Record<string, string>;
  SALES_CHANNEL_MAP: Record<string, string>;
  CHANNEL_CATEGORY_MAP: Record<string, string>;
  ORDER_STATUS_MAP: Record<string, string>;
  RETURN_STATUS_MAP: Record<string, string>;
  SHIPPING_FEE_MAP: Record<string, string>;
  ORDER_SOURCE_OPTIONS: Array<{ label: string; value: string }>;
  ORDER_ATTRIBUTE_OPTIONS: Array<{ label: string; value: string }>;
  ORDER_TYPE_OPTIONS: Array<{ label: string; value: string }>;
  SALES_CHANNEL_OPTIONS: Array<{ label: string; value: string }>;
  SALESPERSON_OPTIONS: Array<{ label: string; value: string }>;
  PAYMENT_ACCOUNT_OPTIONS: Array<{ label: string; value: string }>;
  ORDER_STATUS_OPTIONS: Array<{ label: string; value: string }>;
  RETURN_STATUS_OPTIONS: Array<{ label: string; value: string }>;
  SHIPPING_FEE_OPTIONS: Array<{ label: string; value: string }>;
}

const EMPTY_ORDER: OrderFormData = {
  serialNumber: 0,
  date: '',
  orderSource: '',
  orderAttribute: '',
  orderType: '',
  salesChannel: '',
  salesperson: '',
  channelCategory: '',
  onlineOrderNumber: '',
  customerName: '',
  customerId: '',
  customerAliasId: '',
  recipientProfileId: '',
  trackingNumber: '',
  consignee: '',
  consigneePhone: '',
  consigneeAddress: '',
  shippingFee: '',
  status: 'unknown',
  customerRemark: '',
  transferProducts: [],
  discounts: [],
  products: [{ ...EMPTY_PRODUCT }],
  paymentAccount: '',
  paymentSplits: [],
  attachments: [],
  returnStatus: '',
  returnTrackingNumbers: '',
  needsOutbound: false,
};

const STATUS_TAG_THEME: Record<string, 'success' | 'warning' | 'danger' | 'default'> = {
  shipped: 'success',
  unshipped: 'warning',
  unknown: 'default',
};

function isPendingShipmentStatus(status: string | undefined): boolean {
  return status === 'unknown' || status === '--' || status === 'unshipped';
}

// 终态：不随「需要出库」开关改写的订单状态
const TERMINAL_ORDER_STATUSES = new Set(['shipped', 'returnReceived', 'returnShipped']);

/** 需要出库 → 未发货；不需要 → 不用发货；终态保持不变 */
function deriveOutboundStatus(needsOutbound: boolean, prevStatus: string): string {
  if (TERMINAL_ORDER_STATUSES.has(prevStatus)) return prevStatus;
  return needsOutbound ? 'unshipped' : 'noShip';
}

/** 统一设置 needsOutbound 并联动订单状态、清理发货字段 */
function applyNeedsOutbound(prev: OrderFormData, needsOutbound: boolean): OrderFormData {
  const status = deriveOutboundStatus(needsOutbound, prev.status);
  return {
    ...prev,
    needsOutbound,
    status,
    shippingFee: needsOutbound || status === 'shipped' ? prev.shippingFee : '',
    trackingNumber: status === 'shipped' ? prev.trackingNumber : '',
  };
}

function isVirtualProductOrder(products: ProductItem[]): boolean {
  const selectedBrands = products.map(product => product.brand).filter(Boolean);
  return selectedBrands.length > 0 && selectedBrands.every(brand => brand === '虚拟产品');
}

// 需要出库的订单类型（仅按订单类型判定，见 docs/order-outbound-linkage-design.md §4.1）
const OUTBOUND_ORDER_TYPES = new Set(['newBusiness', 'postRentalShip']);

/** 计算「需要出库」默认值：虚拟货品单强制 false，否则按订单类型 */
function defaultNeedsOutbound(orderType: string, products: ProductItem[]): boolean {
  if (isVirtualProductOrder(products)) return false;
  return OUTBOUND_ORDER_TYPES.has(orderType);
}

function applyVirtualProductStatus(prev: OrderFormData, products: ProductItem[]): OrderFormData {
  const wasVirtualProductOrder = isVirtualProductOrder(prev.products);
  const isVirtualOrder = isVirtualProductOrder(products);

  if (isVirtualOrder) {
    return { ...prev, products, status: 'noShip', shippingFee: '', trackingNumber: '', needsOutbound: false };
  }

  if (wasVirtualProductOrder && prev.status === 'noShip') {
    return applyNeedsOutbound({ ...prev, products }, defaultNeedsOutbound(prev.orderType, products));
  }

  return { ...prev, products };
}

function getEffectiveShipmentFields(form: OrderFormData) {
  const status = isVirtualProductOrder(form.products) ? 'noShip' : form.status;
  return {
    status,
    shippingFee: status === 'noShip' ? '' : form.shippingFee,
    trackingNumber: status === 'shipped' ? form.trackingNumber : '',
  };
}

function shouldShowProductPaymentFields(orderSource?: string, orderType?: string, orderAttribute?: string, productBrand?: string): boolean {
  if (orderSource === 'new' && orderAttribute === 'rental1' && productBrand !== '虚拟产品') return false;
  if (orderSource === 'service' && ['postRentalShip', 'postRentalReturn', 'repair'].includes(orderType || '')) return false;
  return true;
}

/** 多订单客服备注去重拼接（生成出库单时带入出库备注） */
function mergeCustomerRemarks(records: Array<Pick<OrderRecord, 'customerRemark'>>): string {
  return Array.from(new Set(
    records.map(r => String(r.customerRemark || '').trim()).filter(Boolean)
  )).join('；');
}

function formatIntroductionAmount(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function formatIntroductionAccount(value: string): string {
  return String(value || '').trim().replace(/(微信|支付宝)$/u, ' $1');
}

/** 租金简介：渠道、网店单号、客户、租金及收款去向。 */
function buildRenewalIntroduction(record: OrderRecord, salesChannelMap: Record<string, string>): string {
  const channel = getDictLabel(salesChannelMap, record.salesChannel) || '-';
  const orderNumber = String(record.onlineOrderNumber || record.serialNumber || '').trim() || '-';
  const customerName = String(record.customerName || '').trim() || '-';
  const amount = getOrderTotalAmount(record);
  const splits = getOrderPaymentSplits(record);
  let paymentText = '转-';
  if (splits.length === 1) {
    paymentText = splits[0].account === '未收款' ? '未收款' : `转${formatIntroductionAccount(splits[0].account)}`;
  } else if (splits.length > 1) {
    paymentText = `转${splits.map(split => `${formatIntroductionAccount(split.account)} ${formatIntroductionAmount(split.amount)}`).join('、')}`;
  }
  return `${channel} ${orderNumber} ${customerName}  租金 ${formatIntroductionAmount(amount)} ${paymentText}`;
}

/** 生成订单简介；平台租金和续期租金使用相同的收款摘要，其他订单保留发货简介。 */
function buildOrderIntroduction(record: OrderRecord, salesChannelMap: Record<string, string>): string {
  const products = getOrderProducts(record);
  const isRentOrder = !!record.renewalSourceOrderId
    || products.some(product => product.productName === '平台租金' || product.productName === '续期租金');
  if (isRentOrder) return buildRenewalIntroduction(record, salesChannelMap);

  const consigneeLine = [record.consignee, record.consigneePhone, record.consigneeAddress]
    .map(value => String(value || '').trim() || '-')
    .join('，');
  const phoneSummary = products
    .map(product => {
      const productName = getProductLabel(product.productName) || getBrandLabel(product.brand) || '-';
      const specification = product.specification && product.specification !== '默认'
        ? ` ${product.specification}`
        : '';
      return `${productName}${specification}*${Number(product.quantity) || 0}台`;
    })
    .join('，') || '-';
  const remark = String(record.customerRemark || '').trim() || '-';
  const customerName = String(record.customerName || '').trim() || '-';
  const orderNumber = String(record.onlineOrderNumber || record.serialNumber || '').trim() || '-';

  return `${consigneeLine}\n\n${phoneSummary}，${remark}\n\n订单下单人:  ${customerName},  订单编号: ${orderNumber}`;
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 权限策略可能禁用 Clipboard API，继续尝试兼容旧浏览器的复制方式。
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  try {
    textarea.select();
    if (!document.execCommand('copy')) throw new Error('copy failed');
  } finally {
    document.body.removeChild(textarea);
  }
}

function isClipboardImage(fileName: string): boolean {
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(fileName);
}

async function getClipboardPngBlob(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('附件下载失败');
  const source = await response.blob();
  if (source.type === 'image/png') return source;

  const bitmap = await createImageBitmap(source);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法处理该图片');
    context.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片转换失败')), 'image/png');
    });
  } finally {
    bitmap.close();
  }
}

function formatPhoneModels(phoneModels?: PhoneModelItem[]): string {
  if (!phoneModels || phoneModels.length === 0) return '-';
  return phoneModels.map(item => `${item.model || '-'} x${item.quantity || 0}`).join('，');
}

function getOutboundPhoneTotal(record?: OutboundRecord | null): number {
  return record?.phoneModels?.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0) || 0;
}

const OUTBOUND_STATUS_LABELS: Record<string, { label: string; theme: 'warning' | 'success' | 'default' }> = {
  pending: { label: '待出库', theme: 'warning' },
  completed: { label: '已出库', theme: 'success' },
  cancelled: { label: '已取消', theme: 'default' },
};

function isRental2ReshipOrder(record: OrderRecord): boolean {
  return ['rental2', '租赁2'].includes(record.orderAttribute)
    && Boolean(record.afterSaleSourceOrderId)
    && record.importSource === 'manual-after-sale';
}

function shouldShowAfterSaleInboundConfirm(record: OrderRecord): boolean {
  if (isRental2ReshipOrder(record)) return false;
  const needsReturnConfirm = ['postRentalShip', 'postRentalReturn', '租后发货', '租后退货', '售后发货'].includes(record.orderType);
  return needsReturnConfirm && !record.afterSaleCaseId && record.returnStatus !== 'returned';
}

function clearHiddenProductPaymentFields(form: Pick<OrderFormData, 'orderSource' | 'orderType' | 'orderAttribute' | 'products'>): ProductItem[] {
  return form.products.map(product => {
    if (shouldShowProductPaymentFields(form.orderSource, form.orderType, form.orderAttribute, product.brand)) return product;
    return {
      ...product,
      unitPrice: 0,
      amount: 0,
    };
  });
}

/** 订单级收款区是否显示：任一货品的收款字段可见即显示 */
function shouldShowOrderPaymentSection(form: Pick<OrderFormData, 'orderSource' | 'orderType' | 'orderAttribute' | 'products'>): boolean {
  return form.products.some(product =>
    shouldShowProductPaymentFields(form.orderSource, form.orderType, form.orderAttribute, product.brand)
  );
}

function canApplyDiscounts(form: OrderFormData): boolean {
  return ['rental2', '租赁2'].includes(form.orderAttribute) && shouldShowOrderPaymentSection(form);
}

function calculateProductAmount(quantity: number, unitPrice: number): number {
  return amountInCents(quantity * unitPrice) / 100;
}

function parsePaymentSplits(value: OrderRecord['paymentSplits'] | ProductItem['paymentSplits']): PaymentSplit[] {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizePaymentSplits(source: Pick<ProductItem, 'paymentAccount' | 'amount' | 'paymentSplits'>): PaymentSplit[] {
  const splits = parsePaymentSplits(source.paymentSplits)
    .map(split => ({ account: String(split.account || '').trim(), amount: Math.max(0, Number(split.amount) || 0) }))
    .filter(split => split.account || split.amount > 0);
  if (splits.length > 0) return splits;
  return source.paymentAccount ? [{ account: source.paymentAccount, amount: Math.max(0, Number(source.amount) || 0) }] : [];
}

/** 订单级收款拆分的可编辑视图：无拆分时给一行默认（金额=订单总额） */
function getEditableOrderPaymentSplits(form: Pick<OrderFormData, 'paymentAccount' | 'paymentSplits' | 'products' | 'discounts'>): PaymentSplit[] {
  const total = getOrderTotalAmount(form);
  const rawSplits = parsePaymentSplits(form.paymentSplits)
    .map(split => ({
      account: String(split.account || ''),
      amount: Math.max(0, Number(split.amount) || 0),
    }));
  if (rawSplits.length > 0) return rawSplits;
  if (form.paymentAccount) return [{ account: form.paymentAccount, amount: total }];
  return [{ account: '', amount: total }];
}

function getPaymentAccountValue(splits: PaymentSplit[]): string {
  const accounts = splits.map(split => split.account).filter(Boolean);
  if (accounts.length === 0) return '';
  return Array.from(new Set(accounts)).join('、');
}

/** 订单级收款校验：每笔拆分账户+金额齐全，合计等于订单总金额 */
function isOrderPaymentValid(form: Pick<OrderFormData, 'paymentAccount' | 'paymentSplits' | 'products' | 'discounts'>): boolean {
  const { dueCents } = getOrderPricing(form);
  const splits = normalizePaymentSplits({ paymentAccount: form.paymentAccount, amount: dueCents / 100, paymentSplits: form.paymentSplits });
  if (splits.length === 0 || splits.some(split => !split.account || split.amount <= 0)) return false;
  return sumCents(splits) === dueCents;
}

function getProductStepError(form: OrderFormData, report?: (field: string) => void): string {
  const fail = (field: string, message: string) => {
    report?.(field);
    return message;
  };
  const { products, orderSource, orderType, orderAttribute } = form;
  if (!products.length) return fail('products', '请至少添加一条货品');
  if (products.some(p => !p.brand)) return fail(`brand-${products.findIndex(p => !p.brand)}`, '请选择货品品牌');
  if (products.some(p => !p.productName)) return fail(`productName-${products.findIndex(p => !p.productName)}`, '请选择货品名称');
  if (products.some(p => !p.specification)) return fail(`specification-${products.findIndex(p => !p.specification)}`, '请选择规格');
  if (products.some(p => !p.quantity || p.quantity <= 0)) return fail(`quantity-${products.findIndex(p => !p.quantity || p.quantity <= 0)}`, '请填写数量');
  const priced = products.filter(p => shouldShowProductPaymentFields(orderSource, orderType, orderAttribute, p.brand));
  if (priced.some(p => !p.unitPrice || p.unitPrice <= 0)) return fail(`unitPrice-${products.findIndex(p => priced.includes(p) && (!p.unitPrice || p.unitPrice <= 0))}`, '请填写单价');
  if (form.discounts.length) {
    if (!canApplyDiscounts(form)) return fail('discounts', '仅租赁2收款订单支持优惠');
    if (form.discounts.some(d => !Number.isFinite(d.amount) || amountInCents(d.amount) <= 0)) return fail('discounts', '请填写大于 0 的优惠金额，或删除该行');
    if (getOrderPricing(form).dueCents <= 0) return fail('discounts', '优惠合计须小于货品合计');
  }
  if (priced.length && !isOrderPaymentValid(form)) return fail('payment', '请填写收款账户，并确保收款合计等于应收金额');
  return '';
}

function formatPaymentSplits(source: Pick<OrderRecord, 'paymentAccount' | 'amount' | 'paymentSplits'>): string {
  const splits = normalizePaymentSplits(source as ProductItem);
  if (splits.length === 0) return source.paymentAccount || '-';
  if (splits.length === 1) return splits[0].account || source.paymentAccount || '-';
  return splits.map(split => `${split.account || '-'} ${formatCNY(split.amount || 0)}`).join('；');
}

/** 保存时剥离货品级收款字段（收款在订单级） */
function serializeProductForSave(product: ProductItem): ProductItem {
  const { paymentAccount: _pa, paymentSplits: _ps, ...rest } = product;
  return rest;
}

/** 货品金额变化后同步订单级收款：单一拆分自动跟随订单总额，多拆分保持人工填写 */
function syncOrderPaymentSplits(form: Pick<OrderFormData, 'paymentAccount' | 'paymentSplits' | 'products' | 'discounts'>): PaymentSplit[] {
  if (form.paymentSplits.length > 1) return form.paymentSplits;
  const total = Math.max(0, getOrderTotalAmount(form));
  const splits = normalizePaymentSplits({ paymentAccount: form.paymentAccount, amount: total, paymentSplits: form.paymentSplits });
  return [{ account: splits[0]?.account || form.paymentAccount || '', amount: total }];
}

/** 保存前归一化订单级收款：区块隐藏时清空 */
function serializeOrderPayment(form: OrderFormData) {
  if (!shouldShowOrderPaymentSection(form)) return { paymentAccount: '', paymentSplits: [], discounts: [] };
  const paymentSplits = normalizePaymentSplits({ ...form, amount: getOrderTotalAmount(form) });
  const discounts = canApplyDiscounts(form)
    ? form.discounts.map(({ amount, remark }) => ({ amount, remark: (remark || '').trim() }))
    : [];
  return { paymentAccount: getPaymentAccountValue(paymentSplits), paymentSplits, discounts };
}

/** 订单类型切换后，清除不再适用的优惠并重新计算单笔收款。 */
function syncPaymentFields(form: OrderFormData): OrderFormData {
  const next = { ...form, products: clearHiddenProductPaymentFields(form) };
  if (!canApplyDiscounts(next)) next.discounts = [];
  return { ...next, paymentSplits: syncOrderPaymentSplits(next) };
}

// 空白行只用于录入，打开未填写明细的订单时不修改表单数据。
function getTransferRows(items: TransferProductItem[]): TransferProductItem[] {
  return items.length ? items : [EMPTY_TRANSFER_PRODUCT];
}

function hasTransferInfo(item: TransferProductItem): boolean {
  return Boolean(item.brand || item.productName || item.specification || item.paidPeriod || item.paidRent);
}

function serializeTransferProducts(transferProducts: TransferProductItem[]) {
  const items = transferProducts.filter(hasTransferInfo);
  const first = items[0];
  return {
    transferBrand: first?.brand || '',
    transferProductName: first?.productName || '',
    transferSpecification: first?.specification || '',
    paidPeriod: first?.paidPeriod || 0,
    paidRent: first?.paidRent || 0,
    transferItems: items.length ? JSON.stringify(items) : '',
  };
}

function buildEditFormFromRecord(record: OrderRecord): OrderFormData {
  let transferProducts: TransferProductItem[] = [];
  if (record.transferItems) {
    try {
      transferProducts = JSON.parse(record.transferItems);
    } catch { /* ignore parse error */ }
  }
  if (transferProducts.length === 0 && (record.transferBrand || record.transferProductName)) {
    transferProducts = [{
      brand: record.transferBrand || '',
      productName: record.transferProductName || '',
      specification: record.transferSpecification || '',
      paidPeriod: record.paidPeriod || 0,
      paidRent: record.paidRent || 0,
    }];
  }

  return {
    serialNumber: record.serialNumber,
    date: record.date,
    orderSource: record.orderSource,
    orderAttribute: record.orderAttribute,
    orderType: record.orderType,
    salesChannel: record.salesChannel,
    salesperson: record.salesperson,
    channelCategory: record.channelCategory,
    onlineOrderNumber: record.onlineOrderNumber,
    customerName: record.customerName,
    customerId: record.customerId || '',
    customerAliasId: record.customerAliasId || '',
    recipientProfileId: record.recipientProfileId || '',
    trackingNumber: record.trackingNumber,
    consignee: record.consignee || '',
    consigneePhone: record.consigneePhone || '',
    consigneeAddress: record.consigneeAddress || '',
    shippingFee: record.shippingFee || '',
    status: record.status,
    customerRemark: record.customerRemark,
    transferProducts,
    discounts: record.discounts || [],
    products: (() => {
      const items = getOrderProducts(record);
      if (items.length === 0) return [{ ...EMPTY_PRODUCT }];
      return items.map(item => ({ ...item }));
    })(),
    // 订单级收款：新数据直接读，旧货品级收款自动折算合并（编辑保存后即收敛为订单级）
    ...(() => {
      const paymentSplits = getOrderPaymentSplits(record);
      return { paymentSplits, paymentAccount: getPaymentAccountValue(paymentSplits) };
    })(),
    attachments: record.attachments || [],
    returnStatus: record.returnStatus || '',
    returnTrackingNumbers: record.returnTrackingNumbers || '',
    // 旧数据无 needsOutbound 时按订单类型兜底（noShip=虚拟单→false）
    needsOutbound: record.needsOutbound ?? (record.status === 'noShip' ? false : OUTBOUND_ORDER_TYPES.has(record.orderType)),
  };
}

/**
 * 基于历史订单创建一份新的手工录单草稿。
 *
 * 仅复制业务填写内容；序号、网店订单号、物流、出库、顺丰和附件都属于原订单的
 * 历史状态，绝不能带入新订单。出库决定也会重新置为“未选择”，由用户在第 4 步确认。
 */
function buildCopyFormFromRecord(record: OrderRecord): OrderFormData {
  const copied = buildEditFormFromRecord(record);
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const virtualProductOrder = isVirtualProductOrder(copied.products);

  return {
    ...copied,
    // 货品行的导入幂等键属于原单，手工复制时不继承。编辑原单时仍须保留。
    products: copied.products.map(({ sourceOrderItemNo: _source, ...product }) => product),
    serialNumber: 0,
    date,
    // 平台订单号应对应本次新建的订单，避免沿用原订单号。
    onlineOrderNumber: '',
    trackingNumber: '',
    status: virtualProductOrder ? 'noShip' : 'unknown',
    attachments: [],
    returnStatus: '',
    returnTrackingNumbers: '',
    // 普通货品订单必须在向导第 4 步重新确认；虚拟货品仍固定无需出库。
    needsOutbound: false,
  };
}

/**
 * 创建续租草稿：继承客户归属信息，但本次续租使用独立订单号、金额与收款信息。
 * “续期租金”是虚拟货品，因此不会带出库、物流和收件信息；原订单附件会继续保留。
 */
function buildRenewalFormFromRecord(record: OrderRecord): OrderFormData {
  const copied = buildCopyFormFromRecord(record);
  return {
    ...copied,
    orderSource: 'new',
    orderType: 'newBusiness',
    onlineOrderNumber: record.onlineOrderNumber || '',
    products: [{
      brand: '虚拟产品',
      productName: '续期租金',
      specification: '默认',
      quantity: 1,
      unitPrice: 0,
      amount: 0,
    }],
    discounts: [],
    paymentAccount: '',
    paymentSplits: [],
    trackingNumber: '',
    consignee: '',
    consigneePhone: '',
    consigneeAddress: '',
    recipientProfileId: '',
    shippingFee: '',
    status: 'noShip',
    customerRemark: '',
    transferProducts: [],
    attachments: [...(record.attachments || [])],
    returnStatus: '',
    returnTrackingNumbers: '',
    needsOutbound: false,
  };
}

/**
 * 创建转租赁2草稿：订单本体使用虚拟转换货品，原订单实体货品预填到转租赁2明细。
 * 转换不产生出库，金额、收款、已交租期和已交租金由操作人核对。
 */
function buildRental2TransferFormFromRecord(record: OrderRecord, mode: Rental2TransferMode): OrderFormData {
  const copied = buildCopyFormFromRecord(record);
  const transferProducts = getOrderProducts(record)
    .filter(product => product.brand && product.brand !== '虚拟产品')
    .map(product => ({
      brand: product.brand || '',
      productName: product.productName || '',
      specification: product.specification || '',
      paidPeriod: 0,
      paidRent: 0,
    }));

  return {
    ...copied,
    orderSource: 'new',
    orderAttribute: 'rental2',
    orderType: 'newBusiness',
    onlineOrderNumber: record.onlineOrderNumber || '',
    products: [{
      brand: '虚拟产品',
      productName: mode === 'partial' ? '部分转租赁2' : '全部转租赁2',
      specification: '默认',
      quantity: 1,
      unitPrice: 0,
      amount: 0,
    }],
    discounts: [],
    paymentAccount: '',
    paymentSplits: [],
    trackingNumber: '',
    consignee: '',
    consigneePhone: '',
    consigneeAddress: '',
    recipientProfileId: '',
    shippingFee: '',
    status: 'noShip',
    customerRemark: '',
    transferProducts: transferProducts.length > 0 ? transferProducts : [{ ...EMPTY_TRANSFER_PRODUCT }],
    attachments: [...(record.attachments || [])],
    returnStatus: '',
    returnTrackingNumbers: '',
    needsOutbound: false,
  };
}

export function Orders() {
  const orders = useOrders();
  const location = useLocation();
  const dictionaries = useDictionaries();
  const { can } = usePermission();
  const mayCreate = can('orders:create');
  const mayEdit = can('orders:update');
  const mayGenerate = can('outbound:create');
  const savingRef = useRef(false);
  const generatingRef = useRef(false);
  const productModels = usePhoneModels();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const ORDER_SOURCE_MAP = dictionaries.getMap(DICT_CODES.orderSource);
  const ORDER_ATTRIBUTE_MAP = dictionaries.getMap(DICT_CODES.orderAttribute);
  const ORDER_TYPE_MAP = dictionaries.getMap(DICT_CODES.orderType);
  const SALES_CHANNEL_MAP = dictionaries.getMap(DICT_CODES.salesChannel);
  const CHANNEL_CATEGORY_MAP = dictionaries.getMap(DICT_CODES.channelCategory);
  const ORDER_STATUS_MAP = dictionaries.getMap(DICT_CODES.orderStatus);
  const RETURN_STATUS_MAP = dictionaries.getMap(DICT_CODES.returnStatus);
  const SHIPPING_FEE_MAP = dictionaries.getMap(DICT_CODES.shippingFee);
  const SALESPERSONS = dictionaries.getItems(DICT_CODES.salesperson).map(item => item.value);

  const ORDER_SOURCE_OPTIONS = useMemo(() => [PLACEHOLDER_OPTION, ...dictToOptions(ORDER_SOURCE_MAP)], [ORDER_SOURCE_MAP]);
  const ORDER_ATTRIBUTE_OPTIONS = useMemo(() => [PLACEHOLDER_OPTION, ...dictToOptions(ORDER_ATTRIBUTE_MAP)], [ORDER_ATTRIBUTE_MAP]);
  const ORDER_TYPE_OPTIONS = useMemo(() => [PLACEHOLDER_OPTION, ...dictToOptions(ORDER_TYPE_MAP)], [ORDER_TYPE_MAP]);
  const SALES_CHANNEL_OPTIONS = useMemo(() => [PLACEHOLDER_OPTION, ...dictToOptions(SALES_CHANNEL_MAP)], [SALES_CHANNEL_MAP]);
  const SALESPERSON_OPTIONS = useMemo(() => [PLACEHOLDER_OPTION, ...SALESPERSONS.map(v => ({ label: dictionaries.getLabel(DICT_CODES.salesperson, v), value: v }))], [SALESPERSONS, dictionaries]);
  const PAYMENT_ACCOUNT_OPTIONS = useMemo(() => [PLACEHOLDER_OPTION, ...dictionaries.getOptions(DICT_CODES.paymentAccount)], [dictionaries]);
  const ORDER_STATUS_OPTIONS = useMemo(() => dictToOptions(ORDER_STATUS_MAP), [ORDER_STATUS_MAP]);
  const RETURN_STATUS_OPTIONS = useMemo(() => [PLACEHOLDER_OPTION, ...dictToOptions(RETURN_STATUS_MAP)], [RETURN_STATUS_MAP]);
  const SHIPPING_FEE_OPTIONS = useMemo(() => [PLACEHOLDER_OPTION, ...dictToOptions(SHIPPING_FEE_MAP)], [SHIPPING_FEE_MAP]);
  const FILTER_SALESPERSON_OPTIONS = useMemo(() => [{ label: '全部', value: '' }, ...SALESPERSONS.map(v => ({ label: dictionaries.getLabel(DICT_CODES.salesperson, v), value: v }))], [SALESPERSONS, dictionaries]);
  const FILTER_ORDER_STATUS_OPTIONS = useMemo(() => [{ label: '全部', value: '' }, ...dictToOptions(ORDER_STATUS_MAP)], [ORDER_STATUS_MAP]);
  const SHIP_CONFIRM_SHIPPING_FEE_OPTIONS = useMemo(
    () => dictToOptions(SHIPPING_FEE_MAP).filter(option => (
      option.value === 'prepaid' || option.value === 'cod' || option.value === 'pickup'
    )),
    [SHIPPING_FEE_MAP]
  );

  useEffect(() => {
    productModels.loadBrands();
  }, [productModels.loadBrands]);

  const wizardDictionaries = useMemo<OrderWizardDictionaries>(() => ({
    ORDER_SOURCE_MAP,
    ORDER_ATTRIBUTE_MAP,
    ORDER_TYPE_MAP,
    SALES_CHANNEL_MAP,
    CHANNEL_CATEGORY_MAP,
    ORDER_STATUS_MAP,
    RETURN_STATUS_MAP,
    SHIPPING_FEE_MAP,
    ORDER_SOURCE_OPTIONS,
    ORDER_ATTRIBUTE_OPTIONS,
    ORDER_TYPE_OPTIONS,
    SALES_CHANNEL_OPTIONS,
    SALESPERSON_OPTIONS,
    PAYMENT_ACCOUNT_OPTIONS,
    ORDER_STATUS_OPTIONS,
    RETURN_STATUS_OPTIONS,
    SHIPPING_FEE_OPTIONS,
  }), [
    ORDER_SOURCE_MAP,
    ORDER_ATTRIBUTE_MAP,
    ORDER_TYPE_MAP,
    SALES_CHANNEL_MAP,
    CHANNEL_CATEGORY_MAP,
    ORDER_STATUS_MAP,
    RETURN_STATUS_MAP,
    SHIPPING_FEE_MAP,
    ORDER_SOURCE_OPTIONS,
    ORDER_ATTRIBUTE_OPTIONS,
    ORDER_TYPE_OPTIONS,
    SALES_CHANNEL_OPTIONS,
    SALESPERSON_OPTIONS,
    PAYMENT_ACCOUNT_OPTIONS,
    ORDER_STATUS_OPTIONS,
    RETURN_STATUS_OPTIONS,
    SHIPPING_FEE_OPTIONS,
  ]);

  const [filters, setFilters] = useState<OrderFilters>({});
  const detailVersion = useRef(0);
  const { view, hidden, narrow, condensed, toolbar } = useOrderView();
  const [detailVisible, setDetailVisible] = useState(false);
  const [currentRecord, setCurrentRecord] = useState<OrderRecord | null>(null);
  const [introductionVisible, setIntroductionVisible] = useState(false);
  const [introductionText, setIntroductionText] = useState('');
  const [introductionAttachments, setIntroductionAttachments] = useState<Array<OrderAttachment & { tempFileURL: string }>>([]);
  const [introductionAttachmentsLoading, setIntroductionAttachmentsLoading] = useState(false);
  const [copyingIntroductionAttachmentId, setCopyingIntroductionAttachmentId] = useState('');
  const introductionAttachmentRequestRef = useRef(0);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportOutcome | null>(null);
  const [importPreviewVisible, setImportPreviewVisible] = useState(false);
  const [importPreviewData, setImportPreviewData] = useState<OrderRecord[]>([]);
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [addVisible, setAddVisible] = useState(false);
  const [addForm, setAddForm] = useState<OrderFormData>(EMPTY_ORDER);
  const [addCopySourceSerial, setAddCopySourceSerial] = useState<number | null>(null);
  const [addRenewalSource, setAddRenewalSource] = useState<Pick<OrderRecord, '_id' | 'serialNumber'> | null>(null);
  const [addRental2TransferSource, setAddRental2TransferSource] = useState<Rental2TransferSource | null>(null);
  const archivePlan = useOrderCustomerArchive(
    addVisible && can('customers:write') && !addForm.customerId && !addRenewalSource && !addRental2TransferSource
      && (!addForm.orderAttribute || ['rental1', 'rental2', '租赁1', '租赁2'].includes(addForm.orderAttribute)),
    { customerName: addForm.customerName, consignee: addForm.needsOutbound ? addForm.consignee : '',
      phone: addForm.needsOutbound ? addForm.consigneePhone : '', address: addForm.needsOutbound ? addForm.consigneeAddress : '' },
    addForm.createCustomerArchive,
  );
  const [addNeedsOutboundDecision, setAddNeedsOutboundDecision] = useState<boolean | null>(null);
  const [addAutoOutbound, setAddAutoOutbound] = useState<AutoOutboundOption>(DEFAULT_AUTO_OUTBOUND);
  const [saving, setSaving] = useState(false);
  const [editVisible, setEditVisible] = useState(false);
  const [editForm, setEditForm] = useState<OrderFormData>(EMPTY_ORDER);
  const editOriginal = useRef<OrderRecord | null>(null);
  const [editOutboundLocked, setEditOutboundLocked] = useState(false);
  const [editId, setEditId] = useState('');
  const [manualTrackingVisible, setManualTrackingVisible] = useState(false);
  const [manualTrackingTarget, setManualTrackingTarget] = useState<OrderRecord | null>(null);
  const [manualTrackingNumber, setManualTrackingNumber] = useState('');
  const [manualTrackingShippingFee, setManualTrackingShippingFee] = useState('prepaid');
  const [manualTrackingSaving, setManualTrackingSaving] = useState(false);
  const [shipDialogVisible, setShipDialogVisible] = useState(false);
  // 关联出库单详情弹窗
  const [outboundDetailVisible, setOutboundDetailVisible] = useState(false);
  const [outboundDetailLoading, setOutboundDetailLoading] = useState(false);
  const [outboundDetail, setOutboundDetail] = useState<OutboundRecord | null>(null);
  const [shipTarget, setShipTarget] = useState<OrderRecord | null>(null);
  const [shipRecords, setShipRecords] = useState<OutboundRecord[]>([]);
  const [selectedShipRecord, setSelectedShipRecord] = useState<OutboundRecord | null>(null);
  const [shipShippingFee, setShipShippingFee] = useState('prepaid');
  const [shipLoading, setShipLoading] = useState(false);
  const [shipUpdating, setShipUpdating] = useState(false);
  const [shipPhotoVisible, setShipPhotoVisible] = useState(false);
  const [shipPhotoLoading, setShipPhotoLoading] = useState(false);
  const [shipPhotoTarget, setShipPhotoTarget] = useState<OutboundRecord | null>(null);
  const [shipPhotoUrls, setShipPhotoUrls] = useState<Array<{ fileID: string; tempFileURL: string }>>([]);
  // 生成出库单弹窗（支持单订单 / 合并多订单）
  const [genOutVisible, setGenOutVisible] = useState(false);
  const [genOutOrders, setGenOutOrders] = useState<OrderRecord[]>([]);
  const [genOutShippingMethod, setGenOutShippingMethod] = useState('prepaid');
  const [genOutRemark, setGenOutRemark] = useState('');
  const [genOutSubmitting, setGenOutSubmitting] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<Array<string | number>>([]);
  const [afterSaleInboundVisible, setAfterSaleInboundVisible] = useState(false);
  const [afterSaleInboundTarget, setAfterSaleInboundTarget] = useState<OrderRecord | null>(null);
  const [afterSaleInboundCustomerName, setAfterSaleInboundCustomerName] = useState('');
  const [afterSaleInboundTrackingNumber, setAfterSaleInboundTrackingNumber] = useState('');
  const [afterSaleInboundRecords, setAfterSaleInboundRecords] = useState<InboundRecord[]>([]);
  const [afterSaleInboundLoading, setAfterSaleInboundLoading] = useState(false);
  const [afterSaleInboundUpdatingId, setAfterSaleInboundUpdatingId] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<OrderRecord | null>(null);
  const navigate = useNavigate();
  const mayCancel = can('orders:cancel');
  useEffect(() => {
    if (location.pathname !== '/orders') return;
    const params = new URLSearchParams(location.search);
    if (!params.has('rrzOrder')) return;
    const sourceNo = params.get('rrzOrder') || '';
    const orderId = params.get('cancelId') || '';
    let active = true;
    async function openCancellation() {
      if (!mayCancel) throw new Error('当前 HC 账号没有订单撤销权限');
      if (!/^\d{1,200}$/.test(sourceNo) || !/^[\w-]{1,128}$/.test(orderId)) {
        throw new Error('订单链接不完整，请从人人租订单的服务菜单重新打开');
      }
      const result = await callFunction<{ success: boolean; data: OrderRecord[]; errMsg?: string }>('queryOrders', { data: { orderId } });
      if (!result.success) throw new Error(result.errMsg || '读取 HC 订单失败，请刷新重试');
      const order = result.data?.[0];
      const prefix = `rrzu:${sourceNo}#`;
      const matchesItem = (key?: string) => typeof key === 'string' && key.startsWith(prefix) && /^[1-9]\d*$/.test(key.slice(prefix.length));
      if (order?._id !== orderId || order.onlineOrderNumber !== sourceNo || order.importSource !== 'hc-order-assist'
        || (order.sourceOrderItemNo && !matchesItem(order.sourceOrderItemNo))
        || !(order.products?.length ? order.products : [order]).every(item => matchesItem(item?.sourceOrderItemNo))) {
        throw new Error('这张 HC 订单与人人租原单不匹配，请重新核对');
      }
      if (active) {
        setCancelTarget(order);
        params.delete('rrzOrder');
        params.delete('cancelId');
        navigate({ pathname: '/orders', search: params.toString() }, { replace: true });
      }
    }
    void openCancellation().catch(error => { if (active) MessagePlugin.error(error.message); });
    return () => { active = false; };
  }, [location.pathname, location.search, mayCancel, navigate]);
  const [returnOrder, setReturnOrder] = useState<OrderRecord | null>(null);

  // 编辑订单向导状态
  const [editStep, setEditStep] = useState(1);
  const [editAttachFiles, setEditAttachFiles] = useState<File[]>([]);
  const editAttachInputRef = useRef<HTMLInputElement>(null);

  // 新增订单向导状态
  const [addStep, setAddStep] = useState(1);
  const creation = useRef<{ id: string; serialNumber?: number } | null>(null);
  const uploaded = useRef(new WeakMap<File, OrderAttachment>());
  const uploadAttachment = async (file: File) => {
    const saved = uploaded.current.get(file);
    if (saved) return saved;
    const ext = file.name.split('.').pop() || 'bin';
    const fileID = await uploadToCloudStorage(`orders_attachments/${crypto.randomUUID()}.${ext}`, file);
    const attachment = { fileID, fileName: file.name };
    uploaded.current.set(file, attachment);
    return attachment;
  };
  const [addAttachFiles, setAddAttachFiles] = useState<File[]>([]);
  const addAttachInputRef = useRef<HTMLInputElement>(null);
  const [addCloseConfirmVisible, setAddCloseConfirmVisible] = useState(false);

  // 导出引导弹窗状态
  const [exportVisible, setExportVisible] = useState(false);
  const [exportStep, setExportStep] = useState(1); // 1=日期 2=渠道 3=人员
  const [exportDateStart, setExportDateStart] = useState('');
  const [exportDateEnd, setExportDateEnd] = useState('');
  const [exportChannels, setExportChannels] = useState<string[]>([]); // 空=全部
  const [exportSalespersons, setExportSalespersons] = useState<string[]>([]); // 空=全部
  const [exporting, setExporting] = useState(false);
  const editInitialRef = useRef('');
  const exportInitialRef = useRef('');
  const ordersInitialLoadedRef = useRef(false);
  const handledLocationKeysRef = useRef(new Set<string>());

  useEffect(() => {
    if (location.pathname !== '/orders') return;
    const state = location.state as { filter?: OrderFilters; focusOrderId?: string } | null;
    const hasNavigationFilter = !!state?.filter;
    if (hasNavigationFilter && handledLocationKeysRef.current.has(location.key)) return;
    if (!hasNavigationFilter && ordersInitialLoadedRef.current) return;
    ordersInitialLoadedRef.current = true;
    const stateFilter = state?.filter || {};
    const initialFilters: OrderFilters = {};

    if (stateFilter.orderId) {
      initialFilters.orderId = stateFilter.orderId.trim();
    }

    if (stateFilter.serialNumber) {
      initialFilters.serialNumber = stateFilter.serialNumber.trim();
    }
    if (stateFilter.onlineOrderNumber) {
      initialFilters.onlineOrderNumber = stateFilter.onlineOrderNumber.trim();
    } else if (stateFilter.customerName) {
      initialFilters.customerName = stateFilter.customerName.trim();
    }
    if (stateFilter.outboundRecordId) {
      initialFilters.outboundRecordId = stateFilter.outboundRecordId.trim();
      initialFilters.cancellationState = 'all';
    }
    if (stateFilter.abnormalStatus) {
      initialFilters.abnormalStatus = stateFilter.abnormalStatus;
      setShowMoreFilters(true); // 让来自首页卡片的异常筛选可见
    }

    setSelectedRowKeys([]);
    closeDetail();
    setFilters(initialFilters);
    let cancelled = false;
    void orders.fetchRecords(null, initialFilters).then(result => {
      if (cancelled || !result) return;
      handledLocationKeysRef.current.add(location.key);
      if (initialFilters.outboundRecordId) {
        if (result.records.length === 1 && !result.hasMore) handleDetail(result.records[0]);
        return;
      }
      if (!state?.focusOrderId) return;
      const target = result?.records.find(record => record._id === state.focusOrderId);
      if (target) {
        setCurrentRecord(target);
        setDetailVisible(true);
      } else {
        MessagePlugin.warning('未找到对应的关联订单，该订单可能已被删除');
      }
    });
    return () => { cancelled = true; };
  }, [location.key, location.pathname, location.state]);

  const filtersChanged = Object.keys({ ...orders.filters, ...filters }).some(key => {
    const field = key as keyof OrderFilters;
    return (filters[field] || '') !== (orders.filters[field] || '');
  });
  const handleSearch = () => {
    if (orders.loading) return;
    setSelectedRowKeys([]);
    const searchFilters: OrderFilters = { ...filters };
    if (filtersChanged) delete searchFilters.orderId;
    // trim 字符串字段，避免前后空格导致查不到
    if (searchFilters.serialNumber) searchFilters.serialNumber = searchFilters.serialNumber.trim();
    if (searchFilters.customerName) searchFilters.customerName = searchFilters.customerName.trim();
    if (searchFilters.onlineOrderNumber) searchFilters.onlineOrderNumber = searchFilters.onlineOrderNumber.trim();
    setFilters(searchFilters);
    orders.fetchRecords(null, searchFilters);
  };

  const handleReset = () => {
    setFilters({});
    setShowMoreFilters(false);
    setSelectedRowKeys([]);
    orders.fetchRecords(null, {});
  };

  // 折叠区内生效的筛选数，收起时在「更多筛选」按钮上提示，避免隐藏筛选无感知
  const moreFilterCount = [orders.filters.serialNumber, orders.filters.salesperson, orders.filters.cancellationState !== 'current' && orders.filters.cancellationState, orders.filters.abnormalStatus].filter(Boolean).length;

  function closeDetail() {
    ++detailVersion.current;
    setDetailVisible(false);
  }

  const handleDetail = useCallback((record: OrderRecord) => {
    ++detailVersion.current;
    setCurrentRecord(record);
    setDetailVisible(true);
  }, []);

  const handleAfterSaleSourceOpen = useCallback(async (record: OrderRecord) => {
    const version = ++detailVersion.current;
    const result = await orders.getAfterSaleRelation(record._id);
    if (version !== detailVersion.current) return;
    if (!result.success) {
      MessagePlugin.error(result.errMsg || '查询来源订单失败');
      return;
    }
    if (!result.source) {
      MessagePlugin.warning(`来源订单已删除，原订单序号为 ${result.sourceSnapshot?.serialNumber || record.afterSaleSourceSerialNumber || '-'}`);
      return;
    }
    setCurrentRecord(result.source);
    setDetailVisible(true);
  }, [orders]);

  /** 导入 Excel */
  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const records = await parseOrderExcel(file);
      if (records.length === 0) {
        MessagePlugin.warning('未在文件中找到订单数据');
        return;
      }
      setImportResult(null);
      setImportPreviewData(records);
      setImportPreviewVisible(true);
    } catch (err) {
      MessagePlugin.error('文件解析失败: ' + String(err));
    }
    // 重置 input，允许再次选择同一文件
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const closeImport = () => {
    setImportPreviewVisible(false);
    setImportPreviewData([]);
    setImportResult(null);
  };

  const handleImportConfirm = async () => {
    if (!mayCreate || importing || importResult?.status === 'unconfirmed' || !importPreviewData.length) return;
    setImporting(true);
    try {
      const result = await orders.importOrders(importPreviewData);
      const outcome = getImportOutcome(importPreviewData, result);
      if (outcome.status === 'complete') {
        MessagePlugin.success(`成功导入 ${outcome.saved} 条订单`);
        closeImport();
        return;
      }
      setImportResult(outcome);
      if (outcome.status === 'partial') {
        setImportPreviewData(outcome.failures.map(item => item.order));
      }
    } catch {
      setImportResult({ status: 'unconfirmed', message: '导入结果异常' });
    } finally {
      setImporting(false);
    }
  };

  const handleIntroduction = useCallback(async (record: OrderRecord) => {
    const text = buildOrderIntroduction(record, SALES_CHANNEL_MAP);
    setIntroductionText(text);
    setIntroductionVisible(true);
    const attachments = record.attachments || [];
    const requestId = ++introductionAttachmentRequestRef.current;
    setIntroductionAttachments(attachments.map(attachment => ({ ...attachment, tempFileURL: '' })));
    setIntroductionAttachmentsLoading(attachments.length > 0);
    if (attachments.length > 0) {
      void getCloudFileURLs(attachments.map(attachment => attachment.fileID))
        .then(urls => {
          if (requestId !== introductionAttachmentRequestRef.current) return;
          const urlMap = new Map(urls.map(item => [item.fileID, item.tempFileURL]));
          setIntroductionAttachments(attachments.map(attachment => ({
            ...attachment,
            tempFileURL: urlMap.get(attachment.fileID) || '',
          })));
        })
        .catch(() => {
          if (requestId === introductionAttachmentRequestRef.current) {
            MessagePlugin.warning('附件链接加载失败，请稍后重试');
          }
        })
        .finally(() => {
          if (requestId === introductionAttachmentRequestRef.current) setIntroductionAttachmentsLoading(false);
        });
    }
    try {
      await copyText(text);
      MessagePlugin.success('简介已生成并复制到剪贴板');
    } catch {
      MessagePlugin.warning('简介已生成，但自动复制失败，可在预览窗口中重新复制');
    }
  }, [SALES_CHANNEL_MAP]);

  const handleCopyIntroductionAttachment = useCallback(async (attachment: OrderAttachment & { tempFileURL: string }) => {
    if (!attachment.tempFileURL) {
      MessagePlugin.warning('附件尚未加载完成');
      return;
    }
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      MessagePlugin.warning('当前浏览器不支持复制图片，请下载后发送到微信');
      return;
    }
    setCopyingIntroductionAttachmentId(attachment.fileID);
    try {
      const blob = await getClipboardPngBlob(attachment.tempFileURL);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      MessagePlugin.success('图片已复制，可直接粘贴到微信');
    } catch (error) {
      console.error('复制附件失败:', error);
      MessagePlugin.warning('图片复制失败，请下载后发送到微信');
    } finally {
      setCopyingIntroductionAttachmentId('');
    }
  }, []);

  const handleDownloadIntroductionAttachment = useCallback((attachment: OrderAttachment & { tempFileURL: string }) => {
    if (!attachment.tempFileURL) {
      MessagePlugin.warning('附件尚未加载完成');
      return;
    }
    const link = document.createElement('a');
    link.href = attachment.tempFileURL;
    link.download = attachment.fileName;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, []);

  const handleCloseIntroduction = useCallback(() => {
    introductionAttachmentRequestRef.current += 1;
    setIntroductionVisible(false);
    setIntroductionAttachments([]);
    setIntroductionAttachmentsLoading(false);
    setCopyingIntroductionAttachmentId('');
  }, []);

  const copyIntroductionText = useCallback(async (value: string) => {
    try {
      await copyText(value);
      MessagePlugin.success('简介已复制到剪贴板');
    } catch {
      MessagePlugin.error('复制失败，请检查浏览器剪贴板权限');
    }
  }, []);

  /** 导出 Excel — 打开引导弹窗 */
  const handleExport = () => {
    // 默认日期：当月1号 ~ 今天，最多半年
    const today = new Date();
    const endDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const sixMonthsAgo = new Date(today);
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
    const startDate = `${sixMonthsAgo.getFullYear()}-${String(sixMonthsAgo.getMonth() + 1).padStart(2, '0')}-01`;
    setExportDateStart(startDate);
    setExportDateEnd(endDate);
    setExportChannels([]);
    setExportSalespersons([]);
    setExportStep(1);
    exportInitialRef.current = JSON.stringify({ startDate, endDate, channels: [], salespersons: [], step: 1 });
    setExportVisible(true);
  };

  /** 导出日期范围验证（最多半年） */
  const validateExportDate = (): string | null => {
    if (!exportDateStart || !exportDateEnd) return '请选择完整的日期范围';
    const start = new Date(exportDateStart);
    const end = new Date(exportDateEnd);
    if (start > end) return '开始日期不能晚于结束日期';
    const diffMs = end.getTime() - start.getTime();
    const diffDays = diffMs / (1000 * 60 * 60 * 24);
    if (diffDays > 183) return '日期范围不能超过半年（183天）';
    return null;
  };

  /** 执行导出 */
  const handleExportExec = async () => {
    const dateErr = validateExportDate();
    if (dateErr) {
      MessagePlugin.warning(dateErr);
      return;
    }
    setExporting(true);
    try {
      // 构建筛选条件
      const filters: OrderFilters = {
        startDate: exportDateStart,
        endDate: exportDateEnd,
      };
      // 如果不是全选，需要逐渠道/逐人员查询再合并
      // 云函数不支持多选，所以需要多次查询
      const channels = exportChannels.length > 0 ? exportChannels : [undefined];
      const persons = exportSalespersons.length > 0 ? exportSalespersons : [undefined];

      let allRecords: OrderRecord[] = [];
      for (const channel of channels) {
        for (const person of persons) {
          const f: OrderFilters = { ...filters };
          if (channel) f.salesChannel = channel;
          if (person) f.salesperson = person;
          const records = await orders.fetchAllRecords(f);
          allRecords = allRecords.concat(records);
        }
      }

      // 按 _id 去重（同一条记录可能被多次查到）
      const seen = new Set<string>();
      allRecords = allRecords.filter(r => {
        if (seen.has(r._id)) return false;
        seen.add(r._id);
        return true;
      });

      if (allRecords.length === 0) {
        MessagePlugin.warning('所选条件内暂无订单数据');
        setExporting(false);
        return;
      }

      exportOrderExcel(allRecords);
      MessagePlugin.success(`已导出 ${allRecords.length} 条订单`);
      setExportVisible(false);
    } catch (err) {
      MessagePlugin.error('导出失败: ' + String(err));
    } finally {
      setExporting(false);
    }
  };

  /** 新增订单 — 打开向导 Step 1 */
  const preparingAdd = useRef(false);
  const wizardBusy = useRef(false);
  wizardBusy.current = editVisible || addVisible || !mayCreate;
  const handleAddOpen = async () => {
    if (wizardBusy.current || preparingAdd.current) return;
    preparingAdd.current = true;
    const today = new Date();
    const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const operatorName = await getCurrentOperatorName().catch(() => '');
    preparingAdd.current = false;
    if (wizardBusy.current) return;
    const nickname = operatorName || SALESPERSONS[0];
    setAddForm({ ...EMPTY_ORDER, date: dateStr, salesperson: nickname, products: [{ ...EMPTY_PRODUCT }] });
    setAddCopySourceSerial(null);
    setAddRenewalSource(null);
    setAddRental2TransferSource(null);
    setAddNeedsOutboundDecision(null);
    setAddAutoOutbound(DEFAULT_AUTO_OUTBOUND);
    setAddAttachFiles([]);
    setAddStep(1);
    creation.current = null;
    setAddVisible(true);
  };

  const createLocationKey = useRef('');
  useEffect(() => {
    if (location.pathname !== '/orders' || !location.state?.createOrder || !can('orders:create')) return;
    if (createLocationKey.current === location.key) return;
    createLocationKey.current = location.key;
    if (addVisible || editVisible) return;
    void handleAddOpen();
  }, [location.pathname, location.key, location.state, can, addVisible, editVisible]);

  /** 从已有订单预填新增向导；不复制任何订单标识、物流或出库历史。 */
  const handleCopyOpen = useCallback((record: OrderRecord) => {
    if (!can('orders:create')) {
      MessagePlugin.warning('当前用户没有新增订单权限');
      return;
    }
    const form = buildCopyFormFromRecord(record);
    const virtualProductOrder = isVirtualProductOrder(form.products);
    setAddForm(form);
    setAddCopySourceSerial(record.serialNumber);
    setAddRenewalSource(null);
    setAddRental2TransferSource(null);
    setAddNeedsOutboundDecision(virtualProductOrder ? false : null);
    setAddAutoOutbound(DEFAULT_AUTO_OUTBOUND);
    setAddAttachFiles([]);
    setAddStep(1);
    creation.current = null;
    setAddVisible(true);
  }, [can]);

  /** 从已有租赁订单创建“续期租金”新订单草稿。 */
  const handleRenewalOpen = useCallback((record: OrderRecord) => {
    if (!can('orders:create')) {
      MessagePlugin.warning('当前用户没有新增订单权限');
      return;
    }
    if (!isRenewalEligible(record)) {
      MessagePlugin.warning('仅租赁1的新增业务支持续租');
      return;
    }
    setAddForm(buildRenewalFormFromRecord(record));
    setAddCopySourceSerial(null);
    setAddRenewalSource({ _id: record._id, serialNumber: record.serialNumber });
    setAddRental2TransferSource(null);
    setAddNeedsOutboundDecision(false);
    setAddAutoOutbound(DEFAULT_AUTO_OUTBOUND);
    setAddAttachFiles([]);
    setAddStep(1);
    creation.current = null;
    setAddVisible(true);
  }, [can]);

  /** 从租赁1订单快捷创建部分/全部转租赁2草稿。 */
  const handleRental2TransferOpen = useCallback((record: OrderRecord, mode: Rental2TransferMode) => {
    if (!can('orders:create')) {
      MessagePlugin.warning('当前用户没有新增订单权限');
      return;
    }
    if (!isRental2TransferEligible(record)) {
      MessagePlugin.warning('仅新增业务的租赁1实体货品订单支持转租赁2');
      return;
    }
    setAddForm(buildRental2TransferFormFromRecord(record, mode));
    setAddCopySourceSerial(null);
    setAddRenewalSource(null);
    setAddRental2TransferSource({ _id: record._id, serialNumber: record.serialNumber, mode });
    setAddNeedsOutboundDecision(false);
    setAddAutoOutbound(DEFAULT_AUTO_OUTBOUND);
    setAddAttachFiles([]);
    setAddStep(1);
    creation.current = null;
    setAddVisible(true);
  }, [can]);

  /** 新建订单必须显式确认是否出库；每次改变该决定都重新确认自动生成。 */
  const handleAddOutboundDecisionChange = (value: boolean | null) => {
    if (addNeedsOutboundDecision === value && !isVirtualProductOrder(addForm.products)) return;
    setAddNeedsOutboundDecision(value);
    setAddAutoOutbound(DEFAULT_AUTO_OUTBOUND);
    setAddForm(prev => applyNeedsOutbound(prev, value === true));
  };

  const [issue, setIssue] = useState<FieldIssue | null>(null);

  function validateStep(mode: 'add' | 'edit'): FieldIssue | null {
    const form = mode === 'add' ? addForm : editForm;
    const step = mode === 'add' ? addStep : editStep;
    if (step === 1) {
      if (!form.date) { return { field: 'date', message: '请填写日期' }; }
      if (!form.customerName.trim()) { return { field: 'customerName', message: '请填写客户名称' }; }
      if (!form.salesperson) { return { field: 'salesperson', message: '请选择销售人员' }; }
    }
    if (step === 2) {
      if (form.channelCategory === 'platform' && !form.onlineOrderNumber.trim()) { return { field: 'onlineOrderNumber', message: '平台渠道请填写网店订单号' }; }
      if (!form.orderSource) { return { field: 'orderSource', message: '请选择订单来源' }; }
      if (!form.orderAttribute) { return { field: 'orderAttribute', message: '请选择订单属性' }; }
      if (!form.orderType) { return { field: 'orderType', message: '请选择订单类型' }; }
      if (!form.salesChannel) { return { field: 'salesChannel', message: '请选择销售渠道' }; }
    }
    if (step === 3) {
      let field = 'products';
      const message = getProductStepError(form, name => { field = name; });
      if (message) return { field, message };
    }
    if (step === 4) {
      const virtualProductOrder = isVirtualProductOrder(form.products);
      if (mode === 'add' && !virtualProductOrder && addNeedsOutboundDecision === null) {
        return { field: 'outbound', message: '请选择是否需要出库' };
      }
      if (!virtualProductOrder && (mode === 'edit' ? form.needsOutbound : addNeedsOutboundDecision === true)) {
        if (normalizeShippingFeeValue(form.shippingFee) !== 'pickup' && !form.consignee.trim()) { return { field: 'consignee', message: '请填写收货人名称' }; }
        if (normalizeShippingFeeValue(form.shippingFee) !== 'pickup' && !CONSIGNEE_PHONE_PATTERN.test(form.consigneePhone.trim())) {
          return { field: 'consigneePhone', message: '收货人电话只能填写 6–20 位数字' };
        }
        if (normalizeShippingFeeValue(form.shippingFee) !== 'pickup' && !form.consigneeAddress.trim()) { return { field: 'consigneeAddress', message: '请填写收货人地址' }; }
        if (!normalizeShippingFeeValue(form.shippingFee)) { return { field: 'shippingFee', message: '请选择快递方式' }; }
        if (mode === 'add' && mayGenerate && addAutoOutbound.enabled === null) { return { field: 'autoOutbound', message: '请选择是否自动生成出库单' }; }
      }
    }
    if (step === 5) {
      const editing = mode === 'edit' && orders.getAllRecords().find(record => record._id === editId);
      const needReturnStatus = !(editing && isRental2ReshipOrder(editing)) &&
        (form.orderType === 'postRentalShip' || form.orderType === 'postRentalReturn');
      if (needReturnStatus && !form.returnStatus) { return { field: 'returnStatus', message: '请选择归还状态' }; }
      if ((mode === 'add' || needReturnStatus) && form.returnStatus === 'inTransit' && !form.returnTrackingNumbers.trim()) { return { field: 'returnTrackingNumbers', message: '运输途中请填写归还物流单号' }; }
    }
    return null;
  }

  useEffect(() => { setIssue(null); }, [addVisible, editVisible, addStep, editStep]);

  function nextStep(mode: 'add' | 'edit') {
    const problem = validateStep(mode);
    setIssue(problem);
    if (!problem) (mode === 'add' ? setAddStep : setEditStep)(prev => Math.min(prev + 1, 6));
  }

  const visibleIssue = issue && validateStep(addVisible ? 'add' : 'edit')?.field === issue.field ? issue : null;
  const handleAddPrev = () => setAddStep(prev => Math.max(prev - 1, 1));

  /** 判断新建表单是否有已填写的数据 */
  const isAddFormDirty = () => {
    if (addForm.customerName.trim() || addForm.onlineOrderNumber.trim() ||
        addForm.orderSource || addForm.orderAttribute || addForm.orderType ||
        addForm.salesChannel || addForm.channelCategory ||
        addForm.consignee.trim() || addForm.consigneePhone.trim() || addForm.consigneeAddress.trim() ||
        addForm.shippingFee || addForm.trackingNumber.trim() ||
        addNeedsOutboundDecision !== null || addAutoOutbound.enabled !== null ||
        addForm.customerRemark.trim() ||
        addForm.transferProducts.some(hasTransferInfo) ||
        addAttachFiles.length > 0) return true;
    // 检查货品/订单收款是否有数据
    if (addForm.discounts.length || addForm.paymentSplits.some(split => split.account || split.amount > 0)) return true;
    return addForm.products.some(p => p.brand || p.productName || p.specification || p.quantity || p.unitPrice);
  };

  const exportState = JSON.stringify({
    startDate: exportDateStart,
    endDate: exportDateEnd,
    channels: exportChannels,
    salespersons: exportSalespersons,
    step: exportStep,
  });
  const orderPageDirty = (addVisible && isAddFormDirty())
    || (editVisible && (JSON.stringify(editForm) !== editInitialRef.current || editAttachFiles.length > 0))
    || importPreviewVisible
    || (exportVisible && !!exportInitialRef.current && exportState !== exportInitialRef.current)
    || (!!manualTrackingTarget && manualTrackingVisible && (
      manualTrackingNumber !== (manualTrackingTarget.trackingNumber || '')
      || manualTrackingShippingFee !== (manualTrackingTarget.shippingFee || 'prepaid')
    ));
  useTabDirty(orderPageDirty, '订单管理');

  const requestCloseEdit = () => {
    if (savingRef.current) return;
    const dirty = JSON.stringify(editForm) !== editInitialRef.current || editAttachFiles.length > 0;
    if (dirty && !window.confirm('放弃本次订单修改及新增附件？')) return;
    setEditVisible(false);
    setEditStep(1);
    setEditAttachFiles([]);
  };

  const handleRequestCloseAdd = () => {
    if (savingRef.current) return;
    if (isAddFormDirty()) {
      setAddCloseConfirmVisible(true);
    } else {
      setAddVisible(false);
      setAddStep(1);
      setAddCopySourceSerial(null);
      setAddRenewalSource(null);
      setAddRental2TransferSource(null);
      setAddAttachFiles([]);
    }
  };

  const handleConfirmCloseAdd = () => {
    setAddCloseConfirmVisible(false);
    setAddVisible(false);
    setAddStep(1);
    setAddForm(EMPTY_ORDER);
    setAddCopySourceSerial(null);
    setAddRenewalSource(null);
    setAddRental2TransferSource(null);
    setAddNeedsOutboundDecision(null);
    setAddAutoOutbound(DEFAULT_AUTO_OUTBOUND);
    setAddAttachFiles([]);
  };

  /** 新增订单 — 预览确认后提交（Step 6） */
  const handleAddSave = async () => {
    if (savingRef.current) return;
    if (!mayCreate) { MessagePlugin.warning('没有订单新增权限，请联系管理员'); return; }
    savingRef.current = true;
    setSaving(true);
    try {
      // 上传附件到云存储
      const attachments: OrderAttachment[] = [...addForm.attachments];
      for (const file of addAttachFiles) attachments.push(await uploadAttachment(file));

      // Keep the same draft identity and serial number after an ambiguous save response.
      if (!creation.current) creation.current = { id: crypto.randomUUID() };
      const draft = creation.current;
      if (draft.serialNumber === undefined) {
        const counter = await callFunction<{ success: boolean; value: number; errMsg?: string }>('getAndIncrementCounter', {
          data: { counterName: 'orderSerialNumber' },
        });
        if (!counter.success || !Number.isSafeInteger(counter.value)) {
          MessagePlugin.error('获取序号失败: ' + (counter.errMsg || '未知错误'));
          return;
        }
        draft.serialNumber = counter.value;
      }
      const serialNumber = draft.serialNumber;

      const shipmentFields = getEffectiveShipmentFields(addForm);
      const recipientFields = getRecipientFieldsForSave({ ...addForm, shippingFee: shipmentFields.shippingFee });
      const newRecord: OrderRecord = {
        _id: `manual_${draft.id}`,
        serialNumber,
        date: addForm.date,
        orderSource: addForm.orderSource,
        orderAttribute: addForm.orderAttribute,
        orderType: addForm.orderType,
        salesChannel: addForm.salesChannel,
        salesperson: addForm.salesperson,
        channelCategory: addForm.channelCategory,
        onlineOrderNumber: addForm.onlineOrderNumber,
        customerName: addForm.customerName,
        customerId: addForm.customerId || '',
        customerAliasId: addForm.customerAliasId || '',
        recipientProfileId: recipientFields.recipientProfileId,
        customerSelectionMode: addForm.customerSelectionMode || (addForm.customerId ? 'explicit' : 'none'),
        createCustomerArchive: archivePlan.checked,
        customerArchiveCheckId: archivePlan.checked ? archivePlan.archiveCheckId : undefined,
        products: addForm.products.map(serializeProductForSave),
        ...serializeOrderPayment(addForm),
        trackingNumber: shipmentFields.trackingNumber,
        consignee: recipientFields.consignee,
        consigneePhone: recipientFields.consigneePhone,
        consigneeAddress: recipientFields.consigneeAddress,
        shippingFee: addForm.needsOutbound ? shipmentFields.shippingFee : '',
        status: shipmentFields.status,
        customerRemark: addForm.customerRemark,
        ...serializeTransferProducts(addForm.transferProducts),
        attachments,
        returnStatus: addForm.returnStatus || '',
        returnTrackingNumbers: addForm.returnTrackingNumbers || '',
        needsOutbound: addForm.needsOutbound,
        outboundRecordId: '',
        ...(addRenewalSource ? {
          renewalSourceOrderId: addRenewalSource._id,
          renewalSourceSerialNumber: addRenewalSource.serialNumber,
        } : {}),
        ...(addRental2TransferSource ? {
          rental2TransferSourceOrderId: addRental2TransferSource._id,
          rental2TransferSourceSerialNumber: addRental2TransferSource.serialNumber,
          rental2TransferMode: addRental2TransferSource.mode,
        } : {}),
      };
      const result = await orders.importOrders([newRecord], draft.id);
      if (result.replayed && result.success) {
        MessagePlugin.warning(`订单 #${serialNumber} 已保存，未重复创建。请在列表核对出库及客户档案状态。`);
        setAddVisible(false);
        setAddAttachFiles([]);
        return;
      }
      if (result.success) {
        const archive = result.customerArchives?.[0];
        if (archive?.status === 'created') MessagePlugin.success('客户档案已建立并关联本单');
        else if (archive?.status === 'pending') MessagePlugin.warning(`订单已保存，${archive.message || '客户档案待补建，可在订单列表重试'}`);
        else if (newRecord.createCustomerArchive && !archive) MessagePlugin.warning('订单已保存，服务端尚未返回建档结果，请在客户管理中核对归档');
        MessagePlugin.success(addRenewalSource
          ? '续租订单创建成功'
          : addRental2TransferSource
            ? `${addRental2TransferSource.mode === 'partial' ? '部分' : '全部'}转租赁2订单创建成功`
          : (newRecord.products && newRecord.products.length > 1 ? `新增订单成功，含 ${newRecord.products.length} 条货品` : '新增订单成功'));
        // 勾选了"保存后自动生成待出库单"且订单为待发货时，自动生成；失败不影响订单已创建
        const newOrderId = result.savedIds?.[0];
        if (mayGenerate && addAutoOutbound.enabled === true && addForm.needsOutbound && newOrderId && isPendingShipmentStatus(shipmentFields.status)) {
          const gen = await orders.generateOutbound([newOrderId], addForm.shippingFee, addForm.customerRemark.trim());
          if (gen.success) {
            MessagePlugin.success('已自动生成待出库单');
          } else {
            MessagePlugin.warning(`订单已创建，但自动生成出库单失败：${gen.errMsg || '未知错误'}，可稍后在列表手动生成`);
          }
        }
        setAddVisible(false);
        setAddStep(1);
        setAddForm(EMPTY_ORDER);
        setAddCopySourceSerial(null);
        setAddRenewalSource(null);
        setAddRental2TransferSource(null);
        setAddNeedsOutboundDecision(null);
        setAddAutoOutbound(DEFAULT_AUTO_OUTBOUND);
        setAddAttachFiles([]);
      } else {
        MessagePlugin.error('新增失败: ' + (result.errors?.[0]?.error || result.errMsg || '未知错误'));
      }
    } catch (err) {
      MessagePlugin.error('新增异常: ' + String(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  /** 编辑订单 */
  const handleEditOpen = useCallback((record: OrderRecord) => {
    const form = buildEditFormFromRecord(record);
    editOriginal.current = record;
    setEditOutboundLocked(!!(record.outboundRecordId || record.linkedOutboundId || record.sfExpressOrderRecordId || record.trackingNumber || TERMINAL_ORDER_STATUSES.has(record.status)));
    setEditId(record._id);
    setEditStep(1);
    setEditAttachFiles([]);
    setEditForm(form);
    editInitialRef.current = JSON.stringify(form);
    setEditVisible(true);
  }, []);

  /** 手工修改订单快递单号（有订单页面访问权限的用户均可操作）。 */
  const handleManualTrackingOpen = useCallback((record: OrderRecord) => {
    setManualTrackingTarget(record);
    setManualTrackingNumber(record.trackingNumber || '');
    setManualTrackingShippingFee(record.shippingFee || 'prepaid');
    setManualTrackingVisible(true);
  }, []);

  const closeManualTrackingDialog = useCallback(() => {
    if (manualTrackingSaving) return;
    setManualTrackingVisible(false);
    setManualTrackingTarget(null);
    setManualTrackingNumber('');
    setManualTrackingShippingFee('prepaid');
  }, [manualTrackingSaving]);

  const handleManualTrackingSave = useCallback(async () => {
    if (!manualTrackingTarget || manualTrackingSaving) return;
    const trackingNumber = manualTrackingNumber.trim();
    if (trackingNumber && !manualTrackingShippingFee) {
      MessagePlugin.warning('请先选择邮寄结算方式');
      return;
    }

    const status = trackingNumber
      ? 'shipped'
      : (manualTrackingTarget.needsOutbound === false || manualTrackingTarget.status === 'noShip' ? 'noShip' : 'unshipped');

    setManualTrackingSaving(true);
    try {
      const success = await orders.updateOrder(manualTrackingTarget._id, {
        trackingNumber,
        shippingFee: status === 'noShip' ? '' : manualTrackingShippingFee,
        status,
      });
      if (!success) {
        MessagePlugin.error('快递单号修改失败');
        return;
      }
      MessagePlugin.success(trackingNumber ? '快递单号已更新，订单已标记为已发货' : '快递单号已清空');
      setManualTrackingVisible(false);
      setManualTrackingTarget(null);
      setManualTrackingNumber('');
      setManualTrackingShippingFee('prepaid');
    } catch (err) {
      MessagePlugin.error('快递单号修改异常: ' + String(err));
    } finally {
      setManualTrackingSaving(false);
    }
  }, [manualTrackingNumber, manualTrackingSaving, manualTrackingShippingFee, manualTrackingTarget, orders]);

  const findOutboundRecords = useCallback(async (consignee: string) => {
    const keyword = consignee.trim();
    if (!keyword) return [];

    const currentUser = await getCurrentPermissionUserPayload().catch(() => null);
    const result = await callFunction<{ success?: boolean; data?: OutboundRecord[]; errMsg?: string }>('queryRecords', {
      data: {
        type: 'outbound',
        customerName: keyword,
        limit: 20,
        cursor: null,
        currentUser,
      },
    });
    if (result.success === false) {
      throw new Error(result.errMsg || '查询发货记录失败');
    }

    return (result.data || [])
      .filter(item => item.outboundStatus !== 'cancelled' && item.trackingNumber)
      .sort((a, b) => Number(b.customerName === keyword) - Number(a.customerName === keyword));
  }, []);

  /** 查看订单关联的出库单 */
  const handleViewOutbound = useCallback(async (record: OrderRecord) => {
    const outboundId = record.outboundRecordId;
    if (!outboundId) {
      MessagePlugin.warning('该订单暂无关联出库单');
      return;
    }
    setOutboundDetailVisible(true);
    setOutboundDetailLoading(true);
    setOutboundDetail(null);
    try {
      const currentUser = await getCurrentPermissionUserPayload().catch(() => null);
      const result = await callFunction<{ success?: boolean; data?: OutboundRecord[]; errMsg?: string }>('queryRecords', {
        data: { type: 'outbound', _id: outboundId, limit: 1, cursor: null, currentUser },
      });
      if (result.success === false) {
        throw new Error(result.errMsg || '查询出库单失败');
      }
      const detail = (result.data || [])[0] || null;
      setOutboundDetail(detail);
      if (!detail) {
        MessagePlugin.warning('关联的出库单不存在（可能已被删除）');
      }
    } catch (err) {
      MessagePlugin.error('查询出库单失败: ' + String(err));
    } finally {
      setOutboundDetailLoading(false);
    }
  }, []);

  const handleShipOpen = useCallback(async (record: OrderRecord) => {
    if (!isPendingShipmentStatus(record.status)) {
      MessagePlugin.warning('仅订单状态为 -- 的订单允许发货');
      return;
    }

    const consignee = record.consignee || '';
    if (!consignee.trim()) {
      MessagePlugin.warning('订单缺少收货人名称，无法匹配发货记录');
      return;
    }

    setShipTarget(record);
    setShipRecords([]);
    setShipDialogVisible(true);
    setShipLoading(true);

    try {
      const records = await findOutboundRecords(consignee);
      setShipRecords(records);
      if (records.length === 0) {
        MessagePlugin.warning(`未找到客户名称为「${consignee}」的发货记录快递单号`);
      }
    } catch (err) {
      MessagePlugin.error('匹配发货记录失败: ' + String(err));
    } finally {
      setShipLoading(false);
    }
  }, [findOutboundRecords]);

  const openGenerateDialog = useCallback((records: OrderRecord[]) => {
    setGenOutOrders(records);
    setGenOutShippingMethod(records[0]?.shippingFee || 'prepaid');
    // 客服备注带入出库备注（多订单去重拼接），可编辑
    setGenOutRemark(mergeCustomerRemarks(records));
    setGenOutVisible(true);
  }, []);

  const handleGenerateOutboundOpen = useCallback((record: OrderRecord) => {
    openGenerateDialog([record]);
  }, [openGenerateDialog]);

  // 合并多订单生成一个出库单：校验同收件信息、均需出库、均未生成、均待发货
  const handleMergeGenerateOpen = useCallback(() => {
    const selected = orders.getAllRecords().filter(r => selectedRowKeys.includes(r._id));
    if (!mayGenerate || orders.loading || orders.failed) return;
    if (selected.length !== selectedRowKeys.length) {
      MessagePlugin.warning('部分勾选的订单已失效，请清空后重新选择');
      return;
    }
    if (selected.length < 2) { MessagePlugin.warning('请至少选择 2 条订单合并'); return; }
    const bad = selected.find(outboundBlockReason);
    if (bad) { MessagePlugin.warning(`订单 ${bad.serialNumber || bad._id} 已不满足待出库条件，请重新选择`); return; }
    const recipientKey = [selected[0].consignee, selected[0].consigneePhone, selected[0].consigneeAddress]
      .map(value => String(value || '').trim()).join('|');
    if (!selected.every(r => [r.consignee, r.consigneePhone, r.consigneeAddress]
      .map(value => String(value || '').trim()).join('|') === recipientKey)) {
      MessagePlugin.warning('合并的订单必须使用相同的收件人、电话和地址'); return;
    }
    openGenerateDialog(selected);
  }, [orders, selectedRowKeys, openGenerateDialog, mayGenerate]);

  const handleConfirmGenerateOutbound = useCallback(async () => {
    if (!mayGenerate || generatingRef.current || genOutOrders.length === 0) return;
    const current = new Map(orders.getAllRecords().map(row => [row._id, row]));
    const stale = genOutOrders.find(row => {
      const latest = current.get(row._id);
      return !latest || (latest.cancellationState && latest.cancellationState !== 'active')
        || !latest.needsOutbound || !isPendingShipmentStatus(latest.status) || latest.outboundRecordId
        || row.consignee !== latest.consignee || row.consigneePhone !== latest.consigneePhone
        || row.consigneeAddress !== latest.consigneeAddress;
    });
    if (stale) {
      MessagePlugin.warning(`订单 ${stale.serialNumber || stale._id} 状态或收件信息已变化，请重新选择`);
      return;
    }
    if (genOutOrders.length > 1 && (selectedRowKeys.length !== genOutOrders.length
      || genOutOrders.some(row => !selectedRowKeys.includes(row._id)))) {
      MessagePlugin.warning('选择已变化，请返回列表重新确认');
      return;
    }
    if (!genOutShippingMethod) { MessagePlugin.warning('请选择快递方式'); return; }
    generatingRef.current = true;
    setGenOutSubmitting(true);
    try {
      const result = await orders.generateOutbound(genOutOrders.map(o => o._id), genOutShippingMethod, genOutRemark);
      if (result.success) {
        MessagePlugin.success(genOutOrders.length > 1 ? '已合并生成待出库单' : '已生成待出库单');
        setGenOutVisible(false);
        setGenOutOrders([]);
        setSelectedRowKeys([]);
      } else {
        MessagePlugin.error(result.errMsg || '生成出库单失败');
      }
    } finally {
      generatingRef.current = false;
      setGenOutSubmitting(false);
    }
  }, [genOutOrders, genOutShippingMethod, genOutRemark, orders, selectedRowKeys, mayGenerate]);

  const handleSelectShipRecord = useCallback((record: OutboundRecord) => {
    if (!record.trackingNumber) {
      MessagePlugin.warning('该发货记录没有快递单号');
      return;
    }
    setShipShippingFee('prepaid');
    setSelectedShipRecord(record);
  }, []);

  const handlePreviewShipPhotos = useCallback(async (record: OutboundRecord) => {
    const photos = record.phonePhotos || [];
    setShipPhotoTarget(record);
    setShipPhotoUrls([]);
    setShipPhotoVisible(true);

    if (photos.length === 0) return;

    setShipPhotoLoading(true);
    try {
      const urls = await getCloudFileURLs(photos);
      setShipPhotoUrls(urls);
    } catch (err) {
      MessagePlugin.error('发货照片加载失败: ' + String(err));
    } finally {
      setShipPhotoLoading(false);
    }
  }, []);

  const handleConfirmShipRecord = useCallback(async () => {
    if (!shipTarget || !selectedShipRecord) return;
    if (!selectedShipRecord.trackingNumber) {
      MessagePlugin.warning('该发货记录没有快递单号');
      return;
    }
    if (!shipShippingFee) {
      MessagePlugin.warning('请选择邮寄结算方式');
      return;
    }

    setShipUpdating(true);
    try {
      const success = await orders.updateOrder(shipTarget._id, {
        trackingNumber: selectedShipRecord.trackingNumber,
        status: 'shipped',
        shippingFee: shipShippingFee,
      });

      if (success) {
        MessagePlugin.success('发货信息已更新');
        setShipDialogVisible(false);
        setShipTarget(null);
        setShipRecords([]);
        setSelectedShipRecord(null);
        setShipShippingFee('prepaid');
      } else {
        MessagePlugin.error('更新订单发货信息失败');
      }
    } catch (err) {
      MessagePlugin.error('更新订单发货信息异常: ' + String(err));
    } finally {
      setShipUpdating(false);
    }
  }, [orders, selectedShipRecord, shipShippingFee, shipTarget]);

  const searchAfterSaleInboundRecords = useCallback(async (customerName: string, trackingNumber: string) => {
    const trimmedCustomerName = customerName.trim();
    const trimmedTrackingNumber = trackingNumber.trim();
    if (!trimmedCustomerName && !trimmedTrackingNumber) {
      MessagePlugin.warning('请输入客户名称或快递单号');
      return;
    }

    setAfterSaleInboundLoading(true);
    try {
      const currentUser = await getCurrentPermissionUserPayload().catch(() => null);
      const result = await callFunction<{ success?: boolean; data?: InboundRecord[]; errMsg?: string }>('queryRecords', {
        data: {
          type: 'inbound',
          customerName: trimmedCustomerName || undefined,
          trackingNumber: trimmedTrackingNumber || undefined,
          limit: 50,
          cursor: null,
          currentUser,
        },
      });
      if (result.success === false) {
        throw new Error(result.errMsg || '查询入库记录失败');
      }

      const records = (result.data || []).sort((a, b) => {
        const aTime = new Date(a.inboundDate || a.createTime?.$date || 0).getTime();
        const bTime = new Date(b.inboundDate || b.createTime?.$date || 0).getTime();
        return bTime - aTime;
      });
      setAfterSaleInboundRecords(records);
      if (records.length === 0) {
        MessagePlugin.warning('未找到匹配的入库记录');
      }
    } catch (err) {
      MessagePlugin.error('查询入库记录失败: ' + String(err));
    } finally {
      setAfterSaleInboundLoading(false);
    }
  }, []);

  const handleAfterSaleInboundOpen = useCallback((record: OrderRecord) => {
    if (!shouldShowAfterSaleInboundConfirm(record)) {
      MessagePlugin.warning('仅租后发货且未入库的订单可确认回库');
      return;
    }

    const customerName = record.customerName || '';
    const trackingNumber = '';
    setAfterSaleInboundTarget(record);
    setAfterSaleInboundCustomerName(customerName);
    setAfterSaleInboundTrackingNumber(trackingNumber);
    setAfterSaleInboundRecords([]);
    setAfterSaleInboundVisible(true);
    searchAfterSaleInboundRecords(customerName, trackingNumber);
  }, [searchAfterSaleInboundRecords]);

  const handleAfterSaleInboundSearch = useCallback(() => {
    searchAfterSaleInboundRecords(afterSaleInboundCustomerName, afterSaleInboundTrackingNumber);
  }, [afterSaleInboundCustomerName, afterSaleInboundTrackingNumber, searchAfterSaleInboundRecords]);

  const resetAfterSaleInboundDialog = useCallback(() => {
    setAfterSaleInboundVisible(false);
    setAfterSaleInboundTarget(null);
    setAfterSaleInboundCustomerName('');
    setAfterSaleInboundTrackingNumber('');
    setAfterSaleInboundRecords([]);
    setAfterSaleInboundLoading(false);
    setAfterSaleInboundUpdatingId(null);
  }, []);

  const handleConfirmAfterSaleInboundRecord = useCallback(async (record: InboundRecord) => {
    if (!afterSaleInboundTarget || afterSaleInboundUpdatingId) return;
    if (!record.trackingNumber) {
      MessagePlugin.warning('该入库记录没有快递单号，无法确认回库');
      return;
    }
    if (!window.confirm(`确认使用快递单号「${record.trackingNumber}」将此订单标记为已入库吗？`)) return;

    setAfterSaleInboundUpdatingId(record._id);
    try {
      const success = await orders.updateOrder(afterSaleInboundTarget._id, {
        returnStatus: 'returned',
        returnTrackingNumbers: record.trackingNumber,
      });

      if (success) {
        MessagePlugin.success('售后回库已确认');
        resetAfterSaleInboundDialog();
      } else {
        MessagePlugin.error('更新订单回库状态失败');
      }
    } catch (err) {
      MessagePlugin.error('更新订单回库状态异常: ' + String(err));
    } finally {
      setAfterSaleInboundUpdatingId(null);
    }
  }, [afterSaleInboundTarget, afterSaleInboundUpdatingId, orders, resetAfterSaleInboundDialog]);

  /** 编辑向导 — 上一步 */
  const handleEditPrev = () => setEditStep(prev => Math.max(prev - 1, 1));

  const handleEditSave = async () => {
    if (savingRef.current) return;
    if (!mayEdit) { MessagePlugin.warning('没有订单编辑权限，请联系管理员'); return; }
    savingRef.current = true;
    setSaving(true);
    try {
      // 上传新增附件到云存储
      const newAttachments: OrderAttachment[] = [];
      for (const file of editAttachFiles) newAttachments.push(await uploadAttachment(file));
      const allAttachments = [...editForm.attachments, ...newAttachments];

      const original = editOriginal.current;
      if (!original || original._id !== editId) throw new Error('请重新打开要编辑的订单');
      const shipmentFields = editOutboundLocked
        ? { status: original.status, shippingFee: editForm.shippingFee, trackingNumber: original.trackingNumber }
        : getEffectiveShipmentFields(editForm);
      const updateData: Omit<OrderRecord, '_id' | 'createTime'> = {
        serialNumber: editForm.serialNumber,
        date: editForm.date,
        orderSource: editForm.orderSource,
        orderAttribute: editForm.orderAttribute,
        orderType: editForm.orderType,
        salesChannel: editForm.salesChannel,
        salesperson: editForm.salesperson,
        channelCategory: editForm.channelCategory,
        onlineOrderNumber: editForm.onlineOrderNumber,
        customerName: editForm.customerName,
        ...(editForm.customerSelectionMode ? {
          customerSelectionMode: editForm.customerSelectionMode,
          customerId: editForm.customerId,
          customerAliasId: editForm.customerAliasId,
          recipientProfileId: editForm.recipientProfileId,
          customerLinkExpected: (() => {
            const original = JSON.parse(editInitialRef.current) as OrderFormData;
            return { customerId: original.customerId, customerAliasId: original.customerAliasId, recipientProfileId: original.recipientProfileId };
          })(),
        } : {}),

        products: editForm.products.map(serializeProductForSave),
        // 收款在订单级；清空旧扁平货品字段，避免与 products 并存产生歧义
        ...serializeOrderPayment(editForm),
        brand: '',
        productName: '',
        specification: '',
        quantity: 0,
        unitPrice: 0,
        amount: 0,
        trackingNumber: shipmentFields.trackingNumber,
        consignee: editForm.consignee.trim(),
        consigneePhone: editForm.consigneePhone.trim(),
        consigneeAddress: editForm.consigneeAddress.trim(),
        shippingFee: shipmentFields.shippingFee,
        status: shipmentFields.status,
        customerRemark: editForm.customerRemark,
        ...serializeTransferProducts(editForm.transferProducts),
        attachments: allAttachments,
        returnStatus: editForm.returnStatus || '',
        returnTrackingNumbers: editForm.returnTrackingNumbers || '',
        needsOutbound: editOutboundLocked ? original.needsOutbound : editForm.needsOutbound,
      };

      let updateError = '';
      const success = await orders.updateOrder(editId, updateData, message => { updateError = message; }, original);
      if (success) {
        MessagePlugin.success('修改订单成功');
        setEditVisible(false);
        setEditStep(1);
        setEditAttachFiles([]);
      } else {
        MessagePlugin.error(updateError || '修改失败');
      }
    } catch (err) {
      MessagePlugin.error('修改异常: ' + String(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const fullColumns = useMemo(() => [
    ...(mayGenerate ? [{ colKey: 'row-select', type: 'multiple' as const, width: 42,
      checkProps: ({ row }: { row: OrderRecord }) => ({ disabled: !!outboundBlockReason(row), title: outboundBlockReason(row) }) }] : []),
    { colKey: 'serialNumber', title: '序号', width: 72 },
    { colKey: 'onlineOrderNumber', title: '网店订单号', width: 165, cell: ({ row }: { row: OrderRecord }) =>
      <CopyableText label="网店订单号" value={row.onlineOrderNumber} /> },
    { colKey: 'date', title: '日期', width: 100, cell: ({ row }: { row: OrderRecord }) => formatDate(row.date, false) },
    { colKey: 'orderType', title: '订单类型', width: 90, cell: ({ row }: { row: OrderRecord }) => getDictLabel(ORDER_TYPE_MAP, row.orderType) || '-' },
    {
      colKey: 'orderSource', title: '订单来源', width: 90,
      cell: ({ row }: { row: OrderRecord }) => getDictLabel(ORDER_SOURCE_MAP, row.orderSource) || '-',
    },
    { colKey: 'salesChannel', title: '销售渠道', width: 90, cell: ({ row }: { row: OrderRecord }) => getDictLabel(SALES_CHANNEL_MAP, row.salesChannel) || '-' },
    { colKey: 'salesperson', title: '人员', width: 60, cell: ({ row }: { row: OrderRecord }) => row.salesperson || '-' },
    { colKey: 'customerName', title: '客户名称', width: 145, cell: ({ row }: { row: OrderRecord }) => (
      <div>{row.customerName}
        {!!row.afterSaleReturns?.length && <button className="block text-xs text-blue-600 mt-1 text-left" onClick={event => {
          event.stopPropagation();
          setReturnOrder(row);
        }}><StatusPill theme="warning" label={`退货 · ${orderReturnProgress(row.afterSaleReturns)}`} /></button>}
        {!!row.afterSaleReshipOrderIds?.length && <button className="block text-xs text-indigo-600 mt-0.5 text-left" onClick={event => {
          event.stopPropagation();
          setReturnOrder(row);
        }}>换机补发 · {row.afterSaleReshipOrderIds.length} 单</button>}
        {row.afterSaleSourceOrderId && (
          <span className="block text-xs text-gray-500 mt-0.5">
            换机补发 · 原单 #{row.afterSaleSourceSerialNumber || '-'}
          </span>
        )}
      </div>
    ) },
    { colKey: 'orderAttribute', title: '订单属性', width: 80, cell: ({ row }: { row: OrderRecord }) => getDictLabel(ORDER_ATTRIBUTE_MAP, row.orderAttribute) || '-' },
    { colKey: 'trackingNumber', title: '快递单号', width: 160, cell: ({ row }: { row: OrderRecord }) => <CopyableText label="快递单号" value={row.trackingNumber} /> },
    {
      colKey: 'productInfo', title: '货品名称/规格', width: 160,
      cell: ({ row }: { row: OrderRecord }) => {
        const items = getOrderProducts(row).filter(item => item.productName || item.brand);
        if (items.length === 0) return '-';
        return (
          <div>
            {items.map((item, index) => {
              const spec = item.specification && item.specification !== '默认' ? ` ${item.specification}` : '';
              const label = item.productName ? `${getProductLabel(item.productName)}${spec}` : getBrandLabel(item.brand);
              return <div key={index}>{label || '-'}{item.productName && item.brand && <small>{getBrandLabel(item.brand)}</small>}</div>;
            })}
          </div>
        );
      },
    },
    { colKey: 'quantity', title: '数量', width: 60, cell: ({ row }: { row: OrderRecord }) => getOrderTotalQuantity(row) || '-' },
    { colKey: 'amount', title: '金额', width: 116, align: 'right' as const, cell: ({ row }: { row: OrderRecord }) => displayOrderAmount(row) },
    {
      colKey: 'status', title: '订单状态', width: 80,
      cell: ({ row }: { row: OrderRecord }) => {
        if (row.cancellationState && row.cancellationState !== 'active') return <StatusPill theme="default" label={row.cancellationState === 'cancelled' ? '已撤销' : '撤销中'} />;
        if (row.afterSaleReshipCancellationTaskId) return <StatusPill theme="default" label="补发已取消" />;
        const theme = STATUS_TAG_THEME[row.status] || 'default';
        const isUnreceived = hasUnreceivedPayment(row);
        const isUnreturned = needsReturnFollowUp(row);
        return (
          <div>
            <StatusPill theme={theme} label={getDictLabel(ORDER_STATUS_MAP, row.status) || '--'} />
            {isUnreceived && (
              <div className="mt-1 flex items-center gap-1 text-[11px] text-red-600">
                <span className="w-1 h-1 rounded-full bg-red-600" />未收款
              </div>
            )}
            {isUnreturned && (
              <div className="mt-1 flex items-center gap-1 text-[11px] text-red-600">
                <span className="w-1 h-1 rounded-full bg-red-600" />未退回
              </div>
            )}
          </div>
        );
      },
    },
    {
      colKey: 'op', title: '操作', width: 162, fixed: 'right' as const,
      cell: ({ row }: { row: OrderRecord }) => (
        <div className="flex gap-1 flex-wrap">
          <Button variant="text" theme="primary" size="small"
            onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleDetail(row); }}>
            详情
          </Button>
          {mayEdit && (!row.cancellationState || row.cancellationState === 'active') && isPendingShipmentStatus(row.status) && (
            <Button variant="text" theme="primary" size="small"
              onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleShipOpen(row); }}>
              发货
            </Button>
          )}
          {(!row.cancellationState || row.cancellationState === 'active') && <Dropdown
            trigger="click"
            options={((): DropdownOption[] => {
              // 按业务场景分组，最后一项的 divider 会显示在该组下方。
              const basicActions: DropdownOption[] = [
                { content: '简介', value: 'introduction' },
                ...(mayEdit ? [{ content: '编辑', value: 'edit' }] : []),
                ...(isRenewalEligible(row) && can('orders:create') ? [{ content: '续租', value: 'renewal' }] : []),
                ...(isRental2TransferEligible(row) && can('orders:create') ? [
                  { content: '部分转租赁2', value: 'partialRental2Transfer' },
                  { content: '全部转租赁2', value: 'fullRental2Transfer' },
                ] : []),
                ...(can('orders:create') ? [{ content: '复制订单', value: 'copy' }] : []),
              ];
              const deliveryActions: DropdownOption[] = [
                ...(mayGenerate && !outboundBlockReason(row) ? [{ content: '生成出库单', value: 'generateOutbound' }] : []),
                ...(mayEdit ? [{ content: '修改快递单号', value: 'manualTracking' }] : []),
                ...(row.outboundRecordId ? [{ content: '出库单', value: 'viewOutbound' }] : []),
              ];
              const afterSaleActions: DropdownOption[] = [
                ...((mayEdit || mayCreate) && canRegisterReturn(row) ? [{ content: '退货 / 换机', value: 'saleReturn' }] : []),
                ...(mayEdit && shouldShowAfterSaleInboundConfirm(row) ? [{ content: '售后回库确认', value: 'afterSaleInbound' }] : []),
              ];
              const actionGroups = [
                basicActions,
                deliveryActions,
                afterSaleActions,
                can('orders:cancel') ? [{ content: cancellationLabel(row), value: 'cancel', theme: 'error' as const }] : [],
              ].filter(group => group.length > 0);

              return actionGroups.flatMap((group, groupIndex) => group.map((item, itemIndex) => ({
                ...item,
                divider: itemIndex === group.length - 1 && groupIndex < actionGroups.length - 1,
              })));
            })()}
            onClick={(item: DropdownOption) => {
              if (item.value === 'introduction') handleIntroduction(row);
              if (item.value === 'renewal') handleRenewalOpen(row);
              if (item.value === 'partialRental2Transfer') handleRental2TransferOpen(row, 'partial');
              if (item.value === 'fullRental2Transfer') handleRental2TransferOpen(row, 'full');
              if (item.value === 'copy') handleCopyOpen(row);
              if (item.value === 'edit') handleEditOpen(row);
              if (item.value === 'saleReturn') setReturnOrder(row);
              if (item.value === 'manualTracking') handleManualTrackingOpen(row);
              if (item.value === 'generateOutbound') handleGenerateOutboundOpen(row);
              if (item.value === 'viewOutbound') handleViewOutbound(row);
              if (item.value === 'afterSaleInbound') handleAfterSaleInboundOpen(row);
              if (item.value === 'cancel') setCancelTarget(row);
            }}
          >
            <Button variant="text" theme="primary" size="small"
              onClick={(e: React.MouseEvent) => e.stopPropagation()}>
              更多
            </Button>
          </Dropdown>}
          {row.cancellationTaskId && can('orders:cancel') && <Button variant="text" size="small" onClick={() => setCancelTarget(row)}>撤销记录</Button>}
        </div>
      ),
    },
  ], [handleDetail, handleViewOutbound, handleIntroduction, handleRenewalOpen, handleRental2TransferOpen, handleCopyOpen, handleEditOpen, handleManualTrackingOpen, handleShipOpen, handleGenerateOutboundOpen, handleAfterSaleInboundOpen, can, mayCreate, mayEdit, mayGenerate, ORDER_SOURCE_MAP, ORDER_TYPE_MAP, SALES_CHANNEL_MAP, ORDER_ATTRIBUTE_MAP, ORDER_STATUS_MAP]);

  const columns = useMemo(() => view === 'full' ? fullColumns : groupedColumns(fullColumns, hidden, narrow, condensed), [fullColumns, hidden, view, narrow, condensed]);
  const [pageSort, setPageSort] = useState('');
  const pageRecords = orders.getPageRecords(orders.currentPage);
  const displayRecords = pageSort
    ? [...pageRecords].sort((a, b) => (Number(a.serialNumber) - Number(b.serialNumber)) * (pageSort === 'asc' ? 1 : -1))
    : pageRecords;
  const pendingCustomerArchives = displayRecords.filter(record => record.customerArchiveRequested && !record.customerId && record.customerLinkStatus !== 'ignored');
  const hasLoadedNextPage = orders.currentPage * PAGE_SIZE < orders.records.length;
  const canGoNextPage = hasLoadedNextPage || orders.hasMore;
  const handlePrevPage = useCallback(() => {
    orders.setCurrentPage(orders.currentPage - 1);
  }, [orders]);
  const handleNextPage = useCallback(() => {
    if (hasLoadedNextPage) {
      orders.setCurrentPage(orders.currentPage + 1);
      return;
    }
    orders.fetchRecords(orders.cursor);
  }, [hasLoadedNextPage, orders]);

  return (
    <div className="orders-workspace space-y-4" data-view={view}>
      {can('customers:write') && pendingCustomerArchives.length > 0 && <details className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
        <summary className="cursor-pointer">本页有 {pendingCustomerArchives.length} 单客户档案待补建，订单已保存</summary>
        <div className="mt-2 space-y-2">{pendingCustomerArchives.map(record =>
          <OrderCustomerArchiveRetry key={record._id} orderId={record._id} serialNumber={record.serialNumber}
            onComplete={() => { void orders.fetchRecords(null, orders.filters); }} />)}</div>
      </details>}
      <PageHeader title="订单管理" summary={orders.loading ? "正在查询订单…" : orders.failed ? "订单查询失败" : `当前筛选共 ${orders.totalRecords} 条订单`}>
        {mayGenerate && !!selectedRowKeys.length && <>
          <span className="text-sm text-muted">本页已选 {displayRecords.filter(row => selectedRowKeys.includes(row._id)).length} 条，共 {selectedRowKeys.length} 条</span>
          <Button variant="text" onClick={() => setSelectedRowKeys([])}>清空选择</Button>
        </>}
        {mayGenerate && selectedRowKeys.length >= 2 && (
          <Button theme="primary" variant="outline" disabled={orders.loading || !!orders.failed} onClick={handleMergeGenerateOpen}>
            合并生成出库单（{selectedRowKeys.length}）
          </Button>
        )}
        {mayCreate && <><Button theme="primary" icon={<Plus size={16} />} onClick={handleAddOpen}>
          新增订单
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls"
          className="hidden"
          title="导入订单 Excel"
          aria-label="导入订单 Excel"
          onChange={handleFileSelect}
        />
        <Dropdown
          options={[
            { content: '导入 Excel', value: 'import' },
            { content: '导出 Excel', value: 'export' },
          ]}
          onClick={(item: DropdownOption) => {
            if (item.value === 'import') fileInputRef.current?.click();
            else handleExport();
          }}
        >
          <Button theme="default" icon={<Upload size={16} />}>导入 / 导出</Button>
        </Dropdown></>}
        {!mayCreate && <Button variant="outline" onClick={handleExport}>导出 Excel</Button>}
      </PageHeader>
      {orders.failed && <div role="alert" className="flex items-center gap-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
        {orders.failed.message} {orders.loaded && `仍显示上次查询结果，第 ${orders.currentPage} 页`}
        <Button variant="outline" loading={orders.loading} onClick={async () => {
          const failure = orders.failed;
          if (!failure) return;
          const result = await orders.fetchRecords(failure.cursor, failure.filters);
          if (!result) return;
          if (failure.filters.outboundRecordId && !failure.cursor && result.records.length === 1 && !result.hasMore) {
            handleDetail(result.records[0]);
          }
          if (!failure.filters.orderId) return;
          const target = result.records.find(row => row._id === failure.filters.orderId);
          if (target) handleDetail(target);
          else MessagePlugin.warning('未找到对应的关联订单');
        }}>重试</Button>
      </div>}

      {returnOrder && (
        <SaleReturnDialog
          order={returnOrder}
          productModelBrands={productModels.brands}
          onClose={() => setReturnOrder(null)}
          onChanged={() => { void orders.fetchRecords(null, orders.filters); }}
          onViewOrder={reship => { setReturnOrder(null); handleDetail(reship); }}
          onViewOutbound={reship => { setReturnOrder(null); void handleViewOutbound(reship); }}
          onCancelOrder={reship => { setReturnOrder(null); setCancelTarget(reship); }}
        />
      )}

      {/* 筛选栏 */}
      <FilterCard onSearch={handleSearch} mobileCount={Object.values(orders.filters).filter(Boolean).length} forceOpen={!!(filters.orderId || filters.outboundRecordId)}>
        {(filters.orderId || filters.outboundRecordId) && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-blue-700">
            <span>
              {filters.orderId
                ? '当前显示指定订单。修改条件并查询可退出定位。'
                : '仅显示该出库记录的关联订单。'}
            </span>
            <Button size="small" variant="text" theme="primary" onClick={handleReset}>退出关联查看</Button>
          </div>
        )}
        <div className="grid grid-cols-2 items-end gap-3 lg:grid-cols-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(17.5rem,1.8fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
          <div className="min-w-0">
            <label className="block text-xs text-gray-500 mb-1">网店订单号</label>
            <Input placeholder="请输入网店订单号" value={filters.onlineOrderNumber || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, onlineOrderNumber: val as string }))} />
          </div>
          <div className="min-w-0">
            <label className="block text-xs text-gray-500 mb-1">客户名称</label>
            <Input placeholder="请输入客户名称" value={filters.customerName || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, customerName: val as string }))} />
          </div>
          <div className="min-w-0 col-span-2 lg:col-span-1">
            <label className="block text-xs text-gray-500 mb-1">日期</label>
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1">
              <input type="date" className="order-filter-date-input w-full min-w-0 px-3 border border-gray-300 text-sm focus:outline-none focus:border-blue-500"
                aria-label="开始日期" title="开始日期"
                value={filters.startDate || ''}
                onChange={(e) => setFilters(prev => ({ ...prev, startDate: e.target.value }))} />
              <span className="text-muted text-xs">至</span>
              <input type="date" className="order-filter-date-input w-full min-w-0 px-3 border border-gray-300 text-sm focus:outline-none focus:border-blue-500"
                aria-label="结束日期" title="结束日期"
                value={filters.endDate || ''}
                onChange={(e) => setFilters(prev => ({ ...prev, endDate: e.target.value }))} />
            </div>
          </div>
          <div className="min-w-0">
            <label className="block text-xs text-gray-500 mb-1">订单类型</label>
            <Select placeholder="请选择订单类型" value={filters.orderType || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, orderType: val as string }))}
              options={ORDER_TYPE_OPTIONS} />
          </div>
          <div className="min-w-0">
            <label className="block text-xs text-gray-500 mb-1">订单状态</label>
            <Select placeholder="请选择订单状态" value={filters.status || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, status: val as string }))}
              options={FILTER_ORDER_STATUS_OPTIONS} />
          </div>
          <div className="flex flex-wrap items-end gap-2 col-span-2 lg:col-span-1 xl:justify-end xl:flex-nowrap">
            <Button theme="primary" icon={<Search size={16} />} disabled={orders.loading} onClick={handleSearch}>查询</Button>
            <Button variant="outline" icon={<RotateCcw size={16} />} onClick={handleReset}>重置</Button>
            <Button variant="text" theme="primary" onClick={() => setShowMoreFilters(v => !v)}>
              {showMoreFilters ? '收起筛选 ▴' : `更多筛选${moreFilterCount > 0 ? `(${moreFilterCount})` : ''} ▾`}
            </Button>
          </div>
        </div>

        {showMoreFilters && (
          <div className="flex flex-wrap gap-3 items-end mt-3 pt-3 border-t border-dashed border-gray-200">
            <div>
              <label className="block text-xs text-gray-500 mb-1">撤销状态</label>
              <Select value={filters.cancellationState || 'current'} onChange={v => setFilters(prev => ({ ...prev, cancellationState: String(v) }))}
                options={[{ label: '当前订单', value: 'current' }, { label: '已撤销', value: 'cancelled' }, { label: '撤销中', value: 'cancelling' }, { label: '全部历史', value: 'all' }]} />
            </div>
            <div className="w-40">
              <label className="block text-xs text-gray-500 mb-1">序号</label>
              <Input type="number" placeholder="请输入序号" value={filters.serialNumber || ''}
                onChange={(val) => setFilters(prev => ({ ...prev, serialNumber: val as string }))} />
            </div>
            <div className="w-40">
              <label className="block text-xs text-gray-500 mb-1">人员</label>
              <Select placeholder="请选择人员" value={filters.salesperson || ''}
                onChange={(val) => setFilters(prev => ({ ...prev, salesperson: val as string }))}
                options={FILTER_SALESPERSON_OPTIONS} />
            </div>
            <div className="w-40">
              <label className="block text-xs text-gray-500 mb-1">异常状态</label>
              <Select placeholder="请选择异常状态" value={filters.abnormalStatus || ''}
                onChange={(val) => setFilters(prev => ({ ...prev, abnormalStatus: val as string }))}
                options={[
                  { label: '全部', value: '' },
                  { label: '未收款', value: 'unreceived' },
                  { label: '未退回入库', value: 'unreturned' },
                ]} />
            </div>
          </div>
        )}
      </FilterCard>

      <DataTableCard toolbar={<>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold text-ink">订单列表</h2>
          <select aria-label="本页排序" className="rounded-md border border-line px-2 py-1 text-[13px]" value={pageSort}
            onChange={event => setPageSort(event.target.value)}>
            <option value="">默认排序</option>
            <option value="desc">本页序号降序</option>
            <option value="asc">本页序号升序</option>
          </select>
          {filtersChanged && !orders.loading && <span role="status" className="text-xs text-amber-800">条件已修改，查询后生效</span>}
        </div>
        {toolbar}
      </>} pagination={<>
          <Button size="small" variant="outline" disabled={orders.currentPage <= 1}
            onClick={handlePrevPage}>
            上一页
          </Button>
          <span className="text-sm text-gray-500">第 {orders.currentPage} 页</span>
          <Button size="small" variant="outline" disabled={!canGoNextPage || orders.loading || !!orders.failed}
            onClick={handleNextPage}>
            下一页
          </Button>
          {orders.loaded && <span className="page-total text-sm tabular-nums text-muted">共 {orders.totalRecords} 条</span>}
        </>}>
        <Table
          data={displayRecords}
          empty={orders.failed ? '查询失败，请重试' : filters.outboundRecordId ? '未找到符合条件的关联订单' : '暂无订单'}
          columns={columns}
          size="small"
          loading={orders.loading}
          rowKey="_id"
          tableLayout="fixed"
          selectedRowKeys={selectedRowKeys}
          onSelectChange={(keys: Array<string | number>) => {
            if (orders.failed || orders.loading) return;
            const pageIds = new Set(displayRecords.map(row => row._id));
            setSelectedRowKeys(previous => [...new Set([...previous.filter(id => !pageIds.has(String(id))), ...keys.filter(key => displayRecords.some(row => row._id === key && !outboundBlockReason(row)))])]);
          }}
          hover
          stripe
          rowClassName={({ row }: { row: OrderRecord }) => {
            const isUnreceived = hasUnreceivedPayment(row);
            const isUnreturned = needsReturnFollowUp(row);
            return (isUnreceived || isUnreturned) ? 'order-row-unreceived' : '';
          }}
        />
      </DataTableCard>

      {/* 简介预览弹窗 */}
      <Dialog
        header="简介预览"
        visible={introductionVisible}
        onClose={handleCloseIntroduction}
        width="620px"
        footer={(
          <div className="flex justify-end gap-2">
            <Button onClick={handleCloseIntroduction}>关闭</Button>
            <Button theme="primary" onClick={() => copyIntroductionText(introductionText)}>复制简介</Button>
          </div>
        )}
      >
        <pre className="min-h-40 whitespace-pre-wrap break-words rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm leading-7 text-gray-800 select-text">
          {introductionText}
        </pre>
        {(introductionAttachmentsLoading || introductionAttachments.length > 0) && (
          <div className="mt-4">
            <div className="mb-2 text-sm font-medium text-gray-700">订单附件</div>
            <div className="space-y-2">
              {introductionAttachments.map(attachment => (
                <div key={attachment.fileID} className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white px-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm text-gray-700">{attachment.fileName}</span>
                  <div className="flex shrink-0 gap-2">
                    {isClipboardImage(attachment.fileName) && (
                      <Button
                        size="small"
                        variant="outline"
                        loading={copyingIntroductionAttachmentId === attachment.fileID}
                        disabled={!attachment.tempFileURL}
                        onClick={() => handleCopyIntroductionAttachment(attachment)}
                      >
                        复制图片
                      </Button>
                    )}
                    <Button
                      size="small"
                      variant="outline"
                      disabled={!attachment.tempFileURL}
                      onClick={() => handleDownloadIntroductionAttachment(attachment)}
                    >
                      下载附件
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            {introductionAttachmentsLoading && <p className="mt-2 text-xs text-muted">正在加载附件...</p>}
            {!introductionAttachmentsLoading && (
              <p className="mt-2 text-xs text-muted">图片复制后可直接粘贴到微信；文档请下载后拖入微信发送。</p>
            )}
          </div>
        )}
      </Dialog>

      <Drawer header="订单详情" visible={detailVisible} onClose={closeDetail} size="min(1170px, 96vw)" destroyOnClose closeOnEscKeydown
        footer={<div className="flex flex-wrap justify-end gap-2">
          {currentRecord && (mayEdit || mayCreate) && canRegisterReturn(currentRecord) && <Button variant="outline" onClick={() => { closeDetail(); setReturnOrder(currentRecord); }}>退货 / 换机</Button>}
          {currentRecord && can('orders:cancel') && <Button variant="outline" onClick={() => { closeDetail(); setCancelTarget(currentRecord); }}>{cancellationLabel(currentRecord)}</Button>}
          {currentRecord && <>
            <Button variant="outline" onClick={() => copyIntroductionText(buildOrderIntroduction(currentRecord, SALES_CHANNEL_MAP))}>复制简介</Button>
            {(!currentRecord.cancellationState || currentRecord.cancellationState === 'active') && <>
              {mayEdit && <Button variant="outline" onClick={() => { closeDetail(); handleEditOpen(currentRecord); }}>编辑</Button>}
              {mayGenerate && !outboundBlockReason(currentRecord) && <Button theme="primary" onClick={() => { closeDetail(); handleGenerateOutboundOpen(currentRecord); }}>生成出库单</Button>}
              {mayEdit && isPendingShipmentStatus(currentRecord.status) && <Button variant={mayGenerate && !outboundBlockReason(currentRecord) ? 'outline' : 'base'} theme="primary" onClick={() => { closeDetail(); handleShipOpen(currentRecord); }}>发货</Button>}
            </>}
          </>}
          <Button variant="outline" onClick={closeDetail}>关闭</Button>
        </div>}>
        {currentRecord && (
          <OrderSplit records={displayRecords} current={currentRecord} statuses={ORDER_STATUS_MAP} needsReturn={needsReturnFollowUp} onSelect={handleDetail}>
          <div className="space-y-3 text-sm tabular-nums">
            <div className="flex items-center justify-between rounded-xl bg-blue-50 p-4">
              <div><strong>#{currentRecord.serialNumber}　{currentRecord.customerName || '—'}</strong>
                <div><CopyableText label="网店订单号" value={currentRecord.onlineOrderNumber} /></div>
              </div>
              <div><span className="text-xs text-muted">订单金额</span><p className="text-2xl font-semibold text-ink">{displayOrderAmount(currentRecord)}</p></div>
              <StatusPill theme={STATUS_TAG_THEME[currentRecord.status] || 'default'} label={getDictLabel(ORDER_STATUS_MAP, currentRecord.status) || '--'} />
            </div>
            <section className="glass-card p-4 detail-grid">
              <h3 className="mb-2 font-semibold">订单信息</h3>
              {currentRecord.cancellationState && currentRecord.cancellationState !== 'active' && <DetailRow label="撤销状态" value={currentRecord.cancellationState === 'cancelled' ? '已撤销' : '撤销中'} />}
              <DetailRow label="客户名称" value={currentRecord.customerName} />
              <DetailRow label="序号" value={currentRecord.serialNumber} />
              <DetailRow label="日期" value={formatDate(currentRecord.date, false)} />
              <DetailRow label="订单来源" value={getDictLabel(ORDER_SOURCE_MAP, currentRecord.orderSource)} />
              <DetailRow label="订单属性" value={getDictLabel(ORDER_ATTRIBUTE_MAP, currentRecord.orderAttribute)} />
              <DetailRow label="订单类型" value={getDictLabel(ORDER_TYPE_MAP, currentRecord.orderType)} />
              {currentRecord.afterSaleSourceOrderId && (
                <DetailRow
                  label="来源订单"
                  value={(
                    <Button
                      variant="text"
                      theme="primary"
                      size="small"
                      onClick={() => handleAfterSaleSourceOpen(currentRecord)}
                    >
                      序号 {currentRecord.afterSaleSourceSerialNumber || '-'}
                    </Button>
                  )}
                />
              )}
              {currentRecord.renewalSourceOrderId && (
                <DetailRow label="续租来源订单" value={`序号 ${currentRecord.renewalSourceSerialNumber || '-'}`} />
              )}
              {currentRecord.rental2TransferSourceOrderId && (
                <DetailRow
                  label="转租赁2来源订单"
                  value={`序号 ${currentRecord.rental2TransferSourceSerialNumber || '-'}（${currentRecord.rental2TransferMode === 'partial' ? '部分转换' : '全部转换'}）`}
                />
              )}
              <DetailRow label="销售渠道" value={getDictLabel(SALES_CHANNEL_MAP, currentRecord.salesChannel)} />
              <DetailRow label="人员" value={dictionaries.getLabel(DICT_CODES.salesperson, currentRecord.salesperson)} />
              <DetailRow label="渠道类别" value={getDictLabel(CHANNEL_CATEGORY_MAP, currentRecord.channelCategory)} />
              {currentRecord.channelCategory === 'platform' && <DetailRow label="网店订单号" value={currentRecord.onlineOrderNumber} />}
            </section>
            <section className="glass-card overflow-hidden">
              <h3 className="p-4 font-semibold">货品明细</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-[#F7F8FA] text-xs text-muted"><tr>
                    {['品牌', '货品名称', '规格', '数量', '单价', '金额'].map(label => <th className="px-3 py-2" key={label}>{label}</th>)}
                  </tr></thead>
                  <tbody>{getOrderProducts(currentRecord).map((product, index) => {
                    const showPayment = shouldShowProductPaymentFields(currentRecord.orderSource, currentRecord.orderType, currentRecord.orderAttribute, product.brand);
                    return <tr key={index} className="border-t border-line">
                      {[getBrandLabel(product.brand), getProductLabel(product.productName), product.specification, product.quantity,
                        showPayment && product.unitPrice != null ? formatCNY(product.unitPrice) : '—', showPayment && product.amount != null ? formatCNY(product.amount) : '—'
                      ].map((value, column) => <td key={column} className="px-3 py-2">{value ?? '—'}</td>)}
                    </tr>;
                  })}</tbody>
                </table>
              </div>
            </section>
            {(!!currentRecord.discounts?.length || shouldShowOrderPaymentSection({ ...currentRecord, products: getOrderProducts(currentRecord) })) && (
            <section className="glass-card p-4">
              <h3 className="mb-2 font-semibold">收款与优惠</h3>
              <DiscountDetails order={currentRecord} />
              {/* 收款在订单级；旧数据货品级收款由 getOrderPaymentSplits 自动折算展示 */}
              {shouldShowOrderPaymentSection({ ...currentRecord, products: getOrderProducts(currentRecord) }) && (() => {
                const splits = getOrderPaymentSplits(currentRecord);
                const text = splits.length === 0
                  ? '-'
                  : splits.length === 1
                    ? (splits[0].account || '-')
                    : splits.map(split => `${split.account || '-'} ${formatCNY(split.amount || 0)}`).join('；');
                return <DetailRow label="收款账户" value={text} />;
              })()}
            </section>
            )}
            <section className="glass-card p-4 detail-grid">
              <h3 className="mb-2 font-semibold">收件人及物流</h3>
              <DetailRow label="收货人名称" value={currentRecord.consignee} />
              <DetailRow label="收货人电话" value={currentRecord.consigneePhone} />
              <DetailRow label="收货人地址" value={currentRecord.consigneeAddress} />
              {currentRecord.status === 'shipped' && <DetailRow label="邮寄结算方式" value={getDictLabel(SHIPPING_FEE_MAP, currentRecord.shippingFee)} />}
              {currentRecord.status === 'shipped' && <DetailRow label="物流单号" value={currentRecord.trackingNumber} />}
              <DetailRow label="是否需要出库" value={currentRecord.needsOutbound == null ? '—' : currentRecord.needsOutbound ? '是' : '否'} />
              {currentRecord.outboundRecordId && <DetailRow label="出库记录" value={currentRecord.outboundRecordId} />}
              {!!currentRecord.afterSaleReturns?.length && <DetailRow label="退货进度" value={orderReturnProgress(currentRecord.afterSaleReturns)} />}
              {!!currentRecord.afterSaleReshipOrderIds?.length && <DetailRow label="换机补发" value={`${currentRecord.afterSaleReshipOrderIds.length} 单`} />}
            </section>
            <section className="glass-card p-4">
              <h3 className="mb-2 font-semibold">备注与售后</h3>
              <DetailRow label="客服备注" value={currentRecord.customerRemark} />
              {/* 归还状态（租后发货/租后退货） */}
              {(currentRecord.orderType === 'postRentalShip' || currentRecord.orderType === 'postRentalReturn') && !isRental2ReshipOrder(currentRecord) && currentRecord.returnStatus && (
                <>
                  <DetailRow label="归还状态" value={getDictLabel(RETURN_STATUS_MAP, currentRecord.returnStatus)} />
                  {currentRecord.returnStatus === 'inTransit' && (
                    <DetailRow label="归还物流单号" value={currentRecord.returnTrackingNumbers || '-'} />
                  )}
                </>
              )}
              {/* 转租赁2多组展示 */}
              {(() => {
                let items: TransferProductItem[] = [];
                if (currentRecord.transferItems) {
                  try { items = JSON.parse(currentRecord.transferItems); } catch { /* ignore */ }
                }
                if (items.length === 0 && (currentRecord.transferBrand || currentRecord.transferProductName)) {
                  items = [{
                    brand: currentRecord.transferBrand || '',
                    productName: currentRecord.transferProductName || '',
                    specification: currentRecord.transferSpecification || '',
                    paidPeriod: currentRecord.paidPeriod || 0,
                    paidRent: currentRecord.paidRent || 0,
                  }];
                }
                if (items.length > 0) {
                  return items.map((t, i) => (
                    <div key={i} className="border-l-2 border-blue-300 pl-3 my-1">
                      {items.length > 1 && <div className="text-xs text-blue-500 font-medium mb-1">转租赁2 - 第{i + 1}组</div>}
                      <DetailRow label="转租赁2品牌" value={getBrandLabel(t.brand)} />
                      <DetailRow label="转租赁2货品名称" value={getProductLabel(t.productName)} />
                      <DetailRow label="转租赁2规格" value={t.specification} />
                      <DetailRow label="已交租期" value={t.paidPeriod || '-'} />
                      <DetailRow label="已交租金" value={t.paidRent ? formatCNY(t.paidRent) : '—'} />
                    </div>
                  ));
                }
                return null;
              })()}
            </section>
            <section className="glass-card p-4">
              <h3 className="mb-2 font-semibold">附件</h3>
              {currentRecord.attachments?.length ? <>
                <p>{currentRecord.attachments.map(item => item.fileName).join('、')}</p>
                <Button variant="text" theme="primary" onClick={() => { closeDetail(); handleIntroduction(currentRecord); }}>简介与附件</Button>
              </> : '无附件'}
            </section>
          </div>
          </OrderSplit>
        )}
      </Drawer>

      {/* 关联出库单详情弹窗 */}
      <Dialog
        header="关联出库单"
        visible={outboundDetailVisible}
        onClose={() => { setOutboundDetailVisible(false); setOutboundDetail(null); }}
        width="560px"
        footer={<Button onClick={() => { setOutboundDetailVisible(false); setOutboundDetail(null); }}>关闭</Button>}
      >
        {outboundDetailLoading ? (
          <div className="py-8 text-center text-muted">正在查询出库单...</div>
        ) : !outboundDetail ? (
          <div className="py-8 text-center text-muted">未找到关联的出库单（可能已被删除）</div>
        ) : (
          <div className="space-y-2 text-sm">
            <DetailRow label="出库状态" value={(() => {
              const status = OUTBOUND_STATUS_LABELS[outboundDetail.outboundStatus || ''];
              return status
                ? <StatusPill theme={status.theme} label={status.label} />
                : <StatusPill theme="success" label="已出库" />;
            })()} />
            <DetailRow label="出库时间" value={formatDate(outboundDetail.outboundDate, 'record')} />
            <DetailRow label="收件人" value={outboundDetail.consignee || outboundDetail.customerName || '-'} />
            {outboundDetail.shippingMethod && <DetailRow label="快递方式" value={getDictLabel(SHIPPING_FEE_MAP, outboundDetail.shippingMethod)} />}
            <DetailRow label="快递单号" value={outboundDetail.trackingNumber || '-'} />
            <DetailRow label="手机型号" value={formatPhoneModels(outboundDetail.phoneModels)} />
            <DetailRow label="出库数量" value={getOutboundPhoneTotal(outboundDetail) || '-'} />
            {outboundDetail.remark && <DetailRow label="备注" value={outboundDetail.remark} />}
            {(outboundDetail.phonePhotos?.length || 0) > 0 && (
              <div className="pt-2">
                <Button size="small" variant="outline" onClick={() => handlePreviewShipPhotos(outboundDetail)}>
                  查看照片（{outboundDetail.phonePhotos?.length}）
                </Button>
              </div>
            )}
          </div>
        )}
      </Dialog>

      {/* 发货记录匹配弹窗 */}
      <Dialog
        header="选择发货记录"
        visible={shipDialogVisible}
        onClose={() => { if (!shipUpdating) { setShipDialogVisible(false); setShipTarget(null); setShipRecords([]); setSelectedShipRecord(null); setShipShippingFee('prepaid'); } }}
        width="560px"
        footer={<Button disabled={shipUpdating} onClick={() => { setShipDialogVisible(false); setShipTarget(null); setShipRecords([]); setSelectedShipRecord(null); setShipShippingFee('prepaid'); }}>取消</Button>}
      >
        <div className="space-y-3">
          <div className="text-sm text-gray-500">
            根据收件人名称「<span className="font-medium text-gray-800">{shipTarget?.consignee || '-'}</span>」匹配发货记录
          </div>
          {shipLoading ? (
            <div className="py-8 text-center text-muted">正在查询发货记录...</div>
          ) : shipRecords.length === 0 ? (
            <div className="py-8 text-center text-muted">未找到可用的发货记录</div>
          ) : (
            <div className="max-h-[420px] overflow-auto space-y-2">
              {shipRecords.map((record, index) => (
                <div
                  key={record._id || index}
                  className="w-full border border-gray-200 rounded-lg p-3 hover:border-blue-400 hover:bg-blue-50/40"
                >
                  <div className="grid grid-cols-1 gap-1 text-sm text-gray-800">
                    <div><span className="text-muted">发货时间：</span>{formatDate(record.outboundDate, 'record')}</div>
                    <div><span className="text-muted">客户名称：</span>{record.customerName || '-'}</div>
                    <div><span className="text-muted">发货单号：</span>{record.trackingNumber || '-'}</div>
                    <div><span className="text-muted">手机型号：</span>{formatPhoneModels(record.phoneModels)}</div>
                    <div><span className="text-muted">发货数量：</span>{getOutboundPhoneTotal(record) || '-'}</div>
                  </div>
                  <div className="flex justify-end gap-2 mt-3">
                    <Button
                      size="small"
                      variant="outline"
                      disabled={shipUpdating}
                      onClick={() => handlePreviewShipPhotos(record)}
                    >
                      查看照片
                    </Button>
                    <Button
                      size="small"
                      theme="primary"
                      disabled={shipUpdating}
                      onClick={() => handleSelectShipRecord(record)}
                    >
                      选择
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Dialog>

      {/* 发货确认弹窗 */}
      <Dialog
        header="确认发货"
        visible={!!selectedShipRecord}
        onClose={() => { if (!shipUpdating) setSelectedShipRecord(null); }}
        width="460px"
        footer={
          <div className="flex justify-end gap-2">
            <Button disabled={shipUpdating} onClick={() => setSelectedShipRecord(null)}>取消</Button>
            <Button theme="primary" loading={shipUpdating} onClick={handleConfirmShipRecord}>确认发货</Button>
          </div>
        }
      >
        <div className="space-y-3 text-sm">
          <p className="text-gray-600">确认使用以下发货记录更新订单吗？</p>
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-2">
            <div><span className="text-muted">订单客户：</span><span className="text-gray-800">{shipTarget?.customerName || '-'}</span></div>
            <div><span className="text-muted">收件人：</span><span className="text-gray-800">{shipTarget?.consignee || '-'}</span></div>
            <div><span className="text-muted">发货时间：</span><span className="text-gray-800">{selectedShipRecord ? formatDate(selectedShipRecord.outboundDate, 'record') : '-'}</span></div>
            <div><span className="text-muted">发货客户：</span><span className="text-gray-800">{selectedShipRecord?.customerName || '-'}</span></div>
            <div><span className="text-muted">快递单号：</span><span className="font-medium text-gray-900">{selectedShipRecord?.trackingNumber || '-'}</span></div>
            <div><span className="text-muted">手机型号：</span><span className="text-gray-800">{formatPhoneModels(selectedShipRecord?.phoneModels)}</span></div>
            <div><span className="text-muted">发货数量：</span><span className="text-gray-800">{getOutboundPhoneTotal(selectedShipRecord) || '-'}</span></div>
            {selectedShipRecord && (
              <Button size="small" variant="outline" onClick={() => handlePreviewShipPhotos(selectedShipRecord)}>
                查看发货照片
              </Button>
            )}
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">邮寄结算方式 <span className="text-red-500">*</span></label>
            <Select
              placeholder="请选择邮寄结算方式"
              value={shipShippingFee}
              onChange={val => setShipShippingFee(val as string)}
              options={SHIP_CONFIRM_SHIPPING_FEE_OPTIONS}
            />
          </div>
          <div className="rounded-lg border border-blue-100 bg-blue-50/60 p-3 text-blue-700">
            确认后将订单状态改为“已发货”，邮寄结算方式设为“{getDictLabel(SHIPPING_FEE_MAP, shipShippingFee)}”，并写入该快递单号。
          </div>
        </div>
      </Dialog>

      {/* 生成出库单弹窗（单订单 / 合并多订单） */}
      <Dialog
        header={genOutOrders.length > 1 ? `合并生成出库单（${genOutOrders.length} 条订单）` : '生成出库单'}
        visible={genOutVisible}
        onClose={() => { if (!genOutSubmitting) { setGenOutVisible(false); setGenOutOrders([]); } }}
        width="480px"
        footer={
          <div className="flex justify-end gap-2">
            <Button disabled={genOutSubmitting} onClick={() => { setGenOutVisible(false); setGenOutOrders([]); }}>取消</Button>
            <Button theme="primary" loading={genOutSubmitting} onClick={handleConfirmGenerateOutbound}>确认生成</Button>
          </div>
        }
      >
        <div className="space-y-3 text-sm">
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-2">
            <div><span className="text-muted">客户：</span><span className="text-gray-800">{genOutOrders[0]?.customerName || '-'}</span></div>
            <div><span className="text-muted">收货人：</span><span className="text-gray-800">{genOutOrders[0]?.consignee || '-'}</span></div>
            <div>
              <span className="text-muted">货品：</span>
              <div className="mt-1 space-y-1">
                {genOutOrders.flatMap(o => {
                  const items = getOrderProducts(o);
                  const rows = items.length > 0 ? items : [undefined];
                  return rows.map((item, index) => (
                    <div key={`${o._id}_${index}`} className="text-gray-800">
                      {item ? ([item.brand, item.productName, item.specification].filter(Boolean).join(' / ') || '-') : '-'} × {item?.quantity ?? '-'}
                      <span className="text-muted ml-1">（单号 {o.serialNumber}）</span>
                    </div>
                  ));
                })}
              </div>
            </div>
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">快递方式 <span className="text-red-500">*</span></label>
            <Select
              placeholder="请选择快递方式"
              value={genOutShippingMethod}
              onChange={val => setGenOutShippingMethod(val as string)}
              options={dictToOptions(SHIPPING_FEE_MAP)}
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">备注</label>
            <Textarea placeholder="可填写出库备注（选填）" value={genOutRemark} onChange={val => setGenOutRemark(val as string)} />
          </div>
          <div className="rounded-lg border border-blue-100 bg-blue-50/60 p-3 text-blue-700">
            确认后生成一条<b>待出库</b>记录{genOutOrders.length > 1 ? '（合并上述订单货品）' : ''}，交由小程序端完成发货并回填物流单号。
          </div>
        </div>
      </Dialog>

      {/* 发货照片预览弹窗 */}
      <Dialog
        header="发货照片"
        visible={shipPhotoVisible}
        onClose={() => { setShipPhotoVisible(false); setShipPhotoTarget(null); setShipPhotoUrls([]); }}
        width="720px"
        footer={<Button onClick={() => { setShipPhotoVisible(false); setShipPhotoTarget(null); setShipPhotoUrls([]); }}>关闭</Button>}
      >
        <div className="space-y-3">
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
            <div><span className="text-muted">发货客户：</span>{shipPhotoTarget?.customerName || '-'}</div>
            <div className="mt-1"><span className="text-muted">手机型号：</span>{formatPhoneModels(shipPhotoTarget?.phoneModels)}</div>
            <div className="mt-1"><span className="text-muted">发货数量：</span>{getOutboundPhoneTotal(shipPhotoTarget) || '-'}</div>
          </div>
          {shipPhotoLoading ? (
            <div className="py-8 text-center text-muted">正在加载发货照片...</div>
          ) : !shipPhotoTarget?.phonePhotos || shipPhotoTarget.phonePhotos.length === 0 ? (
            <div className="py-8 text-center text-muted">该发货记录暂无照片</div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 max-h-[520px] overflow-auto">
              {shipPhotoTarget.phonePhotos.map((photo, index) => {
                const url = shipPhotoUrls.find(item => item.fileID === photo)?.tempFileURL || '';
                return (
                  <div key={photo || index} className="border border-gray-200 rounded-lg overflow-hidden bg-white">
                    {url ? (
                      <button
                        type="button"
                        className="block w-full cursor-pointer"
                        onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
                      >
                        <img src={url} alt={`发货照片 ${index + 1}`} className="w-full h-40 object-cover" />
                      </button>
                    ) : (
                      <div className="h-40 flex items-center justify-center text-xs text-muted">照片加载失败</div>
                    )}
                    <div className="px-2 py-1 text-xs text-muted truncate">照片 {index + 1}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Dialog>

      {/* 售后回库确认弹窗 */}
      <Dialog
        header="售后回库确认"
        visible={afterSaleInboundVisible}
        onClose={() => { if (!afterSaleInboundUpdatingId) resetAfterSaleInboundDialog(); }}
        width="720px"
        footer={<Button disabled={!!afterSaleInboundUpdatingId} onClick={resetAfterSaleInboundDialog}>关闭</Button>}
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
            <div><span className="text-muted">订单客户：</span>{afterSaleInboundTarget?.customerName || '-'}</div>
            <div className="mt-1"><span className="text-muted">订单类型：</span>{afterSaleInboundTarget ? getDictLabel(ORDER_TYPE_MAP, afterSaleInboundTarget.orderType) : '-'}</div>
            <div className="mt-1"><span className="text-muted">当前归还状态：</span>{afterSaleInboundTarget?.returnStatus ? getDictLabel(RETURN_STATUS_MAP, afterSaleInboundTarget.returnStatus) : '-'}</div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-3 items-end">
            <div>
              <label className="block text-xs text-gray-500 mb-1">客户名称</label>
              <Input
                placeholder="输入客户名称的任意部分"
                clearable
                value={afterSaleInboundCustomerName}
                onChange={val => setAfterSaleInboundCustomerName(val as string)}
                onEnter={handleAfterSaleInboundSearch}
              />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">快递单号</label>
              <Input
                placeholder="输入完整单号或末几位"
                clearable
                value={afterSaleInboundTrackingNumber}
                onChange={val => setAfterSaleInboundTrackingNumber(val as string)}
                onEnter={handleAfterSaleInboundSearch}
              />
            </div>
            <Button theme="primary" icon={<Search size={16} />} loading={afterSaleInboundLoading} onClick={handleAfterSaleInboundSearch}>
              查询
            </Button>
          </div>

          <p className="text-xs text-gray-500">
            支持模糊查询，可填写部分客户名称或快递单号；同时填写时需两项都匹配。仅按单号查询时，请清空客户名称。
          </p>

          {afterSaleInboundLoading ? (
            <div className="py-8 text-center text-muted">正在查询入库记录...</div>
          ) : afterSaleInboundRecords.length === 0 ? (
            <div className="py-8 text-center text-muted">暂无匹配的入库记录</div>
          ) : (
            <div className="max-h-[420px] overflow-auto space-y-2">
              {afterSaleInboundRecords.map((record, index) => (
                <div
                  key={record._id || index}
                  className="w-full border border-gray-200 rounded-lg p-3 hover:border-blue-400 hover:bg-blue-50/40"
                >
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1 text-sm text-gray-800">
                    <div><span className="text-muted">入库时间：</span>{formatDate(record.inboundDate, 'record')}</div>
                    <div><span className="text-muted">客户名称：</span>{record.customerName || '-'}</div>
                    <div><span className="text-muted">渠道类型：</span>{dictionaries.getLabel(DICT_CODES.channelType, record.type)}</div>
                    <div><span className="text-muted">渠道名称：</span>{record.shopName || '-'}</div>
                    <div><span className="text-muted">快递单号：</span><span className="font-medium text-gray-900">{record.trackingNumber || '-'}</span></div>
                    <div><span className="text-muted">入库数量：</span>{getTotalQuantity(record) || '-'}</div>
                    <div className="md:col-span-2"><span className="text-muted">手机型号：</span>{formatPhoneModels(record.phoneModels)}</div>
                    {record.remark && <div className="md:col-span-2"><span className="text-muted">备注：</span>{record.remark}</div>}
                  </div>
                  <div className="flex justify-end mt-3">
                    <Button
                      size="small"
                      theme="primary"
                      loading={afterSaleInboundUpdatingId === record._id}
                      disabled={!!afterSaleInboundUpdatingId && afterSaleInboundUpdatingId !== record._id}
                      onClick={() => handleConfirmAfterSaleInboundRecord(record)}
                    >
                      确认此记录
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="rounded-lg border border-blue-100 bg-blue-50/60 p-3 text-sm text-blue-700">
            确认后将订单归还状态改为“产品已退回入库”，并把客服备注改为所选入库记录的快递单号。
          </div>
        </div>
      </Dialog>


      {/* 导入预览弹窗 */}
      <Dialog
        header={importResult ? '订单导入结果' : `确认导入 (${importPreviewData.length} 条订单)`}
        visible={importPreviewVisible}
        onClose={() => { if (!importing) closeImport(); }}
        closeOnOverlayClick={false}
        closeOnEscKeydown={!importing}
        width="800px"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={importing} onClick={closeImport}>{importResult ? '关闭' : '取消'}</Button>
            {importResult?.status !== 'unconfirmed' && (
              <Button theme="primary" loading={importing} onClick={handleImportConfirm}>
                {importResult ? `仅重试失败的 ${importPreviewData.length} 条` : '确认导入'}
              </Button>
            )}
          </div>
        }
      >
        {importResult?.status === 'partial' ? (
          <div role="alert">
            <p className="mb-3 font-medium">本次成功 {importResult.saved} 条，失败 {importResult.failures.length} 条。以下订单未保存。</p>
            <ol className="max-h-80 divide-y overflow-y-auto">
              {importResult.failures.map(({ order, reason }) => (
                <li key={order._id} className="break-all py-2">
                  <p>序号 {order.serialNumber || '—'} · {order.customerName || '未填客户'} · {order.onlineOrderNumber || order.date}</p>
                  <p className="text-sm text-red-700">{reason}</p>
                </li>
              ))}
            </ol>
          </div>
        ) : <>
          {importResult?.status === 'unconfirmed' && (
            <p role="alert" className="mb-3 text-red-700">{importResult.message}。请先核对订单列表，避免重复导入。</p>
          )}
          <div className="max-h-96 overflow-auto">
            <Table
              data={importPreviewData.slice(0, 50)}
              columns={[
                { colKey: 'serialNumber', title: '序号', width: 60 },
                { colKey: 'date', title: '日期', width: 100 },
                { colKey: 'orderType', title: '订单类型', width: 90 },
                { colKey: 'salesChannel', title: '销售渠道', width: 90 },
                { colKey: 'customerName', title: '客户', width: 100 },
                {
                  colKey: 'productName', title: '货品名称', width: 120,
                  cell: ({ row }: { row: OrderRecord }) => getOrderProducts(row).map(p => p.productName).filter(Boolean).join('、') || '-',
                },
                { colKey: 'quantity', title: '数量', width: 60, cell: ({ row }: { row: OrderRecord }) => getOrderTotalQuantity(row) || '-' },
                { colKey: 'amount', title: '金额', width: 116, align: 'right' as const, cell: ({ row }: { row: OrderRecord }) => displayOrderAmount(row) },
                { colKey: 'status', title: '状态', width: 80 },
              ]}
              rowKey="_id"
              tableLayout="fixed"
              size="small"
              stripe
            />
            {importPreviewData.length > 50 && (
              <p className="text-center text-muted text-xs py-2">仅显示前 50 条，共 {importPreviewData.length} 条</p>
            )}
          </div>
        </>}
      </Dialog>

      {/* 新增订单弹窗 — 6 步向导 */}
      <Dialog
        header={addRenewalSource
          ? `创建续租订单（来源序号：${addRenewalSource.serialNumber}）`
          : addRental2TransferSource
            ? `创建${addRental2TransferSource.mode === 'partial' ? '部分' : '全部'}转租赁2订单（来源序号：${addRental2TransferSource.serialNumber}）`
            : (addCopySourceSerial === null ? '新增订单' : `复制订单（来源序号：${addCopySourceSerial}）`)}
        className="order-form-dialog wizard-dialog order-create-dialog" placement="center" destroyOnClose
        visible={addVisible}
        onClose={handleRequestCloseAdd}
        closeOnOverlayClick={false}
        width="min(760px, 96vw)"
        footer={
          // 客户推荐在失焦时收起，按下鼠标到点击之间保持按钮位置不变。
          <div className="flex justify-between" onMouseDown={event => {
            if (addStep === 1 && event.button === 0) event.preventDefault();
          }}>
            <div>
              {addStep > 1 && (
                <Button variant="outline" icon={<ChevronLeft size={16} />} onClick={handleAddPrev}>上一步</Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={handleRequestCloseAdd}>取消</Button>
              {addStep < 6 ? (
                <Button theme="primary" icon={<ChevronRight size={16} />} onClick={() => nextStep('add')}>
                  {addCopySourceSerial === null && !addRenewalSource && !addRental2TransferSource ? '下一步' : '确认并进入下一步'}
                </Button>
              ) : (
                <Button theme="primary" loading={saving} disabled={archivePlan.checking} icon={<Check size={16} />} onClick={handleAddSave}>
                  {addRenewalSource
                    ? '确认创建续租订单'
                    : addRental2TransferSource
                      ? `确认创建${addRental2TransferSource.mode === 'partial' ? '部分' : '全部'}转租赁2订单`
                      : (addCopySourceSerial === null ? '确认提交' : '确认创建订单')}
                </Button>
              )}
            </div>
          </div>
        }
      >
        {addCopySourceSerial !== null && (
          <div className="mb-4 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm leading-6 text-blue-700">
            已带入原订单的业务信息。请从第 1 步开始逐项核对，并在每一步点击“确认并进入下一步”；不会自动创建或跳过任何步骤。
          </div>
        )}
        {addRenewalSource && (
          <div className="mb-4 rounded-lg border border-emerald-100 bg-emerald-50 px-3 py-2 text-sm leading-6 text-emerald-700">
            已生成“续期租金”草稿并关联来源订单。请核对客户与渠道信息，在货品步骤填写本次续租金额和收款账户；续租为虚拟订单，无需出库。
          </div>
        )}
        {addRental2TransferSource && (
          <div className="mb-4 rounded-lg border border-violet-100 bg-violet-50 px-3 py-2 text-sm leading-6 text-violet-700">
            已生成“{addRental2TransferSource.mode === 'partial' ? '部分' : '全部'}转租赁2”草稿并关联来源订单。请核对金额和收款账户。转租赁2信息为选填，已带入原货品，可按需修改或删除。转换订单无需出库。
          </div>
        )}
        <AddOrderWizard
          issue={visibleIssue}
          onBack={setAddStep}
          step={addStep}
          renewalDraft={!!addRenewalSource}
          archivePlan={archivePlan}
          form={addForm}
          attachFiles={addAttachFiles}
          attachInputRef={addAttachInputRef}
          onChange={setAddForm}
          onAttachFilesChange={setAddAttachFiles}
          dictionaries={wizardDictionaries}
          productModelBrands={productModels.brands}
          productModelLoading={productModels.loading}
          productModelLoadError={productModels.loadError}
          outboundDecision={addNeedsOutboundDecision}
          onOutboundDecisionChange={handleAddOutboundDecisionChange}
          autoOutbound={mayGenerate ? addAutoOutbound : undefined}
          onAutoOutboundChange={setAddAutoOutbound}
        />
      </Dialog>

      {/* 编辑订单弹窗 — 6 步向导 */}
      <Dialog
        header="编辑订单"
        className="order-form-dialog wizard-dialog" placement="center" destroyOnClose
        visible={editVisible}
        onClose={requestCloseEdit}
        width="min(1180px, 96vw)"
        footer={
          <div className="flex justify-between">
            <div>
              {editStep > 1 && (
                <Button variant="outline" icon={<ChevronLeft size={16} />} onClick={handleEditPrev}>上一步</Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={requestCloseEdit}>取消</Button>
              {editStep < 6 ? (
                <Button theme="primary" icon={<ChevronRight size={16} />} onClick={() => nextStep('edit')}>下一步</Button>
              ) : (
                <Button theme="primary" loading={saving} icon={<Check size={16} />} onClick={handleEditSave}>保存修改</Button>
              )}
            </div>
          </div>
        }
      >
        <AddOrderWizard
          mode="edit"
          outboundLocked={editOutboundLocked}
          issue={visibleIssue}
          onBack={setEditStep}
          step={editStep}
          form={editForm}
          attachFiles={editAttachFiles}
          attachInputRef={editAttachInputRef}
          onChange={setEditForm}
          onAttachFilesChange={setEditAttachFiles}
          dictionaries={wizardDictionaries}
          productModelBrands={productModels.brands}
          productModelLoading={productModels.loading}
          productModelLoadError={productModels.loadError}
          hideReturnStatus={Boolean(orders.getAllRecords().find(r => r._id === editId && isRental2ReshipOrder(r)))}
        />
      </Dialog>

      {/* 手工修改快递单号 */}
      <Dialog
        header="修改快递单号"
        visible={manualTrackingVisible}
        onClose={closeManualTrackingDialog}
        width="480px"
        footer={
          <div className="flex justify-end gap-2">
            <Button disabled={manualTrackingSaving} onClick={closeManualTrackingDialog}>取消</Button>
            <Button theme="primary" loading={manualTrackingSaving} onClick={handleManualTrackingSave}>保存</Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
            <div><span className="text-muted">客户名称：</span>{manualTrackingTarget?.customerName || '-'}</div>
            <div className="mt-1"><span className="text-muted">当前单号：</span>{manualTrackingTarget?.trackingNumber || '-'}</div>
          </div>
          {manualTrackingTarget?.outboundRecordId && (
            <div className="rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-700">
              该订单已关联出库单。本次仅修改订单上的快递单号，不会改写出库单记录。
            </div>
          )}
          <div>
            <label className="mb-1 block text-xs text-gray-500">邮寄结算方式</label>
            <Select
              placeholder="请选择邮寄结算方式"
              value={manualTrackingShippingFee}
              onChange={val => setManualTrackingShippingFee(val as string)}
              options={SHIP_CONFIRM_SHIPPING_FEE_OPTIONS}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-gray-500">快递单号</label>
            <Input
              placeholder="输入新单号；留空保存可清除现有单号"
              value={manualTrackingNumber}
              maxlength={100}
              onChange={val => setManualTrackingNumber(val as string)}
              onEnter={handleManualTrackingSave}
            />
          </div>
          <div className="rounded-lg border border-blue-100 bg-blue-50/60 px-3 py-2 text-xs leading-5 text-blue-700">
            填写单号后订单自动标记为“已发货”；清空单号后，需出库订单恢复为“未发货”。
          </div>
        </div>
      </Dialog>

      {cancelTarget && <OrderCancellationDialog key={cancelTarget._id} order={cancelTarget}
        onClose={() => setCancelTarget(null)} onComplete={() => {
          setSelectedRowKeys([]);
          void orders.fetchRecords(null, orders.filters);
        }}
        viewOutbound={id => { setCancelTarget(null); void handleViewOutbound({ ...cancelTarget, outboundRecordId: id }); }}
        viewOrder={async id => {
          const result = await callFunction<{ success: boolean; data: OrderRecord[] }>('queryOrders', { data: { orderId: id } }).catch(() => null);
          if (!result?.success) { MessagePlugin.error('关联订单查询失败，请重试'); return; }
          if (!result.data?.[0]) { MessagePlugin.warning('未找到关联订单'); return; }
          setCancelTarget(null);
          handleDetail(result.data[0]);
        }} />}

      {/* 关闭新增订单确认弹窗 */}
      <Dialog
        header="提示"
        visible={addCloseConfirmVisible}
        onClose={() => setAddCloseConfirmVisible(false)}
        width="420px"
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setAddCloseConfirmVisible(false)}>继续填写</Button>
            <Button theme="danger" onClick={handleConfirmCloseAdd}>确认关闭</Button>
          </div>
        }
      >
        <p className="text-gray-600">确定要关闭吗？已填写的信息将不会保存。</p>
      </Dialog>

      {/* 导出引导弹窗 */}
      <Dialog
        header="导出订单"
        visible={exportVisible}
        onClose={() => setExportVisible(false)}
        width="560px"
        footer={null}
      >
        <div className="space-y-4">
          {/* 步骤指示器 */}
          <div className="flex items-center justify-center gap-0 mb-2">
            {[1, 2, 3].map(step => (
              <div key={step} className="flex items-center">
                <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium ${
                  step < exportStep ? 'bg-blue-500 text-white' :
                  step === exportStep ? 'bg-blue-500 text-white' :
                  'bg-gray-200 text-gray-500'
                }`}>
                  {step < exportStep ? '✓' : step}
                </div>
                {step < 3 && (
                  <div className={`w-16 h-0.5 mx-1 ${step < exportStep ? 'bg-blue-500' : 'bg-gray-200'}`} />
                )}
              </div>
            ))}
          </div>
          <div className="text-center text-xs text-muted mb-4">
            {['选择日期范围', '选择销售渠道', '选择人员'][exportStep - 1]}
          </div>

          {/* 步骤1：日期范围 */}
          {exportStep === 1 && (
            <div className="space-y-3">
              <p className="text-sm text-gray-500">选择需要导出的订单日期范围，最多支持半年的数据导出。</p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">开始日期 <span className="text-red-500">*</span></label>
                  <input type="date" className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-blue-500"
                    value={exportDateStart} onChange={e => setExportDateStart(e.target.value)} />
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">结束日期 <span className="text-red-500">*</span></label>
                  <input type="date" className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-blue-500"
                    value={exportDateEnd} onChange={e => setExportDateEnd(e.target.value)} />
                </div>
              </div>
              {/* 快捷选项 */}
              <div className="flex gap-2 flex-wrap">
                {([
                  { label: '近1个月', days: 30 },
                  { label: '近3个月', days: 90 },
                  { label: '近半年', days: 183 },
                ] as const).map(opt => (
                  <Button key={opt.days} size="small" variant="outline"
                    onClick={() => {
                      const today = new Date();
                      const end = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
                      const start = new Date(today);
                      start.setDate(start.getDate() - opt.days);
                      setExportDateEnd(end);
                      setExportDateStart(`${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`);
                    }}>
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {/* 步骤2：销售渠道 */}
          {exportStep === 2 && (
            <div className="space-y-3">
              <p className="text-sm text-gray-500">选择需要导出的销售渠道，默认导出所有渠道。</p>
              <div className="grid grid-cols-3 gap-2">
                {Object.keys(SALES_CHANNEL_MAP).map(channel => {
                  const selected = exportChannels.includes(channel);
                  return (
                    <button key={channel} type="button"
                      className={`px-3 py-2 rounded-lg border text-sm ${
                        selected ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300'
                      }`}
                      onClick={() => {
                        setExportChannels(prev =>
                          selected ? prev.filter(c => c !== channel) : [...prev, channel]
                        );
                      }}>
                      {getDictLabel(SALES_CHANNEL_MAP, channel)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 步骤3：人员 */}
          {exportStep === 3 && (
            <div className="space-y-3">
              <p className="text-sm text-gray-500">选择需要导出的人员，默认导出所有人员。</p>
              <div className="grid grid-cols-4 gap-2">
                {SALESPERSONS.map(person => {
                  const selected = exportSalespersons.includes(person);
                  return (
                    <button key={person} type="button"
                      className={`px-3 py-2 rounded-lg border text-sm ${
                        selected ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300'
                      }`}
                      onClick={() => {
                        setExportSalespersons(prev =>
                          selected ? prev.filter(p => p !== person) : [...prev, person]
                        );
                      }}>
                      {person}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 底部按钮 */}
          <div className="flex items-center justify-between pt-4 border-t border-gray-100">
            <div>
              {exportStep > 1 && (
                <Button variant="outline" icon={<ChevronLeft size={14} />}
                  onClick={() => setExportStep(exportStep - 1)}>
                  上一步
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button onClick={() => setExportVisible(false)}>取消</Button>
              {exportStep < 3 ? (
                <Button theme="primary" icon={<ChevronRight size={14} />}
                  onClick={() => {
                    if (exportStep === 1) {
                      const err = validateExportDate();
                      if (err) { MessagePlugin.warning(err); return; }
                    }
                    setExportStep(exportStep + 1);
                  }}>
                  下一步
                </Button>
              ) : (
                <Button theme="primary" icon={<FileDown size={14} />} loading={exporting}
                  onClick={handleExportExec}>
                  导出 Excel
                </Button>
              )}
            </div>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function PricingSummary({ grossCents, discountCents, dueCents }: ReturnType<typeof getOrderPricing>) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      <span>货品合计 {formatCents(grossCents)}</span>
      <span>优惠合计 {formatCents(-discountCents)}</span>
      <strong className={dueCents > 0 ? 'text-ink' : 'text-red-500'}>应收金额 {formatCents(dueCents)}</strong>
    </div>
  );
}

function DiscountDetails({ order }: { order: OrderRecord | OrderFormData }) {
  if (!order.discounts?.length) return null;
  return (
    <div className="my-2 space-y-1 rounded bg-gray-50 p-2 text-xs">
      <h4 className="font-medium">订单优惠</h4>
      {order.discounts.map((d, i) => <div key={i} className="break-words">{formatCNY(-d.amount)} {d.remark}</div>)}
      <PricingSummary {...getOrderPricing(order)} />
    </div>
  );
}

/** 输入时保留小数末尾的 0（如 4200.0），失焦后显示实际保存的数值。 */
function OrderMoneyInput({ value, onChange, placeholder, unitPrice }: {
  value: number;
  onChange: (value: number) => void;
  placeholder: string;
  unitPrice?: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <Input type="number" placeholder={placeholder}
      value={draft ?? (value ? String(value) : '')}
      onBlur={() => setDraft(undefined)}
      onChange={text => {
        const amount = Number(text);
        if (!Number.isFinite(amount) || amount < 0) return;
        setDraft(String(text));
        onChange(unitPrice ? amount : amountInCents(amount) / 100);
      }} />
  );
}

/** 新增订单 6 步向导 */
function AddOrderWizard({
  issue, onBack, step, form, attachFiles, attachInputRef, onChange, onAttachFilesChange, dictionaries, productModelBrands, productModelLoading = false, productModelLoadError = '', mode = 'add', outboundLocked = false, outboundDecision, onOutboundDecisionChange, autoOutbound, onAutoOutboundChange, archivePlan, renewalDraft, hideReturnStatus = false,
}: {
  issue: FieldIssue | null;
  onBack: (step: number) => void;
  step: number;
  archivePlan?: OrderCustomerArchivePlan;
  renewalDraft?: boolean;
  hideReturnStatus?: boolean;
  form: OrderFormData;
  attachFiles: File[];
  attachInputRef: React.RefObject<HTMLInputElement>;
  onChange: React.Dispatch<React.SetStateAction<OrderFormData>>;
  onAttachFilesChange: React.Dispatch<React.SetStateAction<File[]>>;
  dictionaries: OrderWizardDictionaries;
  productModelBrands: PhoneBrand[];
  productModelLoading?: boolean;
  productModelLoadError?: string;
  mode?: 'add' | 'edit';
  outboundLocked?: boolean;
  outboundDecision?: boolean | null;
  onOutboundDecisionChange?: (value: boolean | null) => void;
  autoOutbound?: AutoOutboundOption;
  onAutoOutboundChange?: (value: AutoOutboundOption) => void;
}) {
  const {
    ORDER_SOURCE_MAP,
    ORDER_ATTRIBUTE_MAP,
    ORDER_TYPE_MAP,
    SALES_CHANNEL_MAP,
    CHANNEL_CATEGORY_MAP,
    ORDER_STATUS_MAP,
    RETURN_STATUS_MAP,
    SHIPPING_FEE_MAP,
    ORDER_SOURCE_OPTIONS,
    ORDER_ATTRIBUTE_OPTIONS,
    ORDER_TYPE_OPTIONS,
    SALES_CHANNEL_OPTIONS,
    SALESPERSON_OPTIONS,
    PAYMENT_ACCOUNT_OPTIONS,
    ORDER_STATUS_OPTIONS,
    RETURN_STATUS_OPTIONS,
    SHIPPING_FEE_OPTIONS,
  } = dictionaries;
  const [pasteText, setPasteText] = useState('');
  const [parsing, setParsing] = useState(false);
  const runtimeProductBrandMap = useMemo(() => {
    return Object.fromEntries(
      productModelBrands
        .filter(brand => brand.enabled !== false)
        .map(brand => [brand.brand, brand])
    ) as Record<string, PhoneBrand>;
  }, [productModelBrands]);
  const brandOptions = useMemo(() => {
    return [
      PLACEHOLDER_OPTION,
      ...productModelBrands
        .filter(brand => brand.enabled !== false)
        .sort((a, b) => (a.sort || 0) - (b.sort || 0) || a.brand.localeCompare(b.brand, 'zh-CN'))
        .map(brand => ({ label: getBrandLabel(brand.brand), value: brand.brand })),
    ];
  }, [productModelBrands]);
  const getCatalogProductsByBrand = useCallback((brand: string) => {
    const runtimeBrand = runtimeProductBrandMap[brand];
    if (runtimeBrand) {
      return (runtimeBrand.products || [])
        .filter(product => product.enabled !== false)
        .sort((a, b) => (a.sort || 0) - (b.sort || 0) || a.name.localeCompare(b.name, 'zh-CN'))
        .map(product => product.name);
    }
    return [];
  }, [runtimeProductBrandMap]);
  const getCatalogSpecsByProduct = useCallback((brand: string, productName: string) => {
    const runtimeProduct = runtimeProductBrandMap[brand]?.products?.find(product => product.name === productName);
    if (runtimeProduct) {
      return (runtimeProduct.specs || [])
        .filter(spec => spec.enabled !== false)
        .sort((a, b) => (a.sort || 0) - (b.sort || 0) || a.name.localeCompare(b.name, 'zh-CN'))
        .map(spec => spec.name);
    }
    return [];
  }, [runtimeProductBrandMap]);
  const updateField = useCallback(<K extends keyof OrderFormData>(key: K, val: OrderFormData[K]) => {
    onChange(prev => ({ ...prev, [key]: val }));
  }, [onChange]);
  /** 货品变更后统一收敛：清理隐藏字段、联动虚拟单状态、同步订单级收款金额 */
  const applyProductsChange = useCallback((prev: OrderFormData, products: ProductItem[]): OrderFormData => {
    return syncPaymentFields(applyVirtualProductStatus(prev, products));
  }, []);
  const changeProducts = useCallback((products: ProductItem[]) => {
    const virtual = isVirtualProductOrder(products);
    const switched = virtual !== isVirtualProductOrder(form.products);
    if (switched && outboundLocked) {
      MessagePlugin.warning('订单已有出库或物流关联，不能切换实体与虚拟货品');
      return;
    }
    onChange(prev => applyProductsChange(prev, products));
    if (switched && mode === 'add') onOutboundDecisionChange?.(virtual ? false : null);
  }, [form.products, mode, outboundLocked, onChange, onOutboundDecisionChange, applyProductsChange]);
  const updateProduct = useCallback((index: number, patch: Partial<ProductItem>) => {
    const products = form.products.map((item, i) => i === index ? { ...item, ...patch } : item);
    changeProducts(products);
  }, [form.products, changeProducts]);
  const addProduct = () => changeProducts([...form.products, { ...EMPTY_PRODUCT }]);
  const removeProduct = (index: number) => {
    if (form.products.length > 1) changeProducts(form.products.filter((_, i) => i !== index));
  };
  const changeDiscounts = (discounts: OrderDiscount[]) => {
    onChange(prev => {
      const next = { ...prev, discounts };
      return { ...next, paymentSplits: syncOrderPaymentSplits(next) };
    });
  };
  // 订单级收款拆分编辑
  const updateOrderPaymentSplits = useCallback((splits: PaymentSplit[]) => {
    const cleanedSplits = splits.map(split => ({
      account: split.account,
      amount: Math.max(0, Number(split.amount) || 0),
    }));
    onChange(prev => ({
      ...prev,
      paymentSplits: cleanedSplits,
      paymentAccount: getPaymentAccountValue(cleanedSplits),
    }));
  }, [onChange]);
  const addOrderPaymentSplit = useCallback(() => {
    updateOrderPaymentSplits([...getEditableOrderPaymentSplits(form), { account: '', amount: 0 }]);
  }, [form, updateOrderPaymentSplits]);
  const removeOrderPaymentSplit = useCallback((splitIndex: number) => {
    const nextSplits = getEditableOrderPaymentSplits(form).filter((_, i) => i !== splitIndex);
    updateOrderPaymentSplits(nextSplits.length > 0 ? nextSplits : [{ account: '', amount: getOrderTotalAmount(form) }]);
  }, [form, updateOrderPaymentSplits]);

  // 转租赁2货品 CRUD
  const updateTransferProduct = useCallback((index: number, patch: Partial<TransferProductItem>) => {
    onChange(prev => {
      const transferProducts = [...getTransferRows(prev.transferProducts)];
      transferProducts[index] = { ...transferProducts[index], ...patch };
      return { ...prev, transferProducts };
    });
  }, [onChange]);
  const addTransferProduct = useCallback(() => {
    onChange(prev => ({ ...prev, transferProducts: [...getTransferRows(prev.transferProducts), { ...EMPTY_TRANSFER_PRODUCT }] }));
  }, [onChange]);
  const removeTransferProduct = useCallback((index: number) => {
    onChange(prev => {
      return { ...prev, transferProducts: prev.transferProducts.filter((_, i) => i !== index) };
    });
  }, [onChange]);

  // 产品级联 options（支持订单类型→虚拟产品过滤）
  const productOptionsMap = useMemo(() => {
    const cache: Record<string, { label: string; value: string }[]> = {};
    for (const p of form.products) {
      if (p.brand && !cache[p.brand]) {
        let products = getCatalogProductsByBrand(p.brand);
        if (['rental2', '租赁2'].includes(form.orderAttribute)) products = products.filter(name => name !== '续期租金');
        // 虚拟产品/无 品牌下根据订单类型过滤（仅租赁1生效）
        if ((p.brand === '虚拟产品' || p.brand === '无') && form.orderAttribute === 'rental1' && form.orderType && ORDER_TYPE_VIRTUAL_PRODUCTS[form.orderType]) {
          const allowed = new Set(ORDER_TYPE_VIRTUAL_PRODUCTS[form.orderType]!);
          products = products.filter(name => allowed.has(name));
        }
        cache[p.brand] = [PLACEHOLDER_OPTION, ...products.map(v => ({ label: getProductLabel(v), value: v }))];
      }
    }
    return cache;
  }, [form.products.map(p => p.brand).join(','), form.orderType, form.orderAttribute, getCatalogProductsByBrand]);
  const specOptionsMap = useMemo(() => {
    const cache: Record<string, { label: string; value: string }[]> = {};
    for (const p of form.products) {
      const key = `${p.brand}|${p.productName}`;
      if (p.brand && p.productName && !cache[key]) {
        cache[key] = [PLACEHOLDER_OPTION, ...getCatalogSpecsByProduct(p.brand, p.productName).map(v => ({ label: v, value: v }))];
      }
    }
    return cache;
  }, [form.products.map(p => `${p.brand}|${p.productName}`).join(','), getCatalogSpecsByProduct]);

  // 转租赁级联 options（按索引缓存各组）
  const transferProductOptionsMap = useMemo(() => {
    const cache: Record<string, { label: string; value: string }[]> = {};
    for (const t of form.transferProducts) {
      if (t.brand && !cache[t.brand]) {
        cache[t.brand] = [PLACEHOLDER_OPTION, ...getCatalogProductsByBrand(t.brand).map(v => ({ label: getProductLabel(v), value: v }))];
      }
    }
    return cache;
  }, [form.transferProducts.map(t => t.brand).join(','), getCatalogProductsByBrand]);
  const transferSpecOptionsMap = useMemo(() => {
    const cache: Record<string, { label: string; value: string }[]> = {};
    for (const t of form.transferProducts) {
      const key = `${t.brand}|${t.productName}`;
      if (t.brand && t.productName && !cache[key]) {
        cache[key] = [PLACEHOLDER_OPTION, ...getCatalogSpecsByProduct(t.brand, t.productName).map(v => ({ label: v, value: v }))];
      }
    }
    return cache;
  }, [form.transferProducts.map(t => `${t.brand}|${t.productName}`).join(','), getCatalogSpecsByProduct]);
  // 订单类型选项（根据订单来源过滤）
  const filteredOrderTypeOptions = useMemo(() => {
    if (!form.orderSource || !ORDER_SOURCE_ORDER_TYPE_MAP[form.orderSource]) {
      return ORDER_TYPE_OPTIONS;
    }
    const allowed = new Set(ORDER_SOURCE_ORDER_TYPE_MAP[form.orderSource]!);
    return ORDER_TYPE_OPTIONS.filter(o => !o.value || allowed.has(o.value));
  }, [form.orderSource, ORDER_TYPE_OPTIONS]);

  // 是否有货品名称为「部分转租赁2」或「全部转租赁2」
  const hasTransferProduct = useMemo(() => {
    return form.products.some(p => p.productName === '部分转租赁2' || p.productName === '全部转租赁2');
  }, [form.products.map(p => p.productName).join(',')]);

  const transferItems = form.transferProducts.filter(hasTransferInfo);
  const splits = getEditableOrderPaymentSplits(form);
  const { grossCents, discountCents, dueCents } = getOrderPricing(form);
  const splitCents = sumCents(splits);
  const diffCents = dueCents - splitCents;

  // 是否显示归还状态（订单类型为租后发货或租后退货时；租赁2换机补发单由原单退货登记追踪，不展示旧归还状态）
  const showReturnStatus = useMemo(() => {
    return !hideReturnStatus && (form.orderType === 'postRentalShip' || form.orderType === 'postRentalReturn');
  }, [hideReturnStatus, form.orderType]);

  const virtualProductOrder = useMemo(() => {
    return isVirtualProductOrder(form.products);
  }, [form.products.map(p => p.brand).join(',')]);
  const needsOutboundForStep = mode === 'add' ? outboundDecision === true : form.needsOutbound;
  const outboundDetailsComplete = hasCompleteOutboundDetails(form);
  const isCustomerPickup = normalizeShippingFeeValue(form.shippingFee) === 'pickup';

  const handleShippingFeeChange = useCallback((value: string) => {
    const pickup = normalizeShippingFeeValue(value) === 'pickup';
    onChange(prev => ({
      ...prev,
      shippingFee: value,
      ...(pickup
        ? { consignee: '', consigneePhone: '', consigneeAddress: '', recipientProfileId: '' }
        : {}),
    }));
    if (pickup) setPasteText('');
  }, [onChange]);

  useEffect(() => {
    if (outboundLocked || !virtualProductOrder || form.status === 'noShip') return;
    onChange(prev => {
      if (!isVirtualProductOrder(prev.products) || prev.status === 'noShip') return prev;
      return { ...prev, status: 'noShip', shippingFee: '', trackingNumber: '' };
    });
  }, [form.status, onChange, virtualProductOrder, outboundLocked]);

  const handleSmartParse = useCallback(async () => {
    if (!pasteText.trim()) { MessagePlugin.warning('请先粘贴收件人信息'); return; }
    setParsing(true);
    try {
      const result = await parseConsigneeInfo(pasteText.trim());
      if (result) {
        onChange(prev => ({ ...prev, consignee: result.name || prev.consignee, consigneePhone: result.phone || prev.consigneePhone, consigneeAddress: result.address || prev.consigneeAddress, recipientProfileId: '' }));
        setPasteText('');
        MessagePlugin.success('识别成功');
      } else { MessagePlugin.warning('未能识别出收件人信息，请手动填写'); }
    } catch (err: any) { MessagePlugin.error(String(err?.message || err)); }
    finally { setParsing(false); }
  }, [pasteText, onChange]);

  const endIdentityEditing = archivePlan?.endEditing;
  useEffect(() => { endIdentityEditing?.(); }, [step, endIdentityEditing]);
  const errorFor = (field: string) => issue?.field === field && <FieldError issue={issue} />;
  const hasProducts = form.products.some(item => item.productName);
  const outboundLabel = needsOutboundForStep && !virtualProductOrder ? '需要出库' : '无需出库';
  return (
    <WizardLayout step={step} onBack={onBack} summary={mode === 'edit' ? [
      ['日期', form.date], ['客户名称', form.customerName || '待填写'], ['销售人员', form.salesperson],
      ['订单来源', getDictLabel(ORDER_SOURCE_MAP, form.orderSource)],
      ['订单类型', getDictLabel(ORDER_TYPE_MAP, form.orderType)],
      ['订单属性', getDictLabel(ORDER_ATTRIBUTE_MAP, form.orderAttribute)],
      ['销售渠道', getDictLabel(SALES_CHANNEL_MAP, form.salesChannel)],
      ['货品数量', hasProducts ? String(getOrderTotalQuantity(form)) : '—'],
      ['订单金额', hasProducts && shouldShowOrderPaymentSection(form) ? displayOrderAmount(form) : '—'],
      ['收款', shouldShowOrderPaymentSection(form) ? splits.map((split, i) =>
        <div key={i}>{split.account || '待选择'} {formatCNY(split.amount)}</div>) : '—'],
      ['收件人', isCustomerPickup ? '客户自提' : needsOutboundForStep ? [form.consignee, form.consigneePhone, form.consigneeAddress].filter(Boolean).join(' · ') : '—'],
      ['出库选项', outboundLabel],
      ['自动出库单', !needsOutboundForStep || !autoOutbound ? '—' : autoOutbound.enabled == null ? '待确认' : autoOutbound.enabled ? '自动生成' : '暂不生成'],
    ] : undefined}>
      {/* ========== Step 1：基础信息 ========== */}
      {step === 1 && (
        <div className="py-4">
          <h4 className="text-sm font-medium text-gray-600 mb-4">填写基础信息</h4>
          <div className="order-basic-form-grid grid grid-cols-2 gap-3">
            <div className="order-basic-form-field">
              <label className="block text-xs text-gray-500 mb-1">日期 <span className="text-red-500">*</span></label>
              {errorFor('date')}
              <input type="date" className="order-basic-date-input w-full px-3 border border-gray-300 text-sm focus:outline-none focus:border-blue-500"
                value={form.date} onChange={e => updateField('date', e.target.value)} />
            </div>
            <div className="order-basic-form-field">
              {errorFor('customerName')}
              <CustomerNameField value={form} salesChannel={form.salesChannel}
                onEditingChange={editing => editing ? archivePlan?.beginEditing() : archivePlan?.endEditing()}
                onChange={patch => onChange(prev => ({ ...prev,
                ...(patch.customerName !== undefined && patch.customerName !== prev.customerName ? { createCustomerArchive: undefined } : {}), ...patch }))} />
              {archivePlan && <OrderCustomerArchiveOption plan={archivePlan}
                onChoice={createCustomerArchive => onChange(prev => ({ ...prev, createCustomerArchive }))}
                onSelect={patch => onChange(prev => ({ ...prev, ...patch }))} />}
            </div>
            <div className="order-basic-form-field">
              <label className="block text-xs text-gray-500 mb-1">销售人员 <span className="text-red-500">*</span></label>
              {errorFor('salesperson')}
              <Select placeholder="请选择" value={form.salesperson || ''} onChange={val => updateField('salesperson', val as string)} options={SALESPERSON_OPTIONS} />
            </div>
          </div>
        </div>
      )}

      {/* ========== Step 2：订单属性 ========== */}
      {step === 2 && (
        <div className="py-4">
          <h4 className="text-sm font-medium text-gray-600 mb-4">填写订单属性</h4>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">订单来源 <span className="text-red-500">*</span></label>
              {errorFor('orderSource')}
              <Select placeholder="请选择" value={form.orderSource || ''} onChange={val => {
                const newSource = val as string;
                onChange(prev => {
                  const updated = { ...prev, orderSource: newSource };
                  // 切换订单来源时，若当前订单类型不在新来源允许范围内，清空
                  if (newSource && ORDER_SOURCE_ORDER_TYPE_MAP[newSource]) {
                    const allowed = new Set(ORDER_SOURCE_ORDER_TYPE_MAP[newSource]!);
                    if (prev.orderType && !allowed.has(prev.orderType)) {
                      updated.orderType = '';
                    }
                  }
                  return syncPaymentFields(updated);
                });
              }} options={ORDER_SOURCE_OPTIONS} />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">订单属性 <span className="text-red-500">*</span></label>
              {errorFor('orderAttribute')}
              <Select placeholder="请选择" disabled={renewalDraft} value={form.orderAttribute || ''} onChange={val => {
                const newAttribute = val as string;
                onChange(prev => {
                  const updated = { ...prev, orderAttribute: newAttribute };
                  if (['rental2', '租赁2'].includes(newAttribute)) {
                    updated.products = prev.products.map(p => p.productName === '续期租金' ? { ...EMPTY_PRODUCT, brand: p.brand } : p);
                  }
                  return syncPaymentFields(updated);
                });
              }} options={ORDER_ATTRIBUTE_OPTIONS} />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">订单类型 <span className="text-red-500">*</span></label>
              {errorFor('orderType')}
              <Select placeholder="请选择" value={form.orderType || ''} onChange={val => {
                const newType = val as string;
                onChange(prev => {
                  const updated = { ...prev, orderType: newType };
                  // 如果当前有虚拟产品/无品牌的货品，且货品名称不在新订单类型白名单内，清空选择（仅租赁1生效）
                  if (newType && prev.orderAttribute === 'rental1' && ORDER_TYPE_VIRTUAL_PRODUCTS[newType]) {
                    const allowed = new Set(ORDER_TYPE_VIRTUAL_PRODUCTS[newType]!);
                    updated.products = prev.products.map(p => {
                      if ((p.brand === '虚拟产品' || p.brand === '无') && p.productName && !allowed.has(p.productName)) {
                        return { ...p, productName: '', specification: '' };
                      }
                      return p;
                    });
                  }
                  // 单独修改类型时保留收件人步骤已确认的出库选择。
                  return syncPaymentFields(updated);
                });
              }} options={filteredOrderTypeOptions} />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">销售渠道 <span className="text-red-500">*</span></label>
              {errorFor('salesChannel')}
              <Select placeholder="请选择" value={form.salesChannel || ''} onChange={val => {
                const channel = val as string;
                const category = calcChannelCategory(channel, SALES_CHANNEL_MAP);
                const updates: Partial<OrderFormData> = { salesChannel: channel, channelCategory: category };
                if (category === 'offline') updates.onlineOrderNumber = '';
                onChange(prev => ({ ...prev, ...updates }));
              }} options={SALES_CHANNEL_OPTIONS} />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">渠道类别</label>
              <Input value={form.channelCategory ? (CHANNEL_CATEGORY_MAP as Record<string, string>)[form.channelCategory] || form.channelCategory : ''} readOnly className="bg-gray-50" />
            </div>
            {form.channelCategory === 'platform' && (
              <div>
                <label className="block text-xs text-gray-500 mb-1">网店订单号 <span className="text-red-500">*</span></label>
                {errorFor('onlineOrderNumber')}
                <Input placeholder="请填写网店订单号"
                  value={form.onlineOrderNumber} onChange={val => updateField('onlineOrderNumber', val as string)} />
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========== Step 3：货品信息 ========== */}
      {step === 3 && (
        <div className="py-4 px-1">
          {(productModelLoading || productModelLoadError || brandOptions.length <= 1) && (
            <div className={`mb-3 rounded border px-3 py-2 text-sm ${
              productModelLoadError ? 'border-red-200 bg-red-50 text-red-600' : 'border-amber-200 bg-amber-50 text-amber-700'
            }`}>
              {productModelLoading
                ? '正在加载云端型号字典...'
                : productModelLoadError || '云端型号字典暂无数据，请先在型号管理中初始化或维护品牌、货品和规格'}
            </div>
          )}
          <div className="flex items-center justify-between mb-2">
            {errorFor('products')}
            <h4 className="text-sm font-medium text-gray-600">填写货品信息</h4>
            <Button size="small" variant="outline" icon={<Plus size={14} />} onClick={addProduct}>添加货品</Button>
          </div>
          {form.products.map((product, idx) => (
            (() => {
              const shouldShowPaymentFields = shouldShowProductPaymentFields(form.orderSource, form.orderType, form.orderAttribute, product.brand);
              return (
                <div key={idx} className={`${idx > 0 ? 'mt-3 pt-3 border-t border-gray-200' : ''} mb-3`}>
                  {form.products.length > 1 && (
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs text-muted">货品 {idx + 1}</span>
                      <Button size="small" variant="text" theme="danger" icon={<Minus size={14} />} onClick={() => removeProduct(idx)}>删除</Button>
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">品牌 <span className="text-red-500">*</span></label>
                      {errorFor(`brand-${idx}`)}
                      <Select placeholder="请选择品牌" value={product.brand || ''}
                        onChange={val => updateProduct(idx, { brand: val as string, productName: '', specification: '' })}
                        options={brandOptions} filterable disabled={productModelLoading || !!productModelLoadError || brandOptions.length <= 1} />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">货品名称 <span className="text-red-500">*</span></label>
                      {errorFor(`productName-${idx}`)}
                      <Select placeholder="请先选择品牌" value={product.productName || ''}
                        onChange={val => updateProduct(idx, { productName: val as string, specification: '' })}
                        options={productOptionsMap[product.brand] || [PLACEHOLDER_OPTION]} filterable />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">规格 <span className="text-red-500">*</span></label>
                      {errorFor(`specification-${idx}`)}
                      <Select placeholder="请先选择货品" value={product.specification || ''}
                        onChange={val => updateProduct(idx, { specification: val as string })}
                        options={specOptionsMap[`${product.brand}|${product.productName}`] || [PLACEHOLDER_OPTION]} />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">数量 <span className="text-red-500">*</span></label>
                      {errorFor(`quantity-${idx}`)}
                      <Input type="number" placeholder="数量"
                        value={product.quantity ? String(product.quantity) : ''} onChange={val => {
                          const q = Math.max(0, Number(val));
                          updateProduct(idx, { quantity: q, amount: calculateProductAmount(q, product.unitPrice) });
                        }} />
                    </div>
                    {shouldShowPaymentFields && (
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">单价 <span className="text-red-500">*</span></label>
                        {errorFor(`unitPrice-${idx}`)}
                        <OrderMoneyInput placeholder="单价" unitPrice value={product.unitPrice}
                          onChange={price => updateProduct(idx, { unitPrice: price, amount: calculateProductAmount(product.quantity, price) })} />
                      </div>
                    )}
                    {shouldShowPaymentFields && (
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">金额</label>
                        <Input type="number" placeholder="自动计算" value={product.amount ? String(product.amount) : ''} readOnly />
                      </div>
                    )}
                  </div>
                </div>
              );
            })()
          ))}

          {canApplyDiscounts(form) && (
            <div className="mt-4 pt-4 border-t-2 border-gray-200">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-medium text-gray-600">订单优惠</h4>
                <Button size="small" variant="outline" icon={<Plus size={14} />}
                  onClick={() => changeDiscounts([...form.discounts, { amount: 0, remark: '' }])}>添加优惠</Button>
              </div>
              {errorFor('discounts')}
              {form.discounts.length > 0 && (
                <table className="w-full mt-2 text-left text-xs" aria-label="订单优惠记录">
                  <thead className="text-muted">
                    <tr><th className="w-36 font-normal pb-1">优惠金额（元）</th><th className="font-normal pb-1">备注（选填）</th><th className="w-14" /></tr>
                  </thead>
                  <tbody>{form.discounts.map((item, index) => {
                    const update = (patch: Partial<OrderDiscount>) => changeDiscounts(form.discounts.map((d, i) => i === index ? { ...d, ...patch } : d));
                    return (
                      <tr key={index}>
                        <td className="pr-2 pb-2"><OrderMoneyInput placeholder="优惠金额" value={item.amount} onChange={amount => update({ amount })} /></td>
                        <td className="pb-2"><Input placeholder="如：抹零" value={item.remark} onChange={remark => update({ remark })} /></td>
                        <td className="pb-2 text-right"><Button size="small" theme="danger" variant="text"
                          onClick={() => changeDiscounts(form.discounts.filter((_, i) => i !== index))}>删除</Button></td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              )}
              {form.discounts.length > 0 && <PricingSummary grossCents={grossCents} discountCents={discountCents} dueCents={dueCents} />}
            </div>
          )}

          {/* 订单级收款按优惠后的应收金额校验 */}
          {shouldShowOrderPaymentSection(form) && (
            <div className="mt-4 pt-4 border-t-2 border-gray-200">
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-sm font-medium text-gray-600">订单收款 <span className="text-red-500">*</span></h4>
                <Button size="small" variant="outline" icon={<Plus size={14} />} onClick={addOrderPaymentSplit}>添加收款</Button>
              </div>
              {errorFor('payment')}
              {splits.map((split, splitIndex) => {
                return (
                  <div key={splitIndex} className="grid grid-cols-[minmax(0,1fr)_minmax(80px,28%)_36px] items-center gap-2 mb-2">
                    <Select placeholder="请选择收款账户" value={split.account || ''}
                      onChange={val => {
                        const nextSplits = [...splits];
                        nextSplits[splitIndex] = { ...nextSplits[splitIndex], account: val as string };
                        updateOrderPaymentSplits(nextSplits);
                      }} options={PAYMENT_ACCOUNT_OPTIONS} />
                    <OrderMoneyInput placeholder="金额" value={split.amount}
                      onChange={amount => {
                        const nextSplits = [...splits];
                        nextSplits[splitIndex] = { ...nextSplits[splitIndex], amount };
                        updateOrderPaymentSplits(nextSplits);
                      }} />
                    <Button size="small" variant="text" theme="danger" icon={<Minus size={14} />} title="删除这笔收款" aria-label="删除这笔收款" disabled={splits.length <= 1} onClick={() => removeOrderPaymentSplit(splitIndex)} />
                    {splitIndex === splits.length - 1 && (
                      <div className={`col-span-3 text-xs ${diffCents === 0 ? 'text-muted' : 'text-red-500'}`}>
                        收款合计 {formatCents(splitCents)}，应收金额 {formatCents(dueCents)}{diffCents !== 0 ? `，差额 ${formatCents(diffCents)}` : ''}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* 条件显示的转租赁字段 */}
          {hasTransferProduct && (
            <div className="mt-4 pt-4 border-t-2 border-blue-200">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-sm font-medium text-blue-600">转租赁2 信息（选填）</h4>
                <Button size="small" variant="outline" icon={<Plus size={14} />} onClick={addTransferProduct}>添加一组</Button>
              </div>
              {getTransferRows(form.transferProducts).map((tp, tIdx) => (
                <div key={tIdx} className={`${tIdx > 0 ? 'mt-3 pt-3 border-t border-blue-100' : ''} mb-3`}>
                  {(form.transferProducts.length > 1 || hasTransferInfo(tp)) && (
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs text-blue-400">第 {tIdx + 1} 组</span>
                      <Button size="small" variant="text" theme="danger" icon={<Minus size={14} />} onClick={() => removeTransferProduct(tIdx)}>删除</Button>
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">品牌</label>
                      <Select placeholder="请选择品牌" value={tp.brand || ''}
                        onChange={val => updateTransferProduct(tIdx, { brand: val as string, productName: '', specification: '' })}
                        options={brandOptions} filterable disabled={productModelLoading || !!productModelLoadError || brandOptions.length <= 1} />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">货品名称</label>
                      <Select placeholder="请先选择品牌" value={tp.productName || ''}
                        onChange={val => updateTransferProduct(tIdx, { productName: val as string, specification: '' })}
                        options={transferProductOptionsMap[tp.brand] || [PLACEHOLDER_OPTION]} filterable />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">规格</label>
                      <Select placeholder="请先选择货品" value={tp.specification || ''}
                        onChange={val => updateTransferProduct(tIdx, { specification: val as string })}
                        options={transferSpecOptionsMap[`${tp.brand}|${tp.productName}`] || [PLACEHOLDER_OPTION]} />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">已交租期</label>
                      <Input type="number" placeholder="已交租期"
                        value={tp.paidPeriod ? String(tp.paidPeriod) : ''} onChange={val => updateTransferProduct(tIdx, { paidPeriod: Math.max(0, Number(val)) })} />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">已交租金</label>
                      <OrderMoneyInput placeholder="已交租金" value={tp.paidRent}
                        onChange={paidRent => updateTransferProduct(tIdx, { paidRent })} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ========== Step 4：收件人信息 ========== */}
      {step === 4 && (
        <div className="py-4">
          <h4 className="text-sm font-medium text-gray-600 mb-4">收件人信息</h4>

          {/* 第一步：明确确认是否需要出库 */}
          <div className="mb-4 p-3 rounded-lg border border-gray-200 bg-gray-50">
            {mode === 'add' ? (
              <>
                <div>
                  <div className="text-sm text-gray-700">第一步：该订单是否需要出库？ <span className="text-red-500">*</span></div>
                  <div className="text-xs text-muted mt-0.5">
                    {virtualProductOrder ? '虚拟货品单固定为无需出库' : '请主动选择，不会根据订单类型自动确认'}
                  </div>
                </div>
                {errorFor('outbound')}
                {virtualProductOrder ? (
                  <div className="mt-3 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-500">无需出库（订单状态：不用发货）</div>
                ) : (
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      aria-pressed={outboundDecision === true}
                      className={`rounded-lg border px-3 py-2 text-sm transition-colors ${outboundDecision === true ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200 bg-white text-gray-600 hover:border-blue-300'}`}
                      onClick={() => onOutboundDecisionChange?.(true)}
                    >
                      需要出库
                    </button>
                    <button
                      type="button"
                      aria-pressed={outboundDecision === false}
                      className={`rounded-lg border px-3 py-2 text-sm transition-colors ${outboundDecision === false ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200 bg-white text-gray-600 hover:border-blue-300'}`}
                      onClick={() => onOutboundDecisionChange?.(false)}
                    >
                      无需出库
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm text-gray-700">需要出库</div>
                  <div className="text-xs text-muted mt-0.5">
                    {virtualProductOrder
                      ? '虚拟货品单，无需出库（订单状态：不用发货）'
                      : (form.needsOutbound ? '需生成出库单发货（订单状态：未发货）' : '无需出库（订单状态：不用发货）')}
                  </div>
                </div>
                <Switch value={!!form.needsOutbound} disabled={virtualProductOrder || outboundLocked} onChange={val => onChange(prev => applyNeedsOutbound(prev, !!val))} />
              </div>
            )}
          </div>

          {outboundLocked && <p className="mb-3 text-xs text-amber-800">订单已关联出库单、运单或已有发货记录，不能切换出库状态。修改订单不会改写历史出库和运单信息。</p>}
          {needsOutboundForStep ? (
            <>
                <div className="mb-3">
                  <label className="block text-xs text-gray-500 mb-1">快递方式 <span className="text-red-500">*</span></label>
                  {errorFor('shippingFee')}
                  <Select placeholder="请选择快递方式" value={form.shippingFee || ''}
                    onChange={val => handleShippingFeeChange(val as string)}
                    options={SHIPPING_FEE_OPTIONS} />
                </div>

              {isCustomerPickup ? (
                <div className="mb-3 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-blue-700">
                  客户自提，无需填写收货人、电话和地址。
                </div>
              ) : (
                <>
                  <div className="mb-3 p-3 bg-blue-50/50 rounded-lg border border-blue-100">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-xs text-blue-600 font-medium">粘贴识别</span>
                      <span className="text-xs text-muted">粘贴包含姓名、电话、地址的文本，AI 自动识别填入</span>
                    </div>
                    <div className="flex gap-2">
                      <Textarea placeholder="例：张三 13800138000 北京市朝阳区建国路88号" value={pasteText}
                        onChange={val => setPasteText(val as string)} autosize={{ minRows: 1, maxRows: 3 }} className="flex-1" />
                      <Button theme="primary" size="small" loading={parsing} onClick={handleSmartParse}>识别</Button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3" onFocusCapture={() => archivePlan?.beginEditing()}
                    onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) archivePlan?.endEditing(); }}>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">收货人名称 <span className="text-red-500">*</span></label>
                      {errorFor('consignee')}
                      <Input placeholder="收货人名称"
                        value={form.consignee} onChange={val => onChange(prev => ({ ...prev, consignee: val as string, recipientProfileId: '' }))} />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">收货人电话 <span className="text-red-500">*</span></label>
                      {errorFor('consigneePhone')}
                      <Input placeholder="收货人电话"
                        value={form.consigneePhone} onChange={val => onChange(prev => ({ ...prev, consigneePhone: val as string, recipientProfileId: '' }))} />
                    </div>
                    <div className="col-span-2">
                      <label className="block text-xs text-gray-500 mb-1">收货人地址 <span className="text-red-500">*</span></label>
                      {errorFor('consigneeAddress')}
                      <Input placeholder="收货人地址"
                        value={form.consigneeAddress} onChange={val => onChange(prev => ({ ...prev, consigneeAddress: val as string, recipientProfileId: '' }))} />
                    </div>
                  </div>
                </>
              )}

              {/* 第二步：收件信息完整后明确确认是否自动生成出库单 */}
              {mode === 'add' && autoOutbound && onAutoOutboundChange && (
                outboundDetailsComplete ? (
                  <div className="mt-4 p-3 rounded-lg border border-gray-200 bg-gray-50">
                    {errorFor('autoOutbound')}
                    <div className="text-sm text-gray-700">第二步：是否自动生成出库单？ <span className="text-red-500">*</span></div>
                    <div className="text-xs text-muted mt-0.5">自动生成时将复用上方选择的快递方式</div>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        aria-pressed={autoOutbound.enabled === true}
                        className={`rounded-lg border px-3 py-2 text-sm transition-colors ${autoOutbound.enabled === true ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200 bg-white text-gray-600 hover:border-blue-300'}`}
                        onClick={() => onAutoOutboundChange({ enabled: true })}
                      >
                        自动生成
                      </button>
                      <button
                        type="button"
                        aria-pressed={autoOutbound.enabled === false}
                        className={`rounded-lg border px-3 py-2 text-sm transition-colors ${autoOutbound.enabled === false ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200 bg-white text-gray-600 hover:border-blue-300'}`}
                        onClick={() => onAutoOutboundChange({ enabled: false })}
                      >
                        暂不生成
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 rounded-lg border border-dashed border-gray-200 px-3 py-2 text-xs text-muted">
                    请先完整填写收货人、有效电话、地址和快递方式，再选择是否自动生成出库单。
                  </div>
                )
              )}
            </>
          ) : mode === 'edit' || outboundDecision === false || virtualProductOrder ? (
            <div className="text-xs text-muted p-3">该订单无需出库，无需填写收件人信息。</div>
          ) : null}
        </div>
      )}

      {/* ========== Step 5：备注 & 附件 ========== */}
      {step === 5 && (
        <div className="py-4">
          <div className="mb-4">
            <h4 className="text-sm font-medium text-gray-600 mb-4">备注信息</h4>
            <div>
              <label className="block text-xs text-gray-500 mb-1">客服备注</label>
              <Textarea placeholder="客服备注" value={form.customerRemark}
                onChange={val => updateField('customerRemark', val as string)} autosize={{ minRows: 2, maxRows: 5 }} />
            </div>
          </div>

          {/* 归还状态：租后发货/租后退货时显示 */}
          {showReturnStatus && (
            <div className="mb-4 p-3 bg-orange-50/50 rounded-lg border border-orange-200">
              <h4 className="text-sm font-medium text-orange-600 mb-3">归还状态</h4>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">归还状态 <span className="text-red-500">*</span></label>
                  {errorFor('returnStatus')}
                  <Select placeholder="请选择归还状态" value={form.returnStatus || ''}
                    onChange={val => updateField('returnStatus', val as string)}
                    options={RETURN_STATUS_OPTIONS} />
                </div>
                {form.returnStatus === 'inTransit' && (
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">归还物流单号 <span className="text-red-500">*</span></label>
                    {errorFor('returnTrackingNumbers')}
                    <Input placeholder="多个单号请用逗号或空格分隔，如：SF1234567890, YT9876543210"
                      value={form.returnTrackingNumbers}
                      onChange={val => updateField('returnTrackingNumbers', val as string)} />
                    <p className="text-xs text-muted mt-1">多个单号请用逗号或空格分隔</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {form.attachments && form.attachments.length > 0 && (
            <div className="mb-4">
              <h4 className="text-sm font-medium text-gray-600 mb-3">已有附件</h4>
              <div className="space-y-2">
                {form.attachments.map((att, index) => (
                  <div key={index} className="flex items-center justify-between px-3 py-2 bg-blue-50 rounded-lg">
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <FileDown size={14} className="text-blue-400 flex-shrink-0" />
                      <span className="text-sm text-gray-700 truncate">{att.fileName}</span>
                    </div>
                    <button type="button" aria-label="移除附件" title="移除附件" className="w-6 h-6 flex items-center justify-center text-muted hover:text-red-500 cursor-pointer flex-shrink-0"
                      onClick={() => onChange(prev => ({ ...prev, attachments: prev.attachments.filter((_, i) => i !== index) }))}>
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div>
            <h4 className="text-sm font-medium text-gray-600 mb-3">附件上传</h4>
            <div className="mb-3">
              <input ref={attachInputRef} type="file" multiple className="hidden"
                title="上传订单附件"
                aria-label="上传订单附件"
                onChange={(e) => {
                  // Copy before clearing the input. FileList is live and React may defer the updater.
                  const files = Array.from(e.currentTarget.files ?? []);
                  if (files.length) onAttachFilesChange(prev => [...prev, ...files]);
                  if (attachInputRef.current) attachInputRef.current.value = '';
                }} />
              <Button variant="outline" icon={<Upload size={16} />} onClick={() => attachInputRef.current?.click()}>
                选择附件
              </Button>
              <span className="text-xs text-muted ml-2">支持图片、PDF、Word、Excel等文件</span>
            </div>
            {attachFiles.length > 0 && (
              <div className="space-y-2">
                {attachFiles.map((file, index) => (
                  <div key={index} className="flex items-center justify-between px-3 py-2 bg-gray-50 rounded-lg">
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <Upload size={14} className="text-muted flex-shrink-0" />
                      <span className="text-sm text-gray-700 truncate">{file.name}</span>
                      <span className="text-xs text-muted flex-shrink-0">({(file.size / 1024).toFixed(1)}KB)</span>
                    </div>
                    <button type="button" aria-label="移除附件" title="移除附件" className="w-6 h-6 flex items-center justify-center text-muted hover:text-red-500 cursor-pointer flex-shrink-0"
                      onClick={() => onAttachFilesChange(prev => prev.filter((_, i) => i !== index))}>
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========== Step 6：确认预览 ========== */}
      {step === 6 && (
        <div>
          <h4 className="text-sm font-medium text-gray-600 mb-3">请确认以下信息无误后提交</h4>
          {archivePlan && <div className="mb-3"><OrderCustomerArchiveOption plan={archivePlan}
            onChoice={createCustomerArchive => onChange(prev => ({ ...prev, createCustomerArchive }))}
            onSelect={patch => onChange(prev => ({ ...prev, ...patch }))} /></div>}
          <div className="bg-gray-50 rounded-lg p-4 space-y-2 text-sm">
            <PreviewSection title="基础信息">
              <PreviewItem label="日期" value={form.date} />
              <PreviewItem label="客户名称" value={form.customerName} />
              <PreviewItem label="客户主档案" value={form.customerId ? '已关联' : archivePlan?.checked ? '保存订单时一并建立' : '未关联（待后续整理）'} />
              <PreviewItem label="销售人员" value={form.salesperson} />
            </PreviewSection>
            <PreviewSection title="订单属性">
              <PreviewItem label="订单来源" value={getDictLabel(ORDER_SOURCE_MAP, form.orderSource)} />
              <PreviewItem label="订单属性" value={getDictLabel(ORDER_ATTRIBUTE_MAP, form.orderAttribute)} />
              <PreviewItem label="订单类型" value={getDictLabel(ORDER_TYPE_MAP, form.orderType)} />
              <PreviewItem label="销售渠道" value={getDictLabel(SALES_CHANNEL_MAP, form.salesChannel)} />
              <PreviewItem label="渠道类别" value={getDictLabel(CHANNEL_CATEGORY_MAP, form.channelCategory)} />
              {form.channelCategory === 'platform' && <PreviewItem label="网店订单号" value={form.onlineOrderNumber} />}
            </PreviewSection>
            <PreviewSection title="货品信息">
              {form.products.map((p, i) => {
                const shouldShowPaymentFields = shouldShowProductPaymentFields(form.orderSource, form.orderType, form.orderAttribute, p.brand);
                return (
                  <div key={i} className="text-xs text-gray-600 ml-2 border-l-2 border-blue-200 pl-2 mb-1">
                    货品{i + 1}：{p.brand ? getBrandLabel(p.brand) : '-'} / {p.productName ? getProductLabel(p.productName) : '-'} / {p.specification || '-'}，
                    数量 {p.quantity || 0}{shouldShowPaymentFields ? `，单价 ${formatCNY(p.unitPrice || 0)}，金额 ${formatCNY(p.amount || 0)}` : ''}
                  </div>
                );
              })}
              <DiscountDetails order={form} />
              {shouldShowOrderPaymentSection(form) && (
                <PreviewItem label="收款账户" value={formatPaymentSplits({
                  paymentAccount: form.paymentAccount,
                  amount: getOrderTotalAmount(form),
                  paymentSplits: form.paymentSplits,
                })} />
              )}
            </PreviewSection>
            {hasTransferProduct && transferItems.length > 0 && (
              <PreviewSection title="转租赁2 信息">
                {transferItems.map((t, i) => (
                  <div key={i} className="text-xs text-gray-600 ml-2 border-l-2 border-blue-200 pl-2 mb-1">
                    {transferItems.length > 1 && <span className="text-blue-500 font-medium">第{i + 1}组：</span>}
                    {t.brand ? getBrandLabel(t.brand) : '-'} / {t.productName ? getProductLabel(t.productName) : '-'} / {t.specification || '-'}，
                    已交租期 {t.paidPeriod || '-'}，已交租金 {t.paidRent ? formatCNY(t.paidRent) : '—'}
                  </div>
                ))}
              </PreviewSection>
            )}
            <PreviewSection title="收件人信息">
              <PreviewItem label="是否需要出库" value={needsOutboundForStep ? '是' : '否'} />
              {needsOutboundForStep && !isCustomerPickup && (
                <>
                  <PreviewItem label="收货人名称" value={form.consignee} />
                  <PreviewItem label="收货人电话" value={form.consigneePhone} />
                  <PreviewItem label="收货人地址" value={form.consigneeAddress} />
                </>
              )}
              {needsOutboundForStep && isCustomerPickup && (
                <PreviewItem label="收件信息" value="客户自提，无需填写" />
              )}
              {needsOutboundForStep && (
                <>
                  <PreviewItem label="快递方式" value={getDictLabel(SHIPPING_FEE_MAP, form.shippingFee)} />
                  {mode === 'add' && <PreviewItem label="自动生成出库单" value={autoOutbound?.enabled === true ? '是' : '否'} />}
                </>
              )}
              {mode === 'edit' && form.status === 'shipped' && <PreviewItem label="物流单号" value={form.trackingNumber} />}
              <PreviewItem label="订单状态" value={getDictLabel(ORDER_STATUS_MAP, form.status)} />
            </PreviewSection>
            {showReturnStatus && form.returnStatus && (
              <PreviewSection title="归还状态">
                <PreviewItem label="归还状态" value={getDictLabel(RETURN_STATUS_MAP, form.returnStatus)} />
                {form.returnStatus === 'inTransit' && (
                  <PreviewItem label="归还物流单号" value={form.returnTrackingNumbers || '-'} />
                )}
              </PreviewSection>
            )}
            <PreviewSection title="备注 & 附件">
              <PreviewItem label="客服备注" value={form.customerRemark} />
              <PreviewItem
                label="附件"
                value={[...form.attachments.map(a => a.fileName), ...attachFiles.map(f => f.name)].join(', ') || '无'}
              />
            </PreviewSection>
          </div>
        </div>
      )}

    </WizardLayout>
  );
}

function PreviewSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <h5 className="text-xs font-medium text-gray-500 mb-1 uppercase tracking-wide">{title}</h5>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function PreviewItem({ label, value }: { label: string; value: React.ReactNode }) {
  const display = value === undefined || value === null || value === '' ? '-' : value;
  return (
    <div className="flex gap-2">
      <span className="order-preview-label text-muted w-20 flex-shrink-0 text-right">{label}</span>
      <span className="text-gray-700">{display}</span>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  const display = value === undefined || value === null || value === '' || value === 0 ? '-' : value;
  return (
    <div className="flex py-1.5 border-b border-gray-50">
      <span className="w-32 text-gray-500 flex-shrink-0">{label}</span>
      <div className="text-gray-800">{display}</div>
    </div>
  );
}
