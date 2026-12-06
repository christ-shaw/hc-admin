/**
 * 📖 统一数据字典
 *
 * 本文件是项目中所有数据字典常量和级联数据的唯一数据源（Single Source of Truth）。
 * 所有 import 应优先指向本文件，而非 types/index.ts 或 productDict.ts 中的 re-export。
 */

/* ================================================================
 * 1. 渠道类型映射（入库/出库）
 * ================================================================ */
export const CHANNEL_TYPE_MAP: Record<string, string> = {
  return: '归还',
  afterSale: '售后',
  recycle: '回收',
  purchase: '采购',
  normal: '正常',
};

/* ================================================================
 * 2. 订单字典（key=英文枚举，value=中文展示文本）
 * ================================================================ */
export const ORDER_STATUS_MAP = {
  unshipped: '未发货',
  shipped: '已发货',
  noShip: '不用发货',
  returnReceived: '退货已收',
  returnShipped: '退发已发',
  unknown: '--',
} as const;

export const RETURN_STATUS_MAP = {
  returned: '产品已退回入库',
  inTransit: '产品运输途中',
  notReturned: '客户未退回',
} as const;

/** 出库单状态（系统管理，非用户可编辑字典） */
export const OUTBOUND_STATUS_MAP = {
  cancelled: '已作废',
  pending: '待出库',
  completed: '已出库',
} as const;

export type OutboundStatus = keyof typeof OUTBOUND_STATUS_MAP;

/** 从 ORDER_STATUS_MAP 导出的状态枚举值类型 */
export type OrderStatus = keyof typeof ORDER_STATUS_MAP;

export const ORDER_SOURCE_MAP = {
  new: '新增',
  service: '服务',
} as const;

export type OrderSource = keyof typeof ORDER_SOURCE_MAP;

export const ORDER_ATTRIBUTE_MAP = {
  rental1: '租赁1',
  rental2: '租赁2',
} as const;

export type OrderAttribute = keyof typeof ORDER_ATTRIBUTE_MAP;

export const ORDER_TYPE_MAP = {
  newBusiness: '新增业务',
  postRentalShip: '租后发货',
  postRentalReturn: '租后退货',
  postRentalPayment: '租后款项',
  deposit: '押金',
  repair: '维修',
} as const;

export type OrderType = keyof typeof ORDER_TYPE_MAP;

export const SALES_CHANNEL_MAP = {
  aRrz: 'A人人租',
  fRrz: 'F人人租',
  yuntu: '云途',
  huizuji: '汇租机',
  zujile: '租机乐',
  zhuoshi: '倬石电子',
  yunjie: '云界互联',
  jikejuzhen: '极客矩阵',
  jisushanzu: '极速闪租',
  lRrz: 'L人人租',
  jRrz: 'J人人租',
  gRrz: 'G人人租',
  xZz: 'X/ZZ',
  xLl: 'X/LL',
  xXx: 'X/XX',
  xYy: 'X/YY',
  xHh: 'X/HH'
} as const;

export type SalesChannel = keyof typeof SALES_CHANNEL_MAP;

export const CHANNEL_CATEGORY_MAP = {
  platform: '平台',
  offline: '线下',
} as const;

export type ChannelCategory = keyof typeof CHANNEL_CATEGORY_MAP;

/* ================================================================
 * 3. 发票字典（key=英文枚举，value=中文展示文本）
 * ================================================================ */
export const INVOICE_STATUS_MAP = {
  unpaid: '未开票',
  paid: '已开票',
} as const;

export type InvoiceStatus = keyof typeof INVOICE_STATUS_MAP;

export const INVOICE_CATEGORIES = ['租赁服务费', '二手手机'] as const;
export type InvoiceCategory = typeof INVOICE_CATEGORIES[number];

/* ================================================================
 * 4. 人员 / 收款账户 / 店铺
 * ================================================================ */
export const SALESPERSONS = ['XX', 'YY', 'LL', 'ZZ', 'HH'];

