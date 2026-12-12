import { useEffect, useMemo, useState, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { Table, Button, Input, Select, Tag, Dialog, MessagePlugin, Pagination, Textarea } from 'tdesign-react';
import { Search, RotateCcw, Plus, Eye, Download, Upload, X, ChevronRight, ChevronLeft, Check } from 'lucide-react';
import { InvoiceRecord, InvoiceFilters, CompanyTemplate, InvoiceFile, InvoicePhoneProduct, dictToOptions, getDictLabel } from '../types';
import InvoiceOrderFields, { InvoiceOrderSummary, type InvoiceConflict } from '../components/InvoiceOrderFields';
import { validateLinkedInvoice } from '../utils/invoiceOrders';
import { InvoiceAttachmentPaste } from '../components/InvoiceAttachmentPaste';
import { useInvoices } from '../hooks/useInvoices';
import { callFunction, getCurrentOperatorName, uploadToCloudStorage, getCloudFileURLs } from '../lib/cloudbase';
import { formatDate } from '../utils/format';
import { exportInvoicesExcel, prepareInvoiceFilters } from '../utils/invoiceExcel';
import { DICT_CODES, useDictionaries } from '../contexts/DictionaryContext';
import { useTabDirty } from '../contexts/TabWorkspaceContext';

const STATUS_TAG_THEME: Record<string, 'success' | 'warning' | 'danger' | 'default'> = {
  paid: 'success',
  unpaid: 'warning',
  '已开票': 'success',
  '未开票': 'warning',
};

const INVOICE_IMAGE_ACCEPT = '.bmp,.bpm,.png,.jpg,.jpeg,image/bmp,image/x-ms-bmp,image/png,image/jpeg';
const INVOICE_IMAGE_EXTENSIONS = ['bmp', 'bpm', 'png', 'jpg', 'jpeg'];

function isInvoicePaid(status: string | undefined): boolean {
  return status === 'paid' || status === '已开票';
}

function normalizeInvoiceStatus(status: string | undefined): InvoiceRecord['status'] {
  if (status === '已开票') return 'paid';
  if (status === '未开票') return 'unpaid';
  return (status || 'unpaid') as InvoiceRecord['status'];
}

type InvoiceForm = Omit<InvoiceRecord, '_id' | 'createTime'>;

const EMPTY_PHONE_PRODUCT: InvoicePhoneProduct = {
  model: '',
  quantity: 0,
  unitPrice: 0,
  amount: 0,
};

function normalizePhoneProduct(product: Partial<InvoicePhoneProduct>): InvoicePhoneProduct {
  const quantity = Number(product.quantity) || 0;
  const unitPrice = Number(product.unitPrice) || 0;
  return {
    model: product.model || '',
    quantity,
    unitPrice,
    amount: Math.round(quantity * unitPrice * 100) / 100,
  };
}

/** 新数据读取 phoneProducts，旧数据回退为单条手机货品。 */
function getInvoicePhoneProducts(invoice: Partial<InvoiceRecord>): InvoicePhoneProduct[] {
  if (Array.isArray(invoice.phoneProducts) && invoice.phoneProducts.length > 0) {
    return invoice.phoneProducts.map(normalizePhoneProduct);
  }
  if (invoice.phoneModel || invoice.phoneQuantity || invoice.unitPrice) {
    return [normalizePhoneProduct({
      model: invoice.phoneModel || '',
      quantity: invoice.phoneQuantity || 0,
      unitPrice: invoice.unitPrice || 0,
    })];
  }
  return [];
}

/** 同步多货品、总金额以及兼容旧版本的单货品汇总字段。 */
function syncPhoneProducts(form: InvoiceForm, products: InvoicePhoneProduct[]): InvoiceForm {
  const normalizedProducts = products.map(normalizePhoneProduct);
  const invoiceAmount = Math.round(normalizedProducts.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
  const phoneQuantity = normalizedProducts.reduce((sum, item) => sum + item.quantity, 0);
  return {
    ...form,
    phoneProducts: normalizedProducts,
    invoiceAmount,
    phoneModel: normalizedProducts.map(item => item.model.trim()).filter(Boolean).join('、'),
    phoneQuantity,
    unitPrice: normalizedProducts.length === 1 ? normalizedProducts[0].unitPrice : 0,
  };
}

function changeInvoiceCategory(form: InvoiceForm, category: string): InvoiceForm {
  if (form.entryMode === 'linkedOrders') return { ...form, invoiceCategory: category };
  if (category === '二手手机') {
    const products = getInvoicePhoneProducts(form);
    return syncPhoneProducts(
      { ...form, invoiceCategory: category },
      products.length > 0 ? products : [{ ...EMPTY_PHONE_PRODUCT }],
    );
  }
  return {
    ...form,
    invoiceCategory: category,
    invoiceAmount: 0,
    phoneProducts: [],
    phoneModel: '',
    phoneQuantity: 0,
    unitPrice: 0,
  };
}

function validatePhoneProducts(invoice: Partial<InvoiceRecord>): string | null {
  const products = getInvoicePhoneProducts(invoice);
  if (products.length === 0) return '请至少添加一个手机货品';
  const invalidIndex = products.findIndex(item => !item.model.trim() || item.quantity <= 0 || item.unitPrice <= 0);
  if (invalidIndex < 0) return null;
  const item = products[invalidIndex];
  if (!item.model.trim()) return `请填写第 ${invalidIndex + 1} 个货品的手机型号`;
  if (item.quantity <= 0) return `请填写第 ${invalidIndex + 1} 个货品的数量`;
  return `请填写第 ${invalidIndex + 1} 个货品的单价`;
}

const EMPTY_INVOICE: InvoiceForm = {
  applyDate: '',
  companyName: '',
  applicant: '',
  shopName: '',
  status: 'unpaid',
  taxId: '',
  registeredAddress: '',
  contactPhone: '',
  bankName: '',
  bankAccount: '',
  bankCode: '',
  invoiceCategory: '',
  invoiceAmount: 0,
  remark: '',
  phoneProducts: [],
  phoneModel: '',
  phoneQuantity: 0,
  unitPrice: 0,
  attachments: [],
};

export function Invoices() {
  const invoices = useInvoices();
  const dictionaries = useDictionaries();
  const INVOICE_STATUS_MAP = dictionaries.getMap(DICT_CODES.invoiceStatus);
  const invoiceStatusOptions = useMemo(() => dictToOptions(INVOICE_STATUS_MAP), [INVOICE_STATUS_MAP]);
  const invoiceCategoryOptions = dictionaries.getOptions(DICT_CODES.invoiceCategory);
  const shopNameOptions = dictionaries.getOptions(DICT_CODES.shopName);

  const [filters, setFilters] = useState<InvoiceFilters>({});
  const [exportVisible, setExportVisible] = useState(false);
  const [exportStartDate, setExportStartDate] = useState('');
  const [exportEndDate, setExportEndDate] = useState('');
  const [exporting, setExporting] = useState(false);
  const exportInProgressRef = useRef(false);
  const [detailVisible, setDetailVisible] = useState(false);
  const [currentRecord, setCurrentRecord] = useState<InvoiceRecord | null>(null);
  const [addVisible, setAddVisible] = useState(false);
  const [addForm, setAddForm] = useState<Omit<InvoiceRecord, '_id' | 'createTime'>>(EMPTY_INVOICE);
  const [invoiceSession, setInvoiceSession] = useState(0);
  const [addConflicts, setAddConflicts] = useState<InvoiceConflict[]>([]);
  const [editConflicts, setEditConflicts] = useState<InvoiceConflict[]>([]);
  const [relatedInvoice, setRelatedInvoice] = useState<InvoiceRecord | null>(null);
  const [addStep, setAddStep] = useState(1); // 1=选择店铺, 2=公司信息, 3=开票类目和金额, 4=上传附件
  const [editVisible, setEditVisible] = useState(false);
  const [editForm, setEditForm] = useState<Omit<InvoiceRecord, '_id' | 'createTime'>>(EMPTY_INVOICE);
  const [editId, setEditId] = useState('');
  const [deleteConfirmVisible, setDeleteConfirmVisible] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<InvoiceRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [companySuggestions, setCompanySuggestions] = useState<CompanyTemplate[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [companySelected, setCompanySelected] = useState(false);
  const [companyConfirmVisible, setCompanyConfirmVisible] = useState(false);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const suggestionsRef = useRef<HTMLDivElement>(null);

  // 开票上传相关状态
  const [invoiceUploadVisible, setInvoiceUploadVisible] = useState(false);
  const [uploadTarget, setUploadTarget] = useState<InvoiceRecord | null>(null);
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  // 新增发票 - 附件上传相关状态
  const [addAttachFiles, setAddAttachFiles] = useState<File[]>([]);
  const addAttachInputRef = useRef<HTMLInputElement>(null);

  // 编辑发票 - 附件上传相关状态
  const [editAttachFiles, setEditAttachFiles] = useState<File[]>([]);
  const [editExistingAttachments, setEditExistingAttachments] = useState<InvoiceFile[]>([]);
  const editAttachInputRef = useRef<HTMLInputElement>(null);

  // 预览相关状态
  const [previewVisible, setPreviewVisible] = useState(false);
  const [previewRecord, setPreviewRecord] = useState<InvoiceRecord | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Array<{ fileID: string; tempFileURL: string; fileName: string }>>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const addInitialRef = useRef('');
  const editInitialRef = useRef('');

  useTabDirty(
    (addVisible && !!addInitialRef.current && (
      JSON.stringify(addForm) !== addInitialRef.current || addAttachFiles.length > 0
    ))
      || (editVisible && !!editInitialRef.current && (
        JSON.stringify({ form: editForm, attachments: editExistingAttachments }) !== editInitialRef.current
        || editAttachFiles.length > 0
      ))
      || (invoiceUploadVisible && uploadFiles.length > 0),
    '开票管理',
  );

  const location = useLocation();
  const lastQueryKey = useRef('');
  useEffect(() => {
    if (location.pathname !== '/invoices' || lastQueryKey.current === location.key) return;
    if (location.state?.pendingInvoices) {
      const pendingFilter = { status: 'unpaid' };
      setFilters(pendingFilter);
      void invoices.fetchRecords(1, pendingFilter);
    } else if (!lastQueryKey.current) {
      void invoices.fetchRecords();
    }
    lastQueryKey.current = location.key;
  }, [location.pathname, location.key, location.state, invoices.fetchRecords]);

  // 点击外部关闭建议列表
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (suggestionsRef.current && !suggestionsRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  /** 搜索公司 */
  const searchCompanies = async (keyword: string) => {
    if (!keyword.trim()) {
      setCompanySuggestions([]);
      setShowSuggestions(false);
      return;
    }
    try {
      const result = await callFunction<{ success?: boolean; data: CompanyTemplate[] }>('queryCompanies', {
        data: { companyName: keyword.trim(), limit: 10 },
      });
      const list = result.data || [];
      setCompanySuggestions(list);
      setShowSuggestions(list.length > 0);
    } catch {
      setCompanySuggestions([]);
    }
  };

  /** 公司名称输入变化 */
  const handleCompanyNameChange = (val: string) => {
    setAddForm(prev => ({
      ...prev,
      companyName: val as string,
      taxId: '',
      registeredAddress: '',
      contactPhone: '',
      bankName: '',
      bankAccount: '',
      bankCode: '',
    }));
    setCompanySelected(false);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => searchCompanies(val as string), 300);
  };

  /** 选中公司建议 */
  const handleSelectCompany = (company: CompanyTemplate) => {
    setAddForm(prev => ({
      ...prev,
      companyName: company.companyName,
      taxId: company.taxId || '',
      registeredAddress: company.registeredAddress || '',
      contactPhone: company.contactPhone || '',
      bankName: company.bankName || '',
      bankAccount: company.bankAccount || '',
      bankCode: company.bankCode || '',
    }));
    setCompanySelected(true);
    setShowSuggestions(false);
    setCompanySuggestions([]);
  };

  const handleSearch = () => {
    try {
      void invoices.fetchRecords(1, prepareInvoiceFilters(filters));
    } catch (err) {
      MessagePlugin.warning(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportOpen = () => {
    setExportStartDate('');
    setExportEndDate('');
    setExportVisible(true);
  };

  const handleExport = async () => {
    if (exportInProgressRef.current) return;
    if (!exportStartDate || !exportEndDate) {
      MessagePlugin.warning('请选择导出的开始日期和结束日期');
      return;
    }
    if (exportStartDate > exportEndDate) {
      MessagePlugin.warning('开始日期不能晚于结束日期');
      return;
    }
    exportInProgressRef.current = true;
    setExporting(true);
    try {
      const count = await exportInvoicesExcel({
        startDate: exportStartDate,
        endDate: exportEndDate,
      }, INVOICE_STATUS_MAP);
      if (count === 0) {
        MessagePlugin.warning('所选时间段内没有可导出的发票');
      } else {
        MessagePlugin.success(`已导出 ${count} 条发票`);
        setExportVisible(false);
      }
    } catch (err) {
      MessagePlugin.error(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      exportInProgressRef.current = false;
      setExporting(false);
    }
  };

  const handleReset = () => {
    setFilters({});
    invoices.fetchRecords(1, {});
  };

  const handleDetail = (record: InvoiceRecord) => {
    setCurrentRecord(record);
    setDetailVisible(true);
  };

  /** 新增 */
  const handleAddOpen = async () => {
    const today = new Date();
    const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const applicant = await getCurrentOperatorName();
    const form: InvoiceForm = { ...EMPTY_INVOICE, entryMode: 'linkedOrders', applyDate: dateStr, applicant };
    setInvoiceSession(prev => prev + 1);
    setAddConflicts([]);
    setAddForm(form);
    addInitialRef.current = JSON.stringify(form);
    setAddStep(1);
    setAddAttachFiles([]);
    setAddVisible(true);
  };

  /** 新增 - 下一步 */
  const handleAddNext = () => {
    if (addStep === 1 && !addForm.shopName) {
      MessagePlugin.warning('请选择店铺');
      return;
    }
    if (addStep === 2 && !addForm.companyName.trim()) {
      MessagePlugin.warning('请填写单位名称');
      return;
    }
    if (addStep === 3) {
      const linkedError = validateLinkedInvoice(addForm);
      if (linkedError) { MessagePlugin.warning(linkedError); return; }
      if (!addForm.invoiceCategory) {
        MessagePlugin.warning('请选择开票类目');
        return;
      }
      if (addForm.entryMode !== 'linkedOrders' && addForm.invoiceCategory === '二手手机') {
        const validationMessage = validatePhoneProducts(addForm);
        if (validationMessage) {
          MessagePlugin.warning(validationMessage);
          return;
        }
      }
      if (!addForm.invoiceAmount || addForm.invoiceAmount <= 0) {
        MessagePlugin.warning('请填写开票金额');
        return;
      }
    }
    setAddStep(prev => Math.min(prev + 1, 4));
  };

  /** 新增 - 上一步 */
  const handleAddPrev = () => {
    setAddStep(prev => Math.max(prev - 1, 1));
  };

  const handleAddSave = async () => {
    const linkedError = validateLinkedInvoice(addForm);
    if (linkedError) { MessagePlugin.warning(linkedError); setAddStep(3); return; }
    setSaving(true);
    try {
      if (!companySelected) {
        const queryResult = await callFunction<{ success?: boolean; data: CompanyTemplate[] }>('queryCompanies', {
          data: { companyName: addForm.companyName.trim(), limit: 1 },
        });
        const existing = queryResult.data || [];
        if (existing.length === 0) {
          setSaving(false);
          setCompanyConfirmVisible(true);
          return;
        }
      }
      // 先上传附件到云存储
      const attachments: InvoiceFile[] = [...(addForm.attachments || [])];
      for (const file of addAttachFiles) {
        const timestamp = Date.now();
        const ext = file.name.split('.').pop() || 'bin';
        const cloudPath = `invoices/attachments/${timestamp}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const fileID = await uploadToCloudStorage(cloudPath, file);
        attachments.push({ fileID, fileName: file.name });
      }

      const formToSave = { ...addForm, attachments };

      await doSaveInvoice(formToSave);
    } catch (err) {
      MessagePlugin.error('新增异常: ' + String(err));
      setSaving(false);
    }
  };

  /** 确认保存公司信息并提交发票 */
  const handleCompanyConfirm = async () => {
    setCompanyConfirmVisible(false);
    setSaving(true);
    try {
      await callFunction('saveCompany', {
        data: {
          company: {
            companyName: addForm.companyName.trim(),
            taxId: addForm.taxId || '',
            registeredAddress: addForm.registeredAddress || '',
            contactPhone: addForm.contactPhone || '',
            bankName: addForm.bankName || '',
            bankAccount: addForm.bankAccount || '',
            bankCode: addForm.bankCode || '',
          },
        },
      });

      // 上传附件
      const attachments: InvoiceFile[] = [...(addForm.attachments || [])];
      for (const file of addAttachFiles) {
        const timestamp = Date.now();
        const ext = file.name.split('.').pop() || 'bin';
        const cloudPath = `invoices/attachments/${timestamp}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const fileID = await uploadToCloudStorage(cloudPath, file);
        attachments.push({ fileID, fileName: file.name });
      }

      await doSaveInvoice({ ...addForm, attachments });
    } catch (err) {
      MessagePlugin.error('新增异常: ' + String(err));
      setSaving(false);
    }
  };

  /** 实际保存发票 */
  const doSaveInvoice = async (formToSave?: Omit<InvoiceRecord, '_id' | 'createTime'>) => {
    if (formToSave) { setAddForm(formToSave); setAddAttachFiles([]); }
    const result = await invoices.addInvoice(formToSave || addForm);
    if (result.success) {
      MessagePlugin.success('新增发票申请成功');
      setAddVisible(false);
      setAddForm(EMPTY_INVOICE);
      setAddStep(1);
      setAddAttachFiles([]);
      setCompanySelected(false);
    } else {
      setAddConflicts(result.conflicts || []);
      if (result.conflicts?.length) setAddStep(3);
      MessagePlugin.error('新增失败: ' + (result.errMsg || '未知错误'));
    }
    setSaving(false);
  };

  /** 编辑 */
  const handleEditOpen = (record: InvoiceRecord) => {
    const form = {
      applyDate: record.applyDate,
      companyName: record.companyName,
      applicant: record.applicant,
      shopName: record.shopName,
      status: normalizeInvoiceStatus(record.status),
      taxId: record.taxId,
      registeredAddress: record.registeredAddress,
      contactPhone: record.contactPhone,
      bankName: record.bankName,
      bankAccount: record.bankAccount,
      bankCode: record.bankCode,
      invoiceCategory: record.invoiceCategory,
      invoiceAmount: record.invoiceAmount,
      remark: record.remark || '',
      entryMode: record.entryMode || 'manual',
      linkedOrders: record.linkedOrders || [],
      linkedOrderTotal: record.linkedOrderTotal,
      amountAdjustmentReason: record.amountAdjustmentReason || '',
      phoneProducts: getInvoicePhoneProducts(record),
      phoneModel: record.phoneModel || '',
      phoneQuantity: record.phoneQuantity || 0,
      unitPrice: record.unitPrice || 0,
      invoiceFiles: record.invoiceFiles,
      attachments: record.attachments,
      completedTime: record.completedTime,
    };
    setInvoiceSession(prev => prev + 1);
    setEditConflicts([]);
    setEditId(record._id);
    setEditExistingAttachments(record.attachments || []);
    setEditAttachFiles([]);
    setEditForm(form);
    editInitialRef.current = JSON.stringify({ form, attachments: record.attachments || [] });
    setEditVisible(true);
  };

  const handleEditSave = async () => {
    const linkedError = validateLinkedInvoice(editForm);
    if (linkedError) { MessagePlugin.warning(linkedError); return; }
    if (!editForm.invoiceCategory) { MessagePlugin.warning('请选择开票类目'); return; }
    if (!editForm.companyName.trim()) {
      MessagePlugin.warning('请填写单位名称');
      return;
    }
    if (editForm.entryMode !== 'linkedOrders' && editForm.invoiceCategory === '二手手机') {
      const validationMessage = validatePhoneProducts(editForm);
      if (validationMessage) {
        MessagePlugin.warning(validationMessage);
        return;
      }
    }
    if (!editForm.invoiceAmount || editForm.invoiceAmount <= 0) {
      MessagePlugin.warning('请填写开票金额');
      return;
    }
    setSaving(true);
    try {
      // 上传新增附件
      const newAttachments: InvoiceFile[] = [];
      for (const file of editAttachFiles) {
        const timestamp = Date.now();
        const ext = file.name.split('.').pop() || 'bin';
        const cloudPath = `invoices/attachments/${timestamp}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const fileID = await uploadToCloudStorage(cloudPath, file);
        newAttachments.push({ fileID, fileName: file.name });
      }
      const allAttachments = [...editExistingAttachments, ...newAttachments];
      setEditExistingAttachments(allAttachments);
      setEditAttachFiles([]);
      const original = JSON.parse(editInitialRef.current).form as InvoiceForm;
      const edited = { ...editForm, attachments: allAttachments };
      const changes = Object.fromEntries(Object.entries(edited).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(original[key as keyof InvoiceForm]))) as Partial<InvoiceRecord>;
      const success = await invoices.updateInvoice(editId, changes, result => {
        setEditConflicts(result.conflicts || []);
        MessagePlugin.error(result.errMsg || '修改失败');
      });
      if (success) {
        MessagePlugin.success('修改发票成功');
        setEditVisible(false);
      }
    } catch (err) {
      MessagePlugin.error('修改异常: ' + String(err));
    } finally {
      setSaving(false);
    }
  };

  /** 删除 */
  const handleDeleteConfirm = (record: InvoiceRecord) => {
    setDeleteTarget(record);
    setDeleteConfirmVisible(true);
  };

  const handleDeleteExec = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const success = await invoices.deleteInvoice(deleteTarget._id);
      if (success) {
        MessagePlugin.success('删除成功');
        setDeleteConfirmVisible(false);
        setDeleteTarget(null);
      } else {
        MessagePlugin.error('删除失败');
      }
    } catch (err) {
      MessagePlugin.error('删除异常: ' + String(err));
    } finally {
      setDeleting(false);
    }
  };

  /** 开票 - 打开上传弹窗 */
  const handleOpenInvoice = (record: InvoiceRecord) => {
    setUploadTarget(record);
    setUploadFiles([]);
    setInvoiceUploadVisible(true);
  };

  /** 选择上传文件 */
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    const selectedFiles = Array.from(files);
    const validFiles = selectedFiles.filter(isSupportedInvoiceImageFile);
    if (validFiles.length < selectedFiles.length) {
      MessagePlugin.warning('仅支持 BMP、PNG、JPEG 格式图片');
    }
    setUploadFiles(prev => [...prev, ...validFiles]);
    // 重置 input 以便再次选择同一文件
    if (uploadInputRef.current) uploadInputRef.current.value = '';
  };

  /** 移除已选文件 */
  const handleRemoveFile = (index: number) => {
    setUploadFiles(prev => prev.filter((_, i) => i !== index));
  };

  /** 确认开票 - 上传文件并更新状态 */
  const handleConfirmInvoice = async () => {
    if (!uploadTarget || uploadFiles.length === 0) {
      MessagePlugin.warning('请选择要上传的电子发票图片');
      return;
    }
    setUploading(true);
    try {
      const invoiceFiles: InvoiceFile[] = [];
      // 串行上传每张图片
      for (const file of uploadFiles) {
        const timestamp = Date.now();
        const ext = file.name.split('.').pop() || 'png';
        const cloudPath = `invoices/invoices_img/${uploadTarget._id}_${timestamp}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const fileID = await uploadToCloudStorage(cloudPath, file);
        invoiceFiles.push({ fileID, fileName: file.name });
      }

      // 更新发票记录：状态改为已开票，保存文件列表和完成时间
      const now = new Date();
      const completedTime = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const success = await invoices.updateInvoice(uploadTarget._id, {
        status: 'paid',
        invoiceFiles,
        completedTime,
      });
      if (success) {
        MessagePlugin.success('开票成功');
        setInvoiceUploadVisible(false);
        setUploadTarget(null);
        setUploadFiles([]);
      } else {
        MessagePlugin.error('开票失败');
      }
    } catch (err) {
      MessagePlugin.error('开票异常: ' + String(err));
    } finally {
      setUploading(false);
    }
  };

  // 主预览弹窗灯箱状态
  const [previewLightboxSrc, setPreviewLightboxSrc] = useState<string | null>(null);
  const [previewLightboxAlt, setPreviewLightboxAlt] = useState('');

  /** 预览电子发票 */
  const handlePreview = async (record: InvoiceRecord) => {
    setPreviewRecord(record);
    setPreviewVisible(true);
    setPreviewLoading(true);
    setPreviewUrls([]);
    try {
      if (record.invoiceFiles && record.invoiceFiles.length > 0) {
        const fileIDs = record.invoiceFiles.map(f => f.fileID);
        const urls = await getCloudFileURLs(fileIDs);
        setPreviewUrls(urls.map((u, i) => ({
          ...u,
          fileName: record.invoiceFiles![i]?.fileName || `图片${i + 1}`,
        })));
      }
    } catch (err) {
      MessagePlugin.error('获取图片链接失败');
    } finally {
      setPreviewLoading(false);
    }
  };

  /** 下载单张图片 */
  const handleDownloadImage = (url: string, fileName: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const columns = [
    { colKey: 'applyDate', title: '申请日期', width: 110, cell: ({ row }: { row: InvoiceRecord }) => formatDate(row.applyDate, false) },
    { colKey: 'companyName', title: '公司名称', width: 180, ellipsis: true },
    { colKey: 'shopName', title: '店铺名字', width: 100 },
    {
      colKey: 'invoiceAmount',
      title: '开票金额',
      width: 100,
      cell: ({ row }: { row: InvoiceRecord }) => row.invoiceAmount ? `¥${row.invoiceAmount}` : '-',
    },
    { colKey: 'linkedOrders', title: '关联订单', width: 110, cell: ({ row }: { row: InvoiceRecord }) => row.entryMode === 'linkedOrders' ? `${row.linkedOrders?.length || 0} 张订单` : '手工填写' },
    { colKey: 'applicant', title: '开票申请人', width: 90 },
    { colKey: 'remark', title: '备注', width: 180, ellipsis: true, cell: ({ row }: { row: InvoiceRecord }) => row.remark || '-' },
    {
      colKey: 'status', title: '开票状态', width: 90,
      cell: ({ row }: { row: InvoiceRecord }) => {
        const theme = STATUS_TAG_THEME[row.status] || 'default';
        return <Tag theme={theme} variant="light">{getDictLabel(INVOICE_STATUS_MAP, row.status)}</Tag>;
      },
    },
    {
      colKey: 'op', title: '操作', width: 280, fixed: 'right' as const,
      cell: ({ row }: { row: InvoiceRecord }) => (
        <div className="flex gap-1 flex-wrap">
          <Button variant="text" theme="primary" size="small"
            onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleDetail(row); }}>
            详情
          </Button>
          <Button variant="text" theme="primary" size="small"
            onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleEditOpen(row); }}>
            编辑
          </Button>
          <Button variant="text" theme="danger" size="small"
            onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleDeleteConfirm(row); }}>
            删除
          </Button>
          {isInvoicePaid(row.status) ? (
            <Button variant="text" theme="primary" size="small"
              onClick={(e: React.MouseEvent) => { e.stopPropagation(); handlePreview(row); }}>
              <Download size={14} className="mr-0.5" />下载
            </Button>
          ) : (
            <Button variant="text" theme="success" size="small"
              onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleOpenInvoice(row); }}>
              <Upload size={14} className="mr-0.5" />开票
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-800">发票管理</h1>
          <p className="text-gray-500 mt-1">管理开票申请</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={<Download size={16} />} onClick={handleExportOpen}>导出 Excel</Button>
          <Button theme="primary" icon={<Plus size={16} />} onClick={handleAddOpen}>
            新增发票申请
          </Button>
        </div>
      </div>

      {/* 筛选栏 */}
      <div className="glass-card p-4">
        <div className="flex flex-wrap gap-3 items-end">
          <div className="w-48">
            <label className="block text-xs text-gray-500 mb-1">公司名称</label>
            <Input placeholder="请输入公司名称" value={filters.companyName || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, companyName: val as string }))} />
          </div>
          <div className="w-40">
            <label className="block text-xs text-gray-500 mb-1">开票申请人</label>
            <Input placeholder="请输入申请人" value={filters.applicant || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, applicant: val as string }))} />
          </div>
          <div className="w-36">
            <label className="block text-xs text-gray-500 mb-1">开票状态</label>
            <Select placeholder="全部" value={filters.status || undefined}
              onChange={(val) => setFilters(prev => ({ ...prev, status: val as string }))}
              options={[{ label: '全部', value: '' }, ...invoiceStatusOptions]}
              popupProps={{ attach: 'body' }} />
          </div>
          <div className="w-full sm:w-auto">
            <label className="block text-xs text-gray-500 mb-1">申请日期</label>
            <div className="flex items-center gap-2">
              <input type="date" aria-label="申请开始日期" title="申请开始日期"
                className="h-8 min-w-0 flex-1 rounded border border-gray-300 px-2 text-sm focus:border-blue-500 focus:outline-none"
                value={filters.startDate || ''} max={filters.endDate || undefined}
                onChange={e => setFilters(prev => ({ ...prev, startDate: e.target.value }))} />
              <span className="text-xs text-gray-400">至</span>
              <input type="date" aria-label="申请结束日期" title="申请结束日期"
                className="h-8 min-w-0 flex-1 rounded border border-gray-300 px-2 text-sm focus:border-blue-500 focus:outline-none"
                value={filters.endDate || ''} min={filters.startDate || undefined}
                onChange={e => setFilters(prev => ({ ...prev, endDate: e.target.value }))} />
            </div>
          </div>
          <div className="flex items-end gap-2">
            <Button theme="primary" icon={<Search size={16} />} onClick={handleSearch}>查询</Button>
            <Button variant="outline" icon={<RotateCcw size={16} />} onClick={handleReset}>重置</Button>
          </div>
        </div>
        <p className="mt-3 text-xs text-gray-400">按申请日期筛选，包含开始和结束当天；日期留空表示不限。</p>
      </div>

      {/* 表格 */}
      <div className="glass-card min-w-0 overflow-hidden">
        {invoices.error && (
          <div role="alert" className="border-b border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
            查询失败：{invoices.error}。已保留上次查询结果，请重试。
          </div>
        )}
        <div className="max-w-full overflow-x-auto">
          <Table
            data={invoices.records}
            columns={columns}
            loading={invoices.loading}
            rowKey="_id"
            tableLayout="fixed"
            hover
            stripe
          />
        </div>
        {/* 分页 */}
        <div className="overflow-x-auto border-t border-gray-100 p-4">
          <Pagination
            current={invoices.currentPage}
            pageSize={invoices.pageSize}
            total={invoices.totalRecords}
            totalContent={`共 ${invoices.totalRecords} 条`}
            pageSizeOptions={[10, 20, 50, 100]}
            showJumper
            disabled={invoices.loading}
            onChange={({ current, pageSize }) => { void invoices.changePage(current, pageSize); }}
          />
        </div>
      </div>

      {/* 导出独立选择日期，不读取或修改列表查询条件。 */}
      <Dialog header="导出发票" visible={exportVisible} width="520px"
        onClose={() => { if (!exportInProgressRef.current) setExportVisible(false); }}
        closeOnOverlayClick={!exporting} closeOnEscKeydown={!exporting}
        footer={
          <div className="flex justify-end gap-2">
            <Button disabled={exporting} onClick={() => setExportVisible(false)}>取消</Button>
            <Button theme="primary" icon={<Download size={16} />} loading={exporting} onClick={handleExport}>导出 Excel</Button>
          </div>
        }>
        <div className="space-y-4">
          <p className="text-sm text-gray-500">请选择申请日期范围，将导出该时间段内的全部发票，包含开始和结束当天。</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="invoice-export-start" className="mb-1 block text-xs text-gray-500">开始日期 <span className="text-red-500">*</span></label>
              <input id="invoice-export-start" type="date" required disabled={exporting}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
                value={exportStartDate} max={exportEndDate || undefined}
                onChange={e => setExportStartDate(e.target.value)} />
            </div>
            <div>
              <label htmlFor="invoice-export-end" className="mb-1 block text-xs text-gray-500">结束日期 <span className="text-red-500">*</span></label>
              <input id="invoice-export-end" type="date" required disabled={exporting}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
                value={exportEndDate} min={exportStartDate || undefined}
                onChange={e => setExportEndDate(e.target.value)} />
            </div>
          </div>
          <div className="rounded-lg bg-gray-50 p-3 text-xs leading-6 text-gray-500">
            <p>文件格式：Excel（.xlsx）</p>
            <p>导出字段：申请日期、公司名称、店铺名字、开票金额、开票申请人、开票状态</p>
          </div>
        </div>
      </Dialog>

      {/* 详情弹窗 */}
      <Dialog header="发票详情" visible={detailVisible} onClose={() => setDetailVisible(false)} width="600px"
        footer={<Button onClick={() => setDetailVisible(false)}>关闭</Button>}>
        {currentRecord && (
          <div className="space-y-2 text-sm">
            <DetailRow label="申请日期" value={formatDate(currentRecord.applyDate, false)} />
            <DetailRow label="单位名称" value={currentRecord.companyName} />
            <DetailRow label="店铺名字" value={currentRecord.shopName} />
            <DetailRow label="开票申请人" value={currentRecord.applicant} />
            <DetailRow label="开票状态" value={
              <Tag theme={STATUS_TAG_THEME[currentRecord.status] || 'default'} variant="light">
                {getDictLabel(INVOICE_STATUS_MAP, currentRecord.status)}
              </Tag>
            } />
            <DetailRow label="纳税人识别号" value={currentRecord.taxId} />
            <DetailRow label="注册地址" value={currentRecord.registeredAddress} />
            <DetailRow label="联系电话" value={currentRecord.contactPhone} />
            <DetailRow label="开户行名称" value={currentRecord.bankName} />
            <DetailRow label="账号" value={currentRecord.bankAccount} />
            <DetailRow label="开户行行号" value={currentRecord.bankCode} />
            <DetailRow label="开票类目" value={currentRecord.invoiceCategory} />
            {currentRecord.entryMode !== 'linkedOrders' && currentRecord.invoiceCategory === '二手手机' && (
              <DetailRow label="手机货品" value={
                <div className="space-y-2 w-full">
                  {getInvoicePhoneProducts(currentRecord).map((item, index) => (
                    <div key={`${item.model}-${index}`} className="flex items-center justify-between gap-4 rounded-lg bg-gray-50 px-3 py-2">
                      <div className="min-w-0">
                        <div className="font-medium text-gray-800 truncate">{index + 1}. {item.model || '-'}</div>
                        <div className="text-xs text-gray-500 mt-0.5">{item.quantity} 台 × ¥{item.unitPrice}</div>
                      </div>
                      <span className="font-medium text-gray-800 whitespace-nowrap">¥{item.amount}</span>
                    </div>
                  ))}
                </div>
              } />
            )}
            <InvoiceOrderSummary form={currentRecord} renderAttachments={files => <InvoiceAttachmentPreview files={files} />} />
            <DetailRow label="备注" value={<span className="whitespace-pre-wrap break-words">{currentRecord.remark || '-'}</span>} />
            <DetailRow label="开票金额" value={currentRecord.invoiceAmount ? `¥${currentRecord.invoiceAmount}` : '-'} />
            {currentRecord.attachments && currentRecord.attachments.length > 0 && (
              <div className="py-2 border-b border-gray-50">
                <span className="text-gray-500 text-sm mb-2 block">开票附件</span>
                <InvoiceAttachmentPreview files={currentRecord.attachments} />
              </div>
            )}
            {isInvoicePaid(currentRecord.status) && (
              <>
                <div className="border-t border-gray-100 pt-3 mt-3">
                  <h4 className="font-medium text-gray-700 mb-2">开票完成信息</h4>
                </div>
                {currentRecord.invoiceFiles && currentRecord.invoiceFiles.length > 0 && (
                  <DetailRow label="电子发票" value={
                    <InvoiceImagePreview files={currentRecord.invoiceFiles} />
                  } />
                )}
                <DetailRow label="开票完成时间" value={currentRecord.completedTime ? formatDate(currentRecord.completedTime) : '-'} />
              </>
            )}
          </div>
        )}
      </Dialog>

      {/* 新增发票弹窗 - 分步向导 */}
      <Dialog
        header="新增发票申请"
        visible={addVisible}
        onClose={() => setAddVisible(false)}
        width="680px"
        footer={
          <div className="flex justify-between">
            <div>
              {addStep > 1 && (
                <Button variant="outline" icon={<ChevronLeft size={16} />} onClick={handleAddPrev}>上一步</Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button onClick={() => setAddVisible(false)}>取消</Button>
              {addStep < 4 ? (
                <Button theme="primary" icon={<ChevronRight size={16} />} onClick={handleAddNext}>下一步</Button>
              ) : (
                <Button theme="primary" loading={saving} icon={<Check size={16} />} onClick={handleAddSave}>提交申请</Button>
              )}
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          {/* 步骤指示器 */}
          <div className="flex items-center justify-center gap-0 mb-2">
            {[
              { step: 1, label: '选择店铺' },
              { step: 2, label: '公司信息' },
              { step: 3, label: '订单与金额' },
              { step: 4, label: '附件与确认' },
            ].map((item, idx) => (
              <div key={item.step} className="flex items-center">
                <div className="flex flex-col items-center">
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium ${
                    addStep > item.step
                      ? 'bg-blue-500 text-white'
                      : addStep === item.step
                        ? 'bg-blue-500 text-white'
                        : 'bg-gray-200 text-gray-500'
                  }`}>
                    {addStep > item.step ? <Check size={16} /> : item.step}
                  </div>
                  <span className={`text-xs mt-1 ${addStep >= item.step ? 'text-blue-600 font-medium' : 'text-gray-400'}`}>
                    {item.label}
                  </span>
                </div>
                {idx < 3 && (
                  <div className={`w-16 h-0.5 mx-2 mb-4 ${addStep > item.step ? 'bg-blue-500' : 'bg-gray-200'}`} />
                )}
              </div>
            ))}
          </div>

          {/* 步骤1: 选择店铺 */}
          {addStep === 1 && (
            <div className="py-4">
              <h4 className="text-sm font-medium text-gray-600 mb-4">请选择开票店铺</h4>
              <div className="w-full">
                <label className="block text-xs text-gray-500 mb-1">店铺名字 <span className="text-red-500">*</span></label>
                <Select placeholder="请选择店铺" value={addForm.shopName || undefined}
                  onChange={val => setAddForm(prev => ({ ...prev, shopName: val as string }))}
                  options={shopNameOptions}
                  popupProps={{ attach: 'body' }}
                  size="large" />
              </div>
            </div>
          )}

          {/* 步骤2: 公司信息 */}
          {addStep === 2 && (
            <div className="max-h-[55vh] overflow-auto px-1">
              <div className="mb-4">
                <h4 className="text-sm font-medium text-gray-600 mb-2">公司信息</h4>
                <div className="grid grid-cols-2 gap-3">
                  <div className="col-span-2 relative">
                    <label className="block text-xs text-gray-500 mb-1">单位名称 <span className="text-red-500">*</span></label>
                    <Input placeholder="输入单位名称搜索" value={addForm.companyName}
                      onChange={val => handleCompanyNameChange(val as string)} />
                    {showSuggestions && companySuggestions && companySuggestions.length > 0 && (
                      <div ref={suggestionsRef} className="absolute z-50 left-0 right-0 top-full mt-1 bg-white border border-gray-200 rounded-lg shadow-sm max-h-48 overflow-auto">
                        {companySuggestions.map(company => (
                          <button key={company._id} type="button"
                            className="w-full px-3 py-2 text-left text-sm hover:bg-blue-50 border-b border-gray-100 last:border-0 cursor-pointer"
                            onClick={() => handleSelectCompany(company)}>
                            <div className="font-medium text-gray-800">{company.companyName}</div>
                            <div className="text-xs text-gray-400">{company.taxId}</div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs text-gray-500 mb-1">纳税人识别号</label>
                    <Input placeholder="纳税人识别号" value={addForm.taxId}
                      onChange={val => setAddForm(prev => ({ ...prev, taxId: val as string }))} />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs text-gray-500 mb-1">注册地址</label>
                    <Input placeholder="注册地址" value={addForm.registeredAddress}
                      onChange={val => setAddForm(prev => ({ ...prev, registeredAddress: val as string }))} />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">联系电话</label>
                    <Input placeholder="联系电话" value={addForm.contactPhone}
                      onChange={val => setAddForm(prev => ({ ...prev, contactPhone: val as string }))} />
                  </div>
                </div>
              </div>
              <div>
                <h4 className="text-sm font-medium text-gray-600 mb-2">开户行信息</h4>
                <div className="grid grid-cols-2 gap-3">
                  <div className="col-span-2">
                    <label className="block text-xs text-gray-500 mb-1">开户行名称</label>
                    <Input placeholder="开户行名称" value={addForm.bankName}
                      onChange={val => setAddForm(prev => ({ ...prev, bankName: val as string }))} />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">开户行行号</label>
                    <Input placeholder="开户行行号" value={addForm.bankCode}
                      onChange={val => setAddForm(prev => ({ ...prev, bankCode: val as string }))} />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">账号</label>
                    <Input placeholder="账号" value={addForm.bankAccount}
                      onChange={val => setAddForm(prev => ({ ...prev, bankAccount: val as string }))} />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 步骤3: 开票类目和金额 */}
          <div hidden={addStep !== 3}>
            <div className="py-4">
              <h4 className="text-sm font-medium text-gray-600 mb-4">开票类目和金额</h4>
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs text-gray-500 mb-1">开票类目 <span className="text-red-500">*</span></label>
                  <Select placeholder="请选择开票类目" value={addForm.invoiceCategory || undefined}
                    onChange={val => setAddForm(prev => changeInvoiceCategory(prev, val as string))}
                    options={invoiceCategoryOptions}
                    popupProps={{ attach: 'body', zIndex: 6000 }}
                    size="large" />
                </div>

                <InvoiceOrderFields key={invoiceSession} form={addForm} onChange={setAddForm} conflicts={addConflicts} renderAttachments={files => <InvoiceAttachmentPreview files={files} />} onViewInvoice={setRelatedInvoice} />
                {/* 二手手机 - 动态字段 */}
                {addForm.entryMode !== 'linkedOrders' && addForm.invoiceCategory === '二手手机' && (
                  <div className="col-span-2">
                    <PhoneProductEditor
                      products={getInvoicePhoneProducts(addForm)}
                      onChange={products => setAddForm(prev => syncPhoneProducts(prev, products))}
                    />
                  </div>
                )}

                {/* 租赁服务费 - 手动输入金额 */}
                {addForm.entryMode !== 'linkedOrders' && addForm.invoiceCategory === '租赁服务费' && (
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">开票金额 <span className="text-red-500">*</span></label>
                    <Input type="number" placeholder="请输入开票金额" value={addForm.invoiceAmount ? String(addForm.invoiceAmount) : ''}
                      onChange={val => setAddForm(prev => ({ ...prev, invoiceAmount: Number(val) }))} />
                  </div>
                )}
              </div>
              {/* 已填信息确认 */}
              <div className="mt-6 p-3 bg-gray-50 rounded-lg">
                <h5 className="text-xs font-medium text-gray-500 mb-2">已填信息确认</h5>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div><span className="text-gray-400">店铺：</span><span className="text-gray-700">{addForm.shopName || '-'}</span></div>
                  <div><span className="text-gray-400">单位：</span><span className="text-gray-700">{addForm.companyName || '-'}</span></div>
                  <div><span className="text-gray-400">申请人：</span><span className="text-gray-700">{addForm.applicant || '-'}</span></div>
                  <div><span className="text-gray-400">类目：</span><span className="text-gray-700">{addForm.invoiceCategory || '-'}</span></div>
                  {addForm.entryMode !== 'linkedOrders' && addForm.invoiceCategory === '二手手机' && (
                    <>
                      <div><span className="text-gray-400">货品：</span><span className="text-gray-700">{getInvoicePhoneProducts(addForm).length} 项</span></div>
                      <div><span className="text-gray-400">总数量：</span><span className="text-gray-700">{addForm.phoneQuantity || 0} 台</span></div>
                    </>
                  )}
                  <div><span className="text-gray-400">金额：</span><span className="text-gray-700 font-medium">¥{addForm.invoiceAmount || 0}</span></div>
                </div>
              </div>
            </div>
          </div>

          {/* 步骤4: 上传附件 */}
          {addStep === 4 && (
            <div className="py-4">
              <InvoiceOrderSummary form={addForm} renderAttachments={files => <InvoiceAttachmentPreview files={files} />} />
              <h4 className="text-sm font-medium text-gray-600 my-4">补充开票附件（可选）</h4>
              {!!addForm.attachments?.length && <div className="space-y-2 mb-3"><InvoiceAttachmentPreview files={addForm.attachments} />{addForm.attachments.map((file, index) => <div key={`${file.fileID}-${index}`} className="flex items-center justify-between text-xs"><span>{file.fileName}</span><Button size="small" variant="text" theme="danger" onClick={() => setAddForm(prev => ({ ...prev, attachments: prev.attachments?.filter((_, i) => i !== index) }))}>移除附件</Button></div>)}</div>}
              <div>
                <input
                  ref={addAttachInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  title="上传开票附件"
                  aria-label="上传开票附件"
                  onChange={(e) => {
                    const files = e.target.files;
                    if (files) {
                      setAddAttachFiles(prev => [...prev, ...Array.from(files)]);
                    }
                    if (addAttachInputRef.current) addAttachInputRef.current.value = '';
                  }}
                />
                <Button variant="outline" icon={<Upload size={16} />} onClick={() => addAttachInputRef.current?.click()}>
                  选择附件
                </Button>
                <span className="text-xs text-gray-400 ml-2">支持图片、PDF、Word、Excel等文件</span>
              </div>
              <InvoiceAttachmentPaste onFiles={files => setAddAttachFiles(prev => [...prev, ...files])} />
              {addAttachFiles.length > 0 && (
                <div className="mt-3 space-y-2">
                  {addAttachFiles.map((file, index) => (
                    <div key={index} className="flex items-center justify-between px-3 py-2 bg-gray-50 rounded-lg">
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <Upload size={14} className="text-gray-400 flex-shrink-0" />
                        <span className="text-sm text-gray-700 truncate">{file.name}</span>
                        <span className="text-xs text-gray-400 flex-shrink-0">({(file.size / 1024).toFixed(1)}KB)</span>
                      </div>
                      <button
                        type="button"
                        className="w-6 h-6 flex items-center justify-center text-gray-400 hover:text-red-500 cursor-pointer flex-shrink-0"
                        onClick={() => setAddAttachFiles(prev => prev.filter((_, i) => i !== index))}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-4">
                <label className="block text-xs text-gray-500 mb-1">备注（选填）</label>
                <Textarea aria-label="发票备注" placeholder="填写本次开票的补充说明" value={addForm.remark || ''} maxlength={2000} autosize={{ minRows: 3, maxRows: 6 }} onChange={value => setAddForm(prev => ({ ...prev, remark: String(value) }))} />
                <p className="mt-1 text-xs text-gray-400">最多 2000 字</p>
              </div>
              {/* 完整信息确认 */}
              <div className="mt-6 p-3 bg-gray-50 rounded-lg">
                <h5 className="text-xs font-medium text-gray-500 mb-2">提交信息确认</h5>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div><span className="text-gray-400">店铺：</span><span className="text-gray-700">{addForm.shopName || '-'}</span></div>
                  <div><span className="text-gray-400">单位：</span><span className="text-gray-700">{addForm.companyName || '-'}</span></div>
                  <div><span className="text-gray-400">申请人：</span><span className="text-gray-700">{addForm.applicant || '-'}</span></div>
                  <div><span className="text-gray-400">类目：</span><span className="text-gray-700">{addForm.invoiceCategory || '-'}</span></div>
                  {addForm.entryMode !== 'linkedOrders' && addForm.invoiceCategory === '二手手机' && (
                    <div><span className="text-gray-400">手机货品：</span><span className="text-gray-700">{getInvoicePhoneProducts(addForm).length} 项 / {addForm.phoneQuantity || 0} 台</span></div>
                  )}
                  <div><span className="text-gray-400">金额：</span><span className="text-gray-700 font-medium">¥{addForm.invoiceAmount || 0}</span></div>
                  <div><span className="text-gray-400">附件：</span><span className="text-gray-700">{addAttachFiles.length}个文件</span></div>
                </div>
              </div>
            </div>
          )}
        </div>
      </Dialog>

      {/* 编辑发票弹窗 */}
      <Dialog
        header="编辑发票"
        visible={editVisible}
        onClose={() => { setEditVisible(false); setEditAttachFiles([]); setEditExistingAttachments([]); }}
        width="680px"
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => { setEditVisible(false); setEditAttachFiles([]); setEditExistingAttachments([]); }}>取消</Button>
            <Button theme="primary" loading={saving} onClick={handleEditSave}>保存</Button>
          </div>
        }
      >
        <InvoiceFormFields
          key={`${editId}-${invoiceSession}`}
          form={editForm}
          onChange={setEditForm}
          invoiceId={editId}
          conflicts={editConflicts}
          onViewInvoice={setRelatedInvoice}
          isEdit
          editExistingAttachments={editExistingAttachments}
          onRemoveExistingAttachment={(index) => setEditExistingAttachments(prev => prev.filter((_, i) => i !== index))}
          editAttachFiles={editAttachFiles}
          onEditAttachFilesChange={setEditAttachFiles}
          editAttachInputRef={editAttachInputRef}
          invoiceCategoryOptions={invoiceCategoryOptions}
          shopNameOptions={shopNameOptions}
          invoiceStatusOptions={invoiceStatusOptions}
        />
      </Dialog>

      <Dialog header="关联发票详情" visible={!!relatedInvoice} onClose={() => setRelatedInvoice(null)} width="680px" footer={null}>
        {relatedInvoice && <div className="space-y-3"><DetailRow label="公司名称" value={relatedInvoice.companyName} /><DetailRow label="申请日期" value={relatedInvoice.applyDate} /><DetailRow label="开票类目" value={relatedInvoice.invoiceCategory} /><DetailRow label="开票状态" value={getDictLabel(INVOICE_STATUS_MAP, relatedInvoice.status)} /><DetailRow label="开票金额" value={`¥${relatedInvoice.invoiceAmount}`} /><DetailRow label="备注" value={<span className="whitespace-pre-wrap break-words">{relatedInvoice.remark || '-'}</span>} /><InvoiceOrderSummary form={relatedInvoice} renderAttachments={files => <InvoiceAttachmentPreview files={files} />} /></div>}
      </Dialog>
      {/* 删除确认弹窗 */}
      <Dialog
        header="确认删除"
        visible={deleteConfirmVisible}
        onClose={() => { setDeleteConfirmVisible(false); setDeleteTarget(null); }}
        width="420px"
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => { setDeleteConfirmVisible(false); setDeleteTarget(null); }}>取消</Button>
            <Button theme="danger" loading={deleting} onClick={handleDeleteExec}>确认删除</Button>
          </div>
        }
      >
        <p className="text-gray-600">
          确定要删除 <span className="font-medium text-gray-900">{deleteTarget?.companyName}</span> 的发票申请吗？此操作不可撤销。
        </p>
      </Dialog>

      {/* 公司不存在确认弹窗 */}
      <Dialog
        header="提示"
        visible={companyConfirmVisible}
        onClose={() => setCompanyConfirmVisible(false)}
        width="420px"
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setCompanyConfirmVisible(false)}>取消</Button>
            <Button theme="primary" onClick={handleCompanyConfirm}>继续</Button>
          </div>
        }
      >
        <p className="text-gray-600">
          公司「<span className="font-medium text-gray-900">{addForm.companyName}</span>」不在系统数据库中，系统将自动保存该公司信息，是否继续？
        </p>
      </Dialog>

      {/* 开票上传弹窗 */}
      <Dialog
        header="上传电子发票"
        visible={invoiceUploadVisible}
        onClose={() => { setInvoiceUploadVisible(false); setUploadTarget(null); setUploadFiles([]); }}
        width="560px"
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => { setInvoiceUploadVisible(false); setUploadTarget(null); setUploadFiles([]); }}>取消</Button>
            <Button theme="primary" loading={uploading} onClick={handleConfirmInvoice}>确认开票</Button>
          </div>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-gray-500">
            为 <span className="font-medium text-gray-800">{uploadTarget?.companyName}</span> 上传电子发票二维码图片（支持 BMP、PNG、JPEG，多张）
          </p>
          <div>
            <input
              ref={uploadInputRef}
              type="file"
              accept={INVOICE_IMAGE_ACCEPT}
              multiple
              className="hidden"
              title="上传电子发票二维码图片"
              aria-label="上传电子发票二维码图片"
              onChange={handleFileSelect}
            />
            <Button variant="outline" icon={<Upload size={16} />} onClick={() => uploadInputRef.current?.click()}>
              选择图片
            </Button>
          </div>
          {invoiceUploadVisible && <InvoiceAttachmentPaste onFiles={files => setUploadFiles(prev => [...prev, ...files])} acceptFile={isSupportedInvoiceImageFile} rejectionMessage="电子发票仅支持 BMP、PNG、JPEG 图片" />}
          {uploadFiles.length > 0 && (
            <div className="grid grid-cols-3 gap-3">
              {uploadFiles.map((file, index) => (
                <div key={index} className="relative group border border-gray-200 rounded-lg overflow-hidden">
                  <LocalInvoiceImagePreview file={file} className="w-full h-28 object-contain bg-gray-50" />
                  <button
                    type="button"
                    className="absolute top-1 right-1 w-6 h-6 bg-black/50 rounded-full flex items-center justify-center text-white opacity-0 group-hover:opacity-100 cursor-pointer"
                    onClick={() => handleRemoveFile(index)}
                  >
                    <X size={14} />
                  </button>
                  <div className="px-2 py-1 text-xs text-gray-500 truncate">{file.name}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Dialog>

      {/* 预览/下载弹窗 */}
      <Dialog
        header="电子发票预览"
        visible={previewVisible}
        onClose={() => { setPreviewVisible(false); setPreviewRecord(null); setPreviewUrls([]); setPreviewLightboxSrc(null); }}
        width="680px"
        footer={<Button onClick={() => { setPreviewVisible(false); setPreviewRecord(null); setPreviewUrls([]); setPreviewLightboxSrc(null); }}>关闭</Button>}
      >
        {previewLoading ? (
          <div className="flex justify-center py-8 text-gray-400">加载中...</div>
        ) : previewUrls.length === 0 ? (
          <div className="flex justify-center py-8 text-gray-400">暂无电子发票图片</div>
        ) : (
          <div className="grid grid-cols-2 gap-4 max-h-[60vh] overflow-auto">
            {previewUrls.map((item, index) => {
              const isImg = isImageFile(item.fileName);
              return (
                <div key={index} className="border border-gray-200 rounded-lg overflow-hidden">
                  {isImg ? (
                    <div className="cursor-pointer" onClick={() => { setPreviewLightboxSrc(item.tempFileURL); setPreviewLightboxAlt(item.fileName); }}>
                      <ImageWithBmpSupport src={item.tempFileURL} alt={item.fileName} className="w-full h-48 object-contain bg-gray-50" />
                    </div>
                  ) : (
                    <div className="w-full h-48 flex flex-col items-center justify-center bg-gray-50">
                      <Download size={32} className="text-gray-300 mb-2" />
                      <span className="text-xs text-gray-400">非图片文件</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between px-3 py-2 bg-gray-50">
                    <span className="text-xs text-gray-500 truncate flex-1">{item.fileName}</span>
                    <Button
                      variant="text"
                      theme="primary"
                      size="small"
                      icon={<Download size={14} />}
                      onClick={() => handleDownloadImage(item.tempFileURL, item.fileName)}
                    >
                      下载
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {previewLightboxSrc && (
          <ImageLightbox src={previewLightboxSrc} alt={previewLightboxAlt} onClose={() => { setPreviewLightboxSrc(null); setPreviewLightboxAlt(''); }} />
        )}
      </Dialog>
    </div>
  );
}

function PhoneProductEditor({ products, onChange }: {
  products: InvoicePhoneProduct[];
  onChange: (products: InvoicePhoneProduct[]) => void;
}) {
  const currentProducts = products.length > 0 ? products : [{ ...EMPTY_PHONE_PRODUCT }];
  const total = currentProducts.reduce((sum, item) => sum + item.amount, 0);

  const updateProduct = (index: number, patch: Partial<InvoicePhoneProduct>) => {
    onChange(currentProducts.map((item, itemIndex) => (
      itemIndex === index ? normalizePhoneProduct({ ...item, ...patch }) : item
    )));
  };

  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50/60 p-3">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <div className="text-sm font-medium text-gray-700">手机货品</div>
          <div className="text-xs text-gray-400 mt-0.5">支持添加多个型号，金额按货品自动汇总</div>
        </div>
        <Button
          variant="outline"
          size="small"
          icon={<Plus size={14} />}
          onClick={() => onChange([...currentProducts, { ...EMPTY_PHONE_PRODUCT }])}
        >
          添加货品
        </Button>
      </div>

      <div className="space-y-3">
        {currentProducts.map((item, index) => (
          <div key={index} className="rounded-lg border border-gray-200 bg-white p-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-gray-500">货品 {index + 1}</span>
              <button
                type="button"
                aria-label={`删除货品 ${index + 1}`}
                disabled={currentProducts.length === 1}
                className="w-6 h-6 flex items-center justify-center rounded text-gray-400 hover:text-red-500 hover:bg-red-50 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                onClick={() => onChange(currentProducts.filter((_, itemIndex) => itemIndex !== index))}
              >
                <X size={14} />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-6">
                <label className="block text-xs text-gray-500 mb-1">手机型号 <span className="text-red-500">*</span></label>
                <Input
                  placeholder="例如：iPhone 15 Pro 256G"
                  value={item.model}
                  onChange={val => updateProduct(index, { model: val as string })}
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block text-xs text-gray-500 mb-1">数量 <span className="text-red-500">*</span></label>
                <Input
                  type="number"
                  placeholder="数量"
                  value={item.quantity > 0 ? String(item.quantity) : ''}
                  onChange={val => updateProduct(index, { quantity: Number(val) || 0 })}
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block text-xs text-gray-500 mb-1">单价 <span className="text-red-500">*</span></label>
                <Input
                  type="number"
                  placeholder="单价"
                  value={item.unitPrice > 0 ? String(item.unitPrice) : ''}
                  onChange={val => updateProduct(index, { unitPrice: Number(val) || 0 })}
                />
              </div>
            </div>
            <div className="text-right text-xs text-gray-500 mt-2">
              小计 <span className="font-medium text-gray-800">¥{item.amount.toFixed(2)}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between border-t border-gray-200 mt-3 pt-3">
        <span className="text-xs text-gray-500">共 {currentProducts.length} 项，{currentProducts.reduce((sum, item) => sum + item.quantity, 0)} 台</span>
        <span className="text-sm text-gray-600">开票金额 <strong className="text-base text-blue-600 ml-2">¥{total.toFixed(2)}</strong></span>
      </div>
    </div>
  );
}

/** 发票表单字段（新增/编辑共用） */
function InvoiceFormFields({ form, onChange, invoiceId, conflicts, onViewInvoice, isEdit = false, onCompanyNameChange, companySuggestions, showSuggestions, onSelectCompany, suggestionsRef, editExistingAttachments, onRemoveExistingAttachment, editAttachFiles, onEditAttachFilesChange, editAttachInputRef, invoiceCategoryOptions, shopNameOptions, invoiceStatusOptions }: {
  form: Omit<InvoiceRecord, '_id' | 'createTime'>;
  onChange: React.Dispatch<React.SetStateAction<Omit<InvoiceRecord, '_id' | 'createTime'>>>;
  isEdit?: boolean;
  invoiceId?: string;
  conflicts?: InvoiceConflict[];
  onViewInvoice: (record: InvoiceRecord) => void;
  onCompanyNameChange?: (val: string) => void;
  companySuggestions?: CompanyTemplate[];
  showSuggestions?: boolean;
  onSelectCompany?: (company: CompanyTemplate) => void;
  suggestionsRef?: React.RefObject<HTMLDivElement>;
  editExistingAttachments?: InvoiceFile[];
  onRemoveExistingAttachment?: (index: number) => void;
  editAttachFiles?: File[];
  onEditAttachFilesChange?: React.Dispatch<React.SetStateAction<File[]>>;
  editAttachInputRef?: React.RefObject<HTMLInputElement>;
  invoiceCategoryOptions: Array<{ label: string; value: string }>;
  shopNameOptions: Array<{ label: string; value: string }>;
  invoiceStatusOptions: Array<{ label: string; value: string }>;
}) {
  return (
    <div className="space-y-4 max-h-[70vh] overflow-auto px-1">
      {/* 公司信息 */}
      <div>
        <h4 className="text-sm font-medium text-gray-600 mb-2">公司信息</h4>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2 relative">
            <label className="block text-xs text-gray-500 mb-1">单位名称 <span className="text-red-500">*</span></label>
            <Input placeholder="输入单位名称搜索" value={form.companyName}
              onChange={val => {
                if (onCompanyNameChange) {
                  onCompanyNameChange(val as string);
                } else {
                  onChange(prev => ({ ...prev, companyName: val as string }));
                }
              }} />
            {showSuggestions && companySuggestions && companySuggestions.length > 0 && (
              <div ref={suggestionsRef} className="absolute z-50 left-0 right-0 top-full mt-1 bg-white border border-gray-200 rounded-lg shadow-sm max-h-48 overflow-auto">
                {companySuggestions.map(company => (
                  <button key={company._id} type="button"
                    className="w-full px-3 py-2 text-left text-sm hover:bg-blue-50 border-b border-gray-100 last:border-0 cursor-pointer"
                    onClick={() => onSelectCompany?.(company)}>
                    <div className="font-medium text-gray-800">{company.companyName}</div>
                    <div className="text-xs text-gray-400">{company.taxId}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="col-span-2">
            <label className="block text-xs text-gray-500 mb-1">纳税人识别号</label>
            <Input placeholder="纳税人识别号" value={form.taxId}
              onChange={val => onChange(prev => ({ ...prev, taxId: val as string }))} />
          </div>
          <div className="col-span-2">
            <label className="block text-xs text-gray-500 mb-1">注册地址</label>
            <Input placeholder="注册地址" value={form.registeredAddress}
              onChange={val => onChange(prev => ({ ...prev, registeredAddress: val as string }))} />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">联系电话</label>
            <Input placeholder="联系电话" value={form.contactPhone}
              onChange={val => onChange(prev => ({ ...prev, contactPhone: val as string }))} />
          </div>
        </div>
      </div>

      {/* 开户行信息 */}
      <div>
        <h4 className="text-sm font-medium text-gray-600 mb-2">开户行信息</h4>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <label className="block text-xs text-gray-500 mb-1">开户行名称</label>
            <Input placeholder="开户行名称" value={form.bankName}
              onChange={val => onChange(prev => ({ ...prev, bankName: val as string }))} />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">开户行行号</label>
            <Input placeholder="开户行行号" value={form.bankCode}
              onChange={val => onChange(prev => ({ ...prev, bankCode: val as string }))} />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">账号</label>
            <Input placeholder="账号" value={form.bankAccount}
              onChange={val => onChange(prev => ({ ...prev, bankAccount: val as string }))} />
          </div>
        </div>
      </div>

      {/* 开票类目、店铺和金额 */}
      <div>
        <h4 className="text-sm font-medium text-gray-600 mb-2">开票类目和金额</h4>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-gray-500 mb-1">开票类目</label>
            <Select placeholder="请选择开票类目" value={form.invoiceCategory || undefined}
              onChange={val => onChange(prev => changeInvoiceCategory(prev, val as string))}
              options={invoiceCategoryOptions}
              popupProps={{ attach: 'body', zIndex: 6000 }} />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">店铺名字 <span className="text-red-500">*</span></label>
            <Select placeholder="请选择店铺" value={form.shopName || undefined}
              onChange={val => onChange(prev => ({ ...prev, shopName: val as string }))}
              options={shopNameOptions}
              popupProps={{ attach: 'body' }} />
          </div>

          <InvoiceOrderFields form={form} onChange={onChange} invoiceId={invoiceId} conflicts={conflicts} renderAttachments={files => <InvoiceAttachmentPreview files={files} />} onViewInvoice={onViewInvoice} />
          {/* 二手手机 - 动态字段 */}
          {form.entryMode !== 'linkedOrders' && form.invoiceCategory === '二手手机' && (
            <div className="col-span-2">
              <PhoneProductEditor
                products={getInvoicePhoneProducts(form)}
                onChange={products => onChange(prev => syncPhoneProducts(prev, products))}
              />
            </div>
          )}

          {/* 租赁服务费 - 手动输入金额 */}
          {form.entryMode !== 'linkedOrders' && form.invoiceCategory === '租赁服务费' && (
            <div>
              <label className="block text-xs text-gray-500 mb-1">开票金额</label>
              <Input type="number" placeholder="开票金额" value={form.invoiceAmount ? String(form.invoiceAmount) : ''}
                onChange={val => onChange(prev => ({ ...prev, invoiceAmount: Number(val) }))} />
            </div>
          )}

          {/* 未选择类目 - 显示金额输入 */}
          {form.entryMode !== 'linkedOrders' && !form.invoiceCategory && (
            <div>
              <label className="block text-xs text-gray-500 mb-1">开票金额</label>
              <Input type="number" placeholder="开票金额" value={form.invoiceAmount ? String(form.invoiceAmount) : ''}
                onChange={val => onChange(prev => ({ ...prev, invoiceAmount: Number(val) }))} />
            </div>
          )}
        </div>
      </div>

      {/* 编辑时才显示开票状态和完成信息 */}
      {isEdit && (
        <div>
          <h4 className="text-sm font-medium text-gray-600 mb-2">开票状态</h4>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">状态</label>
              <Select placeholder="请选择" value={form.status || undefined}
                onChange={val => onChange(prev => ({ ...prev, status: val as InvoiceRecord['status'] }))}
                options={invoiceStatusOptions}
                popupProps={{ attach: 'body' }} />
            </div>
            {form.status === 'paid' && (
              <div>
                <label className="block text-xs text-gray-500 mb-1">开票完成时间</label>
                <input type="datetime-local" className="w-full px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-blue-500"
                  value={form.completedTime || ''} onChange={e => onChange(prev => ({ ...prev, completedTime: e.target.value }))} />
              </div>
            )}
          </div>
          {form.status === 'paid' && form.invoiceFiles && form.invoiceFiles.length > 0 && (
            <div className="mt-3">
              <label className="block text-xs text-gray-500 mb-1">已上传电子发票（{form.invoiceFiles.length}张）</label>
              <InvoiceImagePreview files={form.invoiceFiles} />
            </div>
          )}
        </div>
      )}

      <div>
        <label className="block text-xs text-gray-500 mb-1">备注（选填）</label>
        <Textarea aria-label="发票备注" placeholder="填写本次开票的补充说明" value={form.remark || ''} maxlength={2000} autosize={{ minRows: 3, maxRows: 6 }} onChange={value => onChange(prev => ({ ...prev, remark: String(value) }))} />
        <p className="mt-1 text-xs text-gray-400">最多 2000 字</p>
      </div>
      {/* 编辑时支持修改附件 */}
      {isEdit && editExistingAttachments !== undefined && (
        <div>
          <h4 className="text-sm font-medium text-gray-600 mb-3">开票附件</h4>
          {/* 已有附件 */}
          {editExistingAttachments.length > 0 && (
            <div className="mb-3 space-y-2">
              <label className="block text-xs text-gray-500 mb-1">已有附件（点击可删除）</label>
              {editExistingAttachments.map((att, index) => (
                <div key={index} className="flex items-center justify-between px-3 py-2 bg-blue-50 rounded-lg">
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <Upload size={14} className="text-blue-400 flex-shrink-0" />
                    <span className="text-sm text-gray-700 truncate">{att.fileName}</span>
                  </div>
                  <button type="button" className="w-6 h-6 flex items-center justify-center text-gray-400 hover:text-red-500 cursor-pointer flex-shrink-0"
                    onClick={() => onRemoveExistingAttachment?.(index)}>
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {/* 新增附件 */}
          <div>
            <input ref={editAttachInputRef} type="file" multiple className="hidden"
              title="添加发票附件"
              aria-label="添加发票附件"
              onChange={(e) => {
                const files = e.target.files;
                if (files) onEditAttachFilesChange?.(prev => [...prev, ...Array.from(files)]);
                if (editAttachInputRef?.current) editAttachInputRef.current.value = '';
              }} />
            <Button variant="outline" icon={<Upload size={16} />} onClick={() => editAttachInputRef?.current?.click()}>
              添加附件
            </Button>
            <span className="text-xs text-gray-400 ml-2">支持图片、PDF、Word、Excel等文件</span>
          </div>
          <InvoiceAttachmentPaste onFiles={files => onEditAttachFilesChange?.(prev => [...prev, ...files])} />
          {(editAttachFiles && editAttachFiles.length > 0) && (
            <div className="mt-3 space-y-2">
              {editAttachFiles.map((file, index) => (
                <div key={index} className="flex items-center justify-between px-3 py-2 bg-gray-50 rounded-lg">
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <Upload size={14} className="text-gray-400 flex-shrink-0" />
                    <span className="text-sm text-gray-700 truncate">{file.name}</span>
                    <span className="text-xs text-gray-400 flex-shrink-0">({(file.size / 1024).toFixed(1)}KB)</span>
                  </div>
                  <button type="button" className="w-6 h-6 flex items-center justify-center text-gray-400 hover:text-red-500 cursor-pointer flex-shrink-0"
                    onClick={() => onEditAttachFilesChange?.(prev => prev.filter((_, i) => i !== index))}>
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 详情弹窗中展示发票图片（预览+放大） */
function InvoiceImagePreview({ files }: { files: InvoiceFile[] }) {
  const [urls, setUrls] = useState<Array<{ fileID: string; tempFileURL: string; fileName: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [lightboxAlt, setLightboxAlt] = useState('');

  useEffect(() => {
    let cancelled = false;
    const fetchUrls = async () => {
      try {
        const fileIDs = files.map(f => f.fileID);
        console.log('[InvoiceImagePreview] fetching URLs for:', fileIDs);
        const result = await getCloudFileURLs(fileIDs);
        console.log('[InvoiceImagePreview] result:', result);
        if (!cancelled) {
          setUrls(result.map((u, i) => ({
            ...u,
            fileName: files[i]?.fileName || `图片${i + 1}`,
          })));
        }
      } catch (err) {
        console.error('[InvoiceImagePreview] error:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    fetchUrls();
    return () => { cancelled = true; };
  }, [files]);

  if (loading) return <span className="text-xs text-gray-400">加载中...</span>;
  if (urls.length === 0) return <span className="text-xs text-gray-400">暂无图片</span>;

  return (
    <>
      <div className="flex gap-2 flex-wrap">
        {urls.map((item, i) => (
          <div
            key={i}
            className="relative group cursor-pointer"
            onClick={() => { setLightboxSrc(item.tempFileURL); setLightboxAlt(item.fileName); }}
          >
            <ImageWithBmpSupport
              src={item.tempFileURL}
              alt={item.fileName}
              fileName={item.fileName}
              className="w-20 h-20 object-cover border rounded hover:border-blue-400"
            />
            <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 rounded flex items-center justify-center">
              <Eye size={16} className="text-white opacity-0 group-hover:opacity-100" />
            </div>
          </div>
        ))}
      </div>
      {lightboxSrc && (
        <ImageLightbox src={lightboxSrc} alt={lightboxAlt} onClose={() => { setLightboxSrc(null); setLightboxAlt(''); }} />
      )}
    </>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  const display = value === undefined || value === null || value === '' || value === 0 ? '-' : value;
  return (
    <div className="flex py-1.5 border-b border-gray-50">
      <span className="w-28 text-gray-500 flex-shrink-0">{label}</span>
      <div className="flex-1 min-w-0 text-gray-800">{display}</div>
    </div>
  );
}

/** 判断文件是否为图片 */
function isImageFile(fileName: string) {
  const ext = getFileExtension(fileName);
  return ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'bpm', 'svg'].includes(ext);
}

/** 判断是否为发票上传支持的图片格式 */
function isSupportedInvoiceImageFile(file: File) {
  const ext = getFileExtension(file.name);
  const type = file.type.toLowerCase();
  return INVOICE_IMAGE_EXTENSIONS.includes(ext)
    || ['image/bmp', 'image/x-ms-bmp', 'image/png', 'image/jpeg', 'image/pjpeg'].includes(type);
}

/** 判断文件是否为 BMP 格式 */
function isBmpFile(fileName: string) {
  const ext = getFileExtension(fileName);
  return ext === 'bmp' || ext === 'bpm';
}

function getFileExtension(fileName: string) {
  return fileName.split('.').pop()?.toLowerCase() || '';
}

function LocalInvoiceImagePreview({ file, className }: { file: File; className?: string }) {
  const [src, setSrc] = useState('');

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setSrc(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  return <ImageWithBmpSupport src={src} alt={file.name} fileName={file.name} className={className} />;
}

/** 支持 BMP 格式的图片组件 - BMP 文件通过 Canvas 转 PNG 确保兼容性 */
function ImageWithBmpSupport({ src, alt, className, fileName }: { src: string; alt: string; className?: string; fileName?: string }) {
  const [convertedSrc, setConvertedSrc] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const isBmp = fileName ? isBmpFile(fileName) : isBmpFile(alt);

  useEffect(() => {
    setError(false);
    setConvertedSrc(null);
    if (!src) {
      setError(true);
      return;
    }
    if (!isBmp) return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          const pngUrl = canvas.toDataURL('image/png');
          setConvertedSrc(pngUrl);
        } else {
          setConvertedSrc(src);
        }
      } catch {
        // Canvas 转换失败则直接用原始 URL
        setConvertedSrc(src);
      }
    };
    img.onerror = () => {
      if (!cancelled) setError(true);
    };
    img.src = src;
    return () => { cancelled = true; };
  }, [src, isBmp]);

  if (error) {
    return (
      <div className={`${className} flex flex-col items-center justify-center`}>
        <Download size={24} className="text-gray-300 mb-1" />
        <span className="text-xs text-gray-400 text-center px-1">图片链接获取失败</span>
      </div>
    );
  }

  // 非 BMP 文件直接用 img 标签
  if (!isBmp) {
    return <img src={src} alt={alt} className={className} onError={() => setError(true)} />;
  }

  // BMP 文件：等待 Canvas 转换完成
  if (!convertedSrc) {
    return <div className={`${className} flex items-center justify-center bg-gray-50`}><span className="text-xs text-gray-400">转换中...</span></div>;
  }

  return <img src={convertedSrc} alt={alt} className={className} />;
}

/** 图片灯箱组件（支持 BMP） */
function ImageLightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handleKey);
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', handleKey); document.body.style.overflow = ''; };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/70" onClick={onClose}>
      <div className="relative max-w-[90vw] max-h-[90vh]" onClick={e => e.stopPropagation()}>
        <ImageWithBmpSupport src={src} alt={alt} fileName={alt} className="max-w-full max-h-[85vh] object-contain rounded shadow" />
        <button
          type="button"
          className="absolute -top-3 -right-3 w-8 h-8 bg-white rounded-full flex items-center justify-center shadow-sm text-gray-600 hover:text-gray-900 cursor-pointer"
          onClick={onClose}
        >
          <X size={18} />
        </button>
        <div className="absolute bottom-0 left-0 right-0 flex justify-center gap-3 py-3">
          <button
            type="button"
            className="px-4 py-1.5 bg-white/90 rounded-lg text-sm text-gray-700 hover:bg-white shadow cursor-pointer"
            onClick={() => {
              const a = document.createElement('a');
              a.href = src;
              a.download = alt;
              a.target = '_blank';
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
            }}
          >
            <Download size={14} className="inline mr-1" />下载
          </button>
        </div>
      </div>
    </div>
  );
}

/** 详情弹窗中展示附件列表（预览+放大） */
function InvoiceAttachmentPreview({ files }: { files: InvoiceFile[] }) {
  const [urls, setUrls] = useState<Array<{ fileID: string; tempFileURL: string; fileName: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [lightboxAlt, setLightboxAlt] = useState('');

  useEffect(() => {
    let cancelled = false;
    const fetchUrls = async () => {
      try {
        const fileIDs = files.map(f => f.fileID);
        console.log('[InvoiceAttachmentPreview] fetching URLs for:', fileIDs);
        const result = await getCloudFileURLs(fileIDs);
        console.log('[InvoiceAttachmentPreview] getCloudFileURLs result:', result);
        if (!cancelled) {
          const mapped = result.map((u, i) => ({
            ...u,
            fileName: files[i]?.fileName || `附件${i + 1}`,
          }));
          console.log('[InvoiceAttachmentPreview] mapped urls:', mapped);
          setUrls(mapped);
        }
      } catch (err) {
        console.error('[InvoiceAttachmentPreview] getCloudFileURLs error:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    fetchUrls();
    return () => { cancelled = true; };
  }, [files]);

  if (loading) return <span className="text-xs text-gray-400">加载中...</span>;
  if (urls.length === 0) return <span className="text-xs text-gray-400">暂无附件</span>;

  const handleDownload = (url: string, fileName: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        {urls.map((item, i) => {
          const isImg = isImageFile(item.fileName);
          if (isImg) {
            return (
              <div
                key={i}
                className="relative group border border-gray-200 rounded-lg overflow-hidden cursor-pointer hover:border-blue-400"
                onClick={() => { setLightboxSrc(item.tempFileURL); setLightboxAlt(item.fileName); }}
              >
                <ImageWithBmpSupport src={item.tempFileURL} alt={item.fileName} fileName={item.fileName} className="w-full h-24 object-cover" />
                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 flex items-center justify-center">
                  <Eye size={20} className="text-white opacity-0 group-hover:opacity-100" />
                </div>
                <div className="px-2 py-1 text-xs text-gray-500 truncate bg-gray-50">{item.fileName}</div>
              </div>
            );
          }
          return (
            <div key={i} className="flex flex-col items-center justify-center border border-gray-200 rounded-lg p-3 hover:border-blue-400 hover:bg-blue-50/30 cursor-pointer"
              onClick={() => handleDownload(item.tempFileURL, item.fileName)}>
              <Download size={24} className="text-gray-400 mb-1" />
              <span className="text-xs text-gray-600 truncate w-full text-center">{item.fileName}</span>
            </div>
          );
        })}
      </div>
      {lightboxSrc && (
        <ImageLightbox src={lightboxSrc} alt={lightboxAlt} onClose={() => { setLightboxSrc(null); setLightboxAlt(''); }} />
      )}
    </>
  );
}