export const PAYMENT_ACCOUNTS = [
  'XX微信',
  'YY微信',
  'ZZ微信',
  'XX支付宝',
  'YY支付宝',
  'ZKP支付宝',
  'XXY支付宝',
  'MAJINGLONG微信',
  '倬石公户',
  '租机乐公户',
  '云途公户',
  '汇创公户',
  'YYFISH',
  'XXFISH',
  'HHFISH',
  '未收款',
  '其他'
];

export const SHOP_NAMES = ['倬石电子', '云途', '租机乐', '汇创', '鸿城数码', '云途人人租'];

/* ================================================================
 * 5. 邮寄费用类型
 * ================================================================ */
export const SHIPPING_FEE_MAP = {
  prepaid: '包邮',
  cod: '到付',
  pickup: '自提',
} as const;

export type ShippingFee = keyof typeof SHIPPING_FEE_MAP;

/* ================================================================
 * 6. 普通数据字典种子（不包含产品三级级联）
 * ================================================================ */
export const DICT_CODES = {
  channelType: 'channel_type',
  orderStatus: 'order_status',
  returnStatus: 'return_status',
  orderSource: 'order_source',
  orderAttribute: 'order_attribute',
  orderType: 'order_type',
  salesChannel: 'sales_channel',
  channelCategory: 'channel_category',
  invoiceStatus: 'invoice_status',
  invoiceCategory: 'invoice_category',
  salesperson: 'salesperson',
  paymentAccount: 'payment_account',
  shopName: 'shop_name',
  shippingFee: 'shipping_fee',
} as const;

export type DictGroupCode = typeof DICT_CODES[keyof typeof DICT_CODES];

export interface DictionarySeedItem {
  value: string;
  label: string;
  enabled?: boolean;
  sort?: number;
  systemItem?: boolean;
}

export interface DictionarySeedGroup {
  code: DictGroupCode;
  name: string;
  category: 'inbound' | 'order' | 'invoice' | 'common';
  editable: boolean;
  sort: number;
  items: DictionarySeedItem[];
}

function mapToSeedItems(dict: Record<string, string>): DictionarySeedItem[] {
  return Object.entries(dict).map(([value, label], index) => ({
    value,
    label,
    enabled: true,
    sort: (index + 1) * 10,
    systemItem: true,
  }));
}

function listToSeedItems(values: readonly string[]): DictionarySeedItem[] {
  return values.map((value, index) => ({
    value,
    label: value,
    enabled: true,
    sort: (index + 1) * 10,
    systemItem: true,
  }));
}

export const DEFAULT_DICTIONARY_GROUPS: DictionarySeedGroup[] = [
  { code: DICT_CODES.channelType, name: '渠道类型', category: 'inbound', editable: true, sort: 10, items: mapToSeedItems(CHANNEL_TYPE_MAP) },
  { code: DICT_CODES.orderStatus, name: '订单状态', category: 'order', editable: true, sort: 20, items: mapToSeedItems(ORDER_STATUS_MAP) },
  { code: DICT_CODES.returnStatus, name: '归还状态', category: 'order', editable: true, sort: 30, items: mapToSeedItems(RETURN_STATUS_MAP) },
  { code: DICT_CODES.orderSource, name: '订单来源', category: 'order', editable: true, sort: 40, items: mapToSeedItems(ORDER_SOURCE_MAP) },
  { code: DICT_CODES.orderAttribute, name: '订单属性', category: 'order', editable: true, sort: 50, items: mapToSeedItems(ORDER_ATTRIBUTE_MAP) },
  { code: DICT_CODES.orderType, name: '订单类型', category: 'order', editable: true, sort: 60, items: mapToSeedItems(ORDER_TYPE_MAP) },
  { code: DICT_CODES.salesChannel, name: '销售渠道', category: 'order', editable: true, sort: 70, items: mapToSeedItems(SALES_CHANNEL_MAP) },
  { code: DICT_CODES.channelCategory, name: '渠道类别', category: 'order', editable: true, sort: 80, items: mapToSeedItems(CHANNEL_CATEGORY_MAP) },
  { code: DICT_CODES.invoiceStatus, name: '发票状态', category: 'invoice', editable: true, sort: 90, items: mapToSeedItems(INVOICE_STATUS_MAP) },
  { code: DICT_CODES.invoiceCategory, name: '发票类目', category: 'invoice', editable: true, sort: 100, items: listToSeedItems(INVOICE_CATEGORIES) },
  { code: DICT_CODES.salesperson, name: '业务员', category: 'common', editable: true, sort: 110, items: listToSeedItems(SALESPERSONS) },
  { code: DICT_CODES.paymentAccount, name: '收款账户', category: 'common', editable: true, sort: 120, items: listToSeedItems(PAYMENT_ACCOUNTS) },
  { code: DICT_CODES.shopName, name: '店铺名称', category: 'common', editable: true, sort: 130, items: listToSeedItems(SHOP_NAMES) },
  { code: DICT_CODES.shippingFee, name: '邮费类型', category: 'common', editable: true, sort: 140, items: mapToSeedItems(SHIPPING_FEE_MAP) },
];

export const DEFAULT_DICTIONARY_GROUP_MAP = Object.fromEntries(
  DEFAULT_DICTIONARY_GROUPS.map(group => [group.code, group])
) as Record<DictGroupCode, DictionarySeedGroup>;

export function getDefaultDictionaryItems(groupCode: DictGroupCode): DictionarySeedItem[] {
  return DEFAULT_DICTIONARY_GROUP_MAP[groupCode]?.items || [];
}

export function getDefaultDictionaryMap(groupCode: DictGroupCode): Record<string, string> {
  return Object.fromEntries(getDefaultDictionaryItems(groupCode).map(item => [item.value, item.label]));
}

/* ================================================================
 * 7. 产品三级级联数据（品牌 → 货品名称 → 规格）
 *    由订单明细表6月份.xlsx「产品资料」工作表生成
 * ================================================================ */
export const PRODUCT_DICT: Record<string, Record<string, string[]>> = {
  '大疆': {
    '大疆pocket3全能版相机': ['默认'],
  },
  '配件': {
    '配件': ['默认'],
  },
  '谷歌': {
    '谷歌2': ['默认'],
    '谷歌3': ['默认'],
    '谷歌3A': ['默认'],
    '谷歌3解BL': ['默认'],
    '谷歌3有锁': ['默认'],
    '谷歌4': ['默认'],
    '谷歌5': ['默认'],
    '谷歌5有锁': ['默认'],
  },
  '红米': {
    '红米10A': ['默认'],
    '红米10X': ['默认'],
    '红米10XPRO': ['默认'],
    '红米12C': ['默认'],
    '红米13C': ['默认'],
    '红米13R': ['默认'],
    '红米6': ['默认'],
    '红米8': ['默认'],
    '红米8A': ['默认'],
    '红米9': ['默认'],
    '红米9A': ['默认'],
    '红米9解BL': ['默认'],
    '红米K20PRO': ['默认'],
    '红米K30': ['默认', '4G', '5G'],
    '红米K304G解BL': ['默认'],
    '红米K305G解BL': ['默认'],
    '红米K30i': ['默认'],
    '红米K30解BL': ['默认'],
    '红米K40': ['默认', '128G', '256G', '游戏版'],
    '红米K40PRO': ['默认'],
    '红米K40解BL': ['默认'],
    '红米k60': ['默认'],
    '红米K80': ['默认'],
    '红米note5': ['默认'],
    '红米note7': ['默认'],
    '红米note7PRO': ['默认'],
    '红米note7PRO解BL': ['默认'],
    '红米note7解BL': ['默认'],
    '红米note8': ['默认'],
    '红米note8PRO': ['默认'],
    '红米note8PRO解BL': ['默认'],
    '红米note8解BL': ['默认'],
    '红米note9 4G': ['默认'],
    '红米note9 5G': ['默认'],
    '红米note94G解BL': ['默认'],
    '红米note95G解BL': ['默认'],
    '红米note9PRO': ['默认'],
    '红米note9PRO解BL': ['默认'],
    '红米note9解BL': ['默认'],
    '红米note10': ['默认'],
    '红米note10PRO': ['默认'],
    '红米note10PRO解BL': ['默认'],
    '红米note10解BL': ['默认'],
    '红米note11': ['默认'],
    '红米note11PRO': ['默认'],
    '红米note11PRO解BL': ['默认'],
    '红米note11解BL': ['默认'],
    '红米note12': ['默认', '128G', '256G'],
    '红米note12PRO': ['默认'],
    '红米note12解BL': ['默认'],
    '红米note13': ['默认'],
    '红米note13PRO': ['默认'],
    '红米note14': ['默认'],
    '红米note14PRO': ['默认'],
    '红米Turbo3': ['默认'],
    '红米Turbo4': ['默认'],
    '红米80':['默认']
  },
  '华为': {
    '华为Davinci': ['默认'],
    '华为Mate8': ['默认'],
    '华为Mate9': ['默认'],
    '华为mate10': ['默认'],
    '华为mate10pro': ['默认'],
    '华为mate20': ['默认'],
    '华为mate30': ['默认', '256G', '4G', '5G'],
    'G华为mate30': ['默认', '4G', '5G'],
    '华为mate30PRO': ['默认'],
    '华为mate40': ['默认'],
    '华为mate40pro': ['默认'],
    '华为matePad': ['默认'],
    '华为P20': ['默认', '256G'],
    '华为P20PRO': ['默认'],
    '华为P30': ['默认'],
    'G华为P30': ['默认'],
    '华为P30PRO': ['默认'],
    'G华为P30PRO': ['默认'],
    '华为P40': ['默认'],
    'G华为P40': ['默认'],
    '华为P40PRO': ['默认'],
    'G华为P40PRO': ['默认'],
    '华为P50': ['默认'],
    'G华为P50': ['默认'],
    '华为P60': ['默认'],
    '华为nova2s': ['默认'],
    '华为nova3': ['默认'],
    '华为nova4': ['默认'],
    '华为nova5PRO': ['默认'],
    'G华为nova5PRO': ['默认'],
    '华为nova6': ['默认'],
    'G华为nova6': ['默认'],
    '华为nova6se': ['默认'],
    'G华为nova6se': ['默认'],
    '华为nova7': ['默认'],
    'G华为nova7': ['默认'],
    '华为nova7SE': ['默认'],
    '华为nova8': ['默认'],
    '华为nova9': ['默认'],
    '华为nova9PRO': ['默认'],
    '华为nova10PRO': ['默认'],
    '华为nova10SE': ['默认'],
    '华为nova12': ['默认'],
    '华为nova13': ['默认'],
    '华为nova13PRO': ['默认'],
    '华为畅享8E': ['默认'],
    '华为畅享10S': ['默认'],
    '华为畅享20SE': ['默认'],
    '华为荣耀8': ['默认'],
    '华为荣耀9': ['默认'],
    '华为荣耀9X': ['默认'],
    '华为荣耀10': ['默认'],
    '华为荣耀20': ['默认'],
    '华为荣耀30': ['默认'],
    '华为荣耀30PRO': ['默认'],
    '华为荣耀30S': ['默认'],
    '华为荣耀50PRO': ['默认'],
    '华为荣耀60pro': ['默认'],
    '华为荣耀V10': ['默认'],
    '华为荣耀V20': ['默认'],
    '华为荣耀V30': ['默认'],
    '华为荣耀X9': ['默认'],
    '华为荣耀X10': ['默认'],
    '华为荣耀X30': ['默认', '128G'],
    '华为荣耀piay3': ['默认'],
    '华为荣耀play5tpro': ['默认'],
  },
  '惠普': {
    'HP电脑': ['默认'],
  },
  '联想': {
    '联想电脑': ['默认'],
  },
  '苹果': {
    'IPADAIR2': ['默认'],
    'ipadair7': ['默认'],
    'IPADMINI': ['默认', '4G', '5G'],
    'ipadmini4': ['默认'],
    'ipadmini5': ['默认'],
    'ipadpro9': ['默认'],
    'ipadpro11': ['默认'],
    'ipadpro12': ['默认'],
    'IRAD7': ['默认'],
    '苹果6': ['默认'],
    '苹果6P': ['默认'],
    '苹果6P配置': ['默认'],
    '苹果6P有锁': ['默认'],
    '苹果6S': ['默认'],
    '苹果6SP': ['默认'],
    '苹果6SP配置': ['默认'],
    '苹果6SP有锁': ['默认'],
    '苹果6S配置': ['默认'],
    '苹果6S有锁': ['默认'],
    '苹果6s信号机': ['默认'],
    '苹果7': ['默认', '128G'],
    '苹果7P': ['默认'],
    '苹果7P信号机': ['默认'],
    '苹果7P有锁': ['默认'],
    '苹果7信号机': ['默认'],
    '苹果7有锁': ['默认'],
    '苹果7配置': ['默认'],
    '苹果8': ['默认', '64G'],
    '苹果8P': ['默认', '64G', '256G'],
    '苹果8P配置': ['默认'],
    '苹果8P有锁': ['默认', '64G'],
    '苹果8零项目': ['默认'],
    '苹果8配置': ['默认', '64G'],
    '苹果8配置有锁': ['默认'],
    '苹果8有锁': ['默认', '64G', '256G'],
    '苹果SE2': ['默认', '0项目', '可做IM', '可做NFC', 'IM'],
    '苹果SE2非零': ['默认'],
    '苹果SE2零项目': ['默认'],
    '苹果SE2配置': ['默认'],
    '苹果SE2配置有锁': ['默认'],
    '苹果SE2有锁': ['默认'],
    '苹果SE3': ['默认'],
    '苹果SE3零项目': ['默认'],
    '苹果SE3配置': ['默认'],
    '苹果SE3有锁': ['默认'],
    '苹果X': ['默认', '64G', '128G', '256G'],
    'G苹果X': ['默认', '128G', '256G'],
    '苹果x有锁': ['默认', '256G'],
    '苹果xs有锁': ['默认', '256G'],
    '苹果xsmax有锁': ['默认'],
    '苹果XS': ['默认', '256G'],
    'G苹果XS': ['默认', '256G'],
    '苹果XSMAX': ['默认'],
    '苹果XR': ['默认', '64G', '128G', '256G'],
    'G苹果XR': ['默认', '128G', '256G'],
    '苹果XR配置': ['默认'],
    '苹果XR有锁': ['默认', '64G', '128G'],
    'G苹果XR有锁': ['默认', '64G', '128G'],
    '苹果11': ['默认', '64G', '128G', '256G'],
    'G苹果11': ['默认', '64G', '128G', '256G', '512G'],
    '苹果11pro': ['默认', '128G', '256G'],
    '苹果11promax': ['默认', '64G', '128G', '256G'],
    'G苹果11promax': ['默认', '64G', '128G'],
    '苹果11有锁': ['默认', '64G', '128G', '256G'],
    '苹果12': ['默认', '64G', '128G', '256G'],
    'G苹果12': ['默认', '128G', '256G'],
    '苹果12mini': ['默认', '64G', '有锁'],
    '苹果12PRO': ['默认'],
    '苹果12promax': ['默认', '128G'],
    '苹果12配置': ['默认'],
    '苹果12有锁': ['128G'],
    'G苹果12有锁': ['默认', '64G', '128G'],
    '苹果13': ['默认', '128G', '256G'],
    'G苹果13': ['默认', '128G', '256G'],
    '苹果13PRO': ['默认', '128G', '256G'],
    'G苹果13PRO': ['默认', '128G', '256G'],
    '苹果13PROMax': ['默认', '128G', '256G'],
    '苹果13配置': ['默认'],
    '苹果14': ['默认', '128G', '256G'],
    '苹果14plus': ['默认', '256G'],
    '苹果14PRO': ['默认', '128G', '256G'],
    '苹果14PROMax': ['默认', '128G', '256G'],
    '苹果15': ['默认', '128G', '256G'],
    '苹果15PRO': ['默认', '128G', '256G', '512G'],
    '苹果15PROmax': ['默认', '256G', '512G'],
    '苹果16': ['默认', '128G', '256G', '512G'],
    '苹果16PRO': ['默认', '128G', '256G', '512G'],
    '苹果16PROmax': ['默认', '256G', '512G'],
    '苹果17': ['默认'],
    '苹果17PRO': ['默认'],
    '苹果17PROMAX': ['默认', '256G'],
  },
  '三星': {
    '三星J3PRO': ['默认'],
    '三星note9': ['默认'],
    '三星note10': ['默认'],
    '三星S8': ['默认'],
    '三星S9': ['默认'],
    '三星S10': ['默认'],
    '三星S20': ['默认'],
    '三星s21': ['默认'],
    '三星S22U': ['默认'],
    '三星S23U': ['默认'],
    '三星S23U有锁': ['默认'],
    '三星S24U': ['默认', '128G'],
    '三星S24U有锁': ['默认'],
  },
  '松下': {
    '松下剃须刀LV54': ['默认'],
  },
  '索尼': {
    'Sony x5': ['默认'],
  },
  '小米': {
    '小米5P': ['默认'],
    '小米6': ['默认'],
    '小米6X': ['默认'],
    '小米6解BL': ['默认'],
    '小米8': ['默认'],
    '小米8SE': ['默认'],
    '小米8解BL': ['默认'],
    '小米9': ['默认'],
    '小米9SE': ['默认'],
    '小米9解BL': ['默认'],
    '小米CC9E': ['默认'],
    '小米civi3': ['默认'],
    '小米10': ['默认'],
    '小米10PRO': ['默认'],
    '小米10S': ['默认'],
    '小米10解BL': ['默认'],
    '小米10青春': ['默认'],
    '小米11': ['默认'],
    '小米11PRO': ['默认'],
    '小米11U': ['默认'],
    '小米11解BL': ['默认'],
    '小米12': ['默认'],
    '小米12PRO': ['默认'],
    '小米12解BL': ['默认'],
    '小米13': ['默认'],
    '小米13U': ['默认'],
    '小米14': ['默认'],
    '小米14PRO': ['默认'],
    '小米14U': ['默认'],
    '小米15': ['默认'],
    '小米15PRO': ['默认'],
  },
  '一加': {
    '一加8': ['默认'],
    '一加8PRO': ['默认'],
    '一加8T': ['默认'],
  },
  '真我': {
    '真我Realme': ['默认'],
    '真我V11S': ['默认'],
    '真我V3': ['默认'],
  },
  'MOTO': {
    'MOTOX40': ['默认'],
  },
  'OPPO': {
    'OPPO r9': ['默认'],
    'OPPO R11P': ['默认'],
    'OPPOR11': ['默认'],
    'OPPOR15': ['默认'],
    'OPPO R17PRO': ['默认'],
    'OPPOR17': ['默认'],
    'OPPOA5': ['默认'],
    'OPPOA32': ['默认'],
    'OPPOA53': ['默认'],
    'OPPOA57': ['默认'],
    'OPPOA58': ['默认'],
    'OPPOA58x': ['默认'],
    'OPPOA72': ['默认'],
    'OPPOA1X': ['默认'],
    'OPPOA92s': ['默认'],
    'OPPOA92S 5G': ['默认'],
    'OPPOA96': ['默认'],
    'OPPOA97': ['默认'],
    'OPPOK5': ['默认'],
    'OPPOK9': ['默认'],
    'OPPO a56': ['默认'],
    'oppo a8': ['默认'],
    'OPPOv11': ['默认'],
    'OPPOReno4': ['默认'],
    'OPPOReno4PRO': ['默认'],
    'OPPOReno4PRO 5G': ['默认'],
    'OPPOReno5': ['默认'],
    'OPPOReno5PRO': ['默认'],
    'OPPOReno6': ['默认'],
    'OPPOReno8': ['默认', '128G', '256G'],
    'OPPOReno13': ['默认'],
    'OPPO Reno13 Pro': ['默认'],
  },
  'vivo': {
    'vivo X200 Pro mini': ['默认', '128G'],
    'vivoS6': ['默认'],
    'vivoy70S': ['默认'],
    'VIVOY5S': ['默认'],
    'VIVOY51s': ['默认'],
    'VIVOy30': ['默认'],
    'VIVOX12': ['默认'],
    'VIVOX21': ['默认'],
    'VIVOX21A': ['默认'],
    'VIVOX27': ['默认'],
    'VIVOS7': ['默认'],
    'VIVOS75': ['默认'],
    'VIVOS10': ['默认'],
    'VIVOS10PRO': ['默认'],
    'VIVOS12': ['默认'],
    'VIVOIQOO': ['默认'],
    'VIVONEXS': ['默认'],
    'VIVO x30': ['默认'],
    'VIVO Y20s': ['默认'],
  },
  '虚拟产品': {
    '平台租金': ['默认'],
    '续期租金': ['默认'],
    '补收差价': ['默认'],
    '全部转租赁2': ['默认'],
    '部分转租赁2': ['默认'],
    '仅退款': ['默认'],
    '利润差额': ['默认'],
    '快递费': ['默认'],
    '维修费': ['默认'],
    '收押金': ['默认'],
    '退押金': ['默认'],
    '押金': ['默认'],
  },
};

/* ================================================================
 * 6. 品牌列表（从 PRODUCT_DICT 派生）
 * ================================================================ */
export const BRANDS = Object.keys(PRODUCT_DICT).sort((a, b) => a.localeCompare(b, 'zh-CN'));

/** 品牌展示别名：数据库与级联 key 保持不变，仅用于前端展示 */
export const BRAND_LABEL_MAP: Record<string, string> = {
  '华为': '菊花',
  'vivo': '蓝厂',
  'OPPO': '绿厂',
  '小米': '粗粮',
  '红米': '红粮',
};

/* ================================================================
 * 7. 通用日志/存储类型字典
 * ================================================================ */
export const RECORD_TYPE_MAP = {
  inbound: '入库',
  outbound: '出库',
} as const;

export const LOG_ACTION_MAP = {
  create: '创建',
  update: '更新',
  delete: '删除',
} as const;

/* ================================================================
 * 8. 辅助函数
 * ================================================================ */

/**
 * 从字典 MAP 获取中文展示文本。优先按 key 查找，若 key 不存在则直接返回原值（兼容数据库中的旧中文数据）。
 * @example getDictLabel(ORDER_STATUS_MAP, 'shipped')  // → '已发货'
 * @example getDictLabel(ORDER_STATUS_MAP, '已发货')   // → '已发货'（fallback：旧数据中文值直接返回）
 */
export function getDictLabel<T extends Record<string, string>>(dict: T, key: string): string {
  return (dict as Record<string, string>)[key] ?? key;
}

/** 获取品牌展示名，未配置别名时返回原 key */
export function getBrandLabel(brand: string): string {
  return BRAND_LABEL_MAP[brand] ?? brand;
}

/** 获取货品名称展示名，存储 key 保持不变 */
export function getProductLabel(productName: string): string {
  if (!productName) return productName;
  return productName
    .replace(/红米/g, '红粮')
    .replace(/华为/g, '菊花')
    .replace(/小米/g, '粗粮')
    .replace(/OPPO/gi, '绿厂')
    .replace(/vivo/gi, '蓝厂');
}

/**
 * 将字典转换为下拉选项数组（label=中文，value=英文 key）
 * @example dictToOptions(ORDER_STATUS_MAP) // → [{ label: '已发货', value: 'shipped' }, ...]
 */
export function dictToOptions<T extends Record<string, string>>(dict: T): { label: string; value: string }[] {
  return Object.entries(dict).map(([value, label]) => ({ label, value }));
}

/** 获取指定品牌下的货品名称列表 */
export function getProductsByBrand(brand: string): string[] {
  return brand ? Object.keys(PRODUCT_DICT[brand] || {}).sort((a, b) => a.localeCompare(b, 'zh-CN')) : [];
}

/** 获取指定品牌+货品名称下的规格列表 */
export function getSpecsByProduct(brand: string, product: string): string[] {
  return (brand && product) ? (PRODUCT_DICT[brand]?.[product] || []) : [];
}
