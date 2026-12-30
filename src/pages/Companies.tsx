import { CopyableText } from '../components/ui/CopyableText';
import { useEffect, useRef, useState } from 'react';
import { Table, Button, Input, Dialog, MessagePlugin, Textarea } from 'tdesign-react';
import { ClipboardPaste, Plus, Sparkles } from 'lucide-react';
import { CompanyTemplate } from '../types';
import { PageHeader } from '../components/ui/PageHeader';
import { DataTableCard, FilterCard } from '../components/ui/TableCards';
import { usePermission } from '../contexts/PermissionContext';
import { useTabDirty } from '../contexts/TabWorkspaceContext';
import { useCompanies } from '../hooks/useCompanies';
import { parseCompanyInfo } from '../lib/cloudbase';
import { PAGE_SIZE } from '../utils/constants';

const EMPTY_COMPANY: Omit<CompanyTemplate, '_id' | 'createTime'> = {
  companyName: '',
  taxId: '',
  registeredAddress: '',
  contactPhone: '',
  bankName: '',
  bankAccount: '',
  bankCode: '',
};

export function Companies() {
  const companies = useCompanies();
  const [keyword, setKeyword] = useState('');
  const search = () => { if (!companies.loading) void companies.fetchRecords(null, keyword.trim()); };
  const mayWrite = usePermission().can('companies:write');

  const [addVisible, setAddVisible] = useState(false);
  const [addForm, setAddForm] = useState<Omit<CompanyTemplate, '_id' | 'createTime'>>(EMPTY_COMPANY);
  const [editVisible, setEditVisible] = useState(false);
  const [editForm, setEditForm] = useState<Omit<CompanyTemplate, '_id' | 'createTime'>>(EMPTY_COMPANY);
  const [editId, setEditId] = useState('');
  const [deleteConfirmVisible, setDeleteConfirmVisible] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CompanyTemplate | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importVisible, setImportVisible] = useState(false);
  const [importText, setImportText] = useState('');
  const [readingClipboard, setReadingClipboard] = useState(false);
  const [parsing, setParsing] = useState(false);
  const editInitialRef = useRef('');
  const addChanged = addVisible && JSON.stringify(addForm) !== JSON.stringify(EMPTY_COMPANY);
  const editChanged = editVisible && JSON.stringify(editForm) !== editInitialRef.current;
  const importChanged = importVisible && !!importText.trim();
  useTabDirty(addChanged || editChanged || importChanged, '公司信息');
  const closeForm = (changed: boolean, close: (value: boolean) => void) => {
    if (!saving && !parsing && (!changed || window.confirm('放弃尚未保存的公司信息？'))) close(false);
  };

  useEffect(() => {
    companies.fetchRecords(null);
  }, []);

  const displayRecords = companies.getPageRecords(companies.currentPage);
  const hasLoadedNextPage = companies.currentPage * PAGE_SIZE < companies.records.length;
  const canGoNextPage = hasLoadedNextPage || companies.hasMore;

  useEffect(() => {
    const totalPages = Math.max(1, Math.ceil(companies.totalRecords / PAGE_SIZE));
    if (companies.currentPage > totalPages) companies.setCurrentPage(totalPages);
  }, [companies.currentPage, companies.setCurrentPage, companies.totalRecords]);

  const handlePrevPage = () => {
    companies.setCurrentPage(Math.max(1, companies.currentPage - 1));
  };

  const handleNextPage = () => {
    if (hasLoadedNextPage) {
      companies.setCurrentPage(companies.currentPage + 1);
      return;
    }
    if (companies.cursor) companies.fetchRecords(companies.cursor);
  };

  /** 新增 */
  const handleAddOpen = () => {
    setAddForm(EMPTY_COMPANY);
    setAddVisible(true);
  };

  const handleAnalyzeImport = async () => {
    const content = importText.trim();
    if (!content) {
      MessagePlugin.warning('请先确认或粘贴公司开票信息');
      return;
    }
    setParsing(true);
    try {
      const parsed = await parseCompanyInfo(content);
      if (!parsed) {
        MessagePlugin.warning('未识别到公司信息，请补充或重新粘贴');
        return;
      }
      setAddForm({
        ...EMPTY_COMPANY,
        ...parsed,
      });
      setImportVisible(false);
      setAddVisible(true);
      if (parsed.companyName) {
        MessagePlugin.success('公司信息识别成功，请确认后保存');
      } else {
        MessagePlugin.warning('未识别到单位名称，请补充后保存');
      }
    } catch (err) {
      MessagePlugin.error(err instanceof Error ? err.message : String(err));
    } finally {
      setParsing(false);
    }
  };

  const handleReadClipboard = async () => {
    setReadingClipboard(true);
    try {
      const text = await navigator.clipboard.readText();
      setImportText(text);
      setImportVisible(true);
      if (!text.trim()) {
        MessagePlugin.warning('剪贴板为空，请手动粘贴公司开票信息');
      }
    } catch (err) {
      MessagePlugin.error('读取剪贴板失败，请手动粘贴后识别: ' + String(err));
      setImportText('');
      setImportVisible(true);
    } finally {
      setReadingClipboard(false);
    }
  };

  const handleAddSave = async () => {
    if (!mayWrite || saving || deleting) return;
    if (!addForm.companyName.trim()) {
      MessagePlugin.warning('请填写单位名称');
      return;
    }
    setSaving(true);
    try {
      const result = await companies.addCompany(addForm);
      if (result.success) {
        MessagePlugin.success('新增公司模板成功');
        setAddVisible(false);
      } else {
        MessagePlugin.error('新增失败: ' + (result.errMsg || '未知错误'));
      }
    } catch (err) {
      MessagePlugin.error('新增异常: ' + String(err));
    } finally {
      setSaving(false);
    }
  };

  /** 编辑 */
  const handleEditOpen = (record: CompanyTemplate) => {
    setEditId(record._id);
    const form = {
      companyName: record.companyName,
      taxId: record.taxId,
      registeredAddress: record.registeredAddress,
      contactPhone: record.contactPhone,
      bankName: record.bankName,
      bankAccount: record.bankAccount,
      bankCode: record.bankCode,
    };
    setEditForm(form);
    editInitialRef.current = JSON.stringify(form);
    setEditVisible(true);
  };

  const handleEditSave = async () => {
    if (!mayWrite || saving || deleting) return;
    if (!editForm.companyName.trim()) {
      MessagePlugin.warning('请填写单位名称');
      return;
    }
    setSaving(true);
    try {
      const success = await companies.updateCompany(editId, editForm);
      if (success) {
        MessagePlugin.success('修改成功');
        setEditVisible(false);
      } else {
        MessagePlugin.error('修改失败');
      }
    } catch (err) {
      MessagePlugin.error('修改异常: ' + String(err));
    } finally {
      setSaving(false);
    }
  };

  /** 删除 */
  const handleDeleteConfirm = (record: CompanyTemplate) => {
    setDeleteTarget(record);
    setDeleteConfirmVisible(true);
  };

  const handleDeleteExec = async () => {
    if (!mayWrite || saving || deleting) return;
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const success = await companies.deleteCompany(deleteTarget._id);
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

  const columns = [
    { colKey: 'companyName', title: '单位名称 / 纳税人识别号', width: 244,
      cell: ({ row }: { row: CompanyTemplate }) => <div className="grid gap-1">
        <strong>{row.companyName}</strong><CopyableText label="纳税人识别号" value={row.taxId} />
      </div> },
    { colKey: 'registeredAddress', title: '注册地址', width: 200, ellipsis: true },
    { colKey: 'contactPhone', title: '联系电话', width: 130 },
    { colKey: 'bankName', title: '开户行名称 / 行号', width: 192,
      cell: ({ row }: { row: CompanyTemplate }) => <div className="grid gap-1">
        {row.bankName || '—'}<CopyableText label="开户行行号" value={row.bankCode} />
      </div> },
    { colKey: 'bankAccount', title: '账号', width: 198,
      cell: ({ row }: { row: CompanyTemplate }) => <CopyableText label="账号" value={row.bankAccount} /> },
    {
      colKey: 'op', title: '操作', width: 130, fixed: 'right' as const,
      cell: ({ row }: { row: CompanyTemplate }) => (
        <div className="flex gap-1">
          <Button variant="text" theme="primary" size="small"
            onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleEditOpen(row); }}>
            编辑
          </Button>
          <Button variant="text" theme="danger" size="small"
            onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleDeleteConfirm(row); }}>
            删除
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="ui-redesign min-w-0 space-y-4 tabular-nums">
      <PageHeader title="公司信息" summary={companies.loading ? '正在查询公司模板…' : companies.failed ? '公司信息查询失败'
        : `共 ${companies.totalRecords} 个开票公司模板，新建发票时可快速选择`}>
        {mayWrite && <>
          <Button variant="outline" icon={<ClipboardPaste size={16} />} loading={readingClipboard} onClick={handleReadClipboard}>
            粘贴识别
          </Button>
          <Button theme="primary" icon={<Plus size={16} />} onClick={handleAddOpen}>
            新增公司
          </Button>
        </>}
      </PageHeader>
      <FilterCard onSearch={search}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 max-w-sm flex-1">
            <Input clearable placeholder="搜索公司名称" value={keyword} onChange={setKeyword} />
          </div>
          <Button loading={companies.loading} onClick={search}>查询</Button>
          <Button variant="outline" onClick={() => { setKeyword(''); void companies.fetchRecords(null, ''); }}>重置</Button>
          {keyword.trim() !== companies.appliedName && !companies.loading && <small>条件已修改，查询后生效</small>}
        </div>
      </FilterCard>
      {companies.failed && <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
        {companies.failed.message} {companies.loaded && `仍显示上次结果，第 ${companies.currentPage} 页，共 ${companies.totalRecords} 条`}
        <Button className="ml-3" variant="outline" loading={companies.loading} onClick={() => void companies.retry()}>重试</Button>
      </div>}
      {companies.loaded && <DataTableCard pagination={<>
          <Button
            size="small"
            variant="outline"
            disabled={companies.currentPage <= 1 || companies.loading || !!companies.failed}
            onClick={handlePrevPage}
          >
            上一页
          </Button>
          <span className="text-sm text-gray-500">第 {companies.currentPage} 页</span>
          <Button
            size="small"
            variant="outline"
            disabled={!canGoNextPage || companies.loading || !!companies.failed}
            onClick={handleNextPage}
          >
            下一页
          </Button>
          <span className="page-total text-sm text-muted">共 {companies.totalRecords} 条</span>
        </>}>
        <Table size="small" data={displayRecords} columns={mayWrite ? columns : columns.filter(c => c.colKey !== 'op')}
          loading={companies.loading} rowKey="_id" tableLayout="fixed" hover stripe />
      </DataTableCard>}

      {/* 新增弹窗 */}
      <Dialog className="order-form-dialog"
        header="新增公司模板"
        visible={addVisible}
        onClose={() => closeForm(addChanged, setAddVisible)}
        width="600px"
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => closeForm(addChanged, setAddVisible)}>取消</Button>
            <Button theme="primary" loading={saving} onClick={handleAddSave}>保存</Button>
          </div>
        }
      >
        <CompanyFormFields form={addForm} onChange={setAddForm} />
      </Dialog>

      {/* 编辑弹窗 */}
      <Dialog className="order-form-dialog"
        header="编辑公司模板"
        visible={editVisible}
        onClose={() => closeForm(editChanged, setEditVisible)}
        width="600px"
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => closeForm(editChanged, setEditVisible)}>取消</Button>
            <Button theme="primary" loading={saving} onClick={handleEditSave}>保存</Button>
          </div>
        }
      >
        <CompanyFormFields form={editForm} onChange={setEditForm} />
      </Dialog>

      {/* 粘贴导入确认 */}
      <Dialog className="order-form-dialog"
        header="确认导入内容"
        visible={importVisible}
        onClose={() => closeForm(importChanged, setImportVisible)}
        width="640px"
        footer={
          <div className="flex justify-end gap-2">
            <Button disabled={parsing} onClick={() => closeForm(importChanged, setImportVisible)}>取消</Button>
            <Button theme="primary" icon={<Sparkles size={16} />} loading={parsing} onClick={handleAnalyzeImport}>
              确认并识别
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-gray-600">请确认下面是需要导入的公司开票信息，确认后再进行 AI 分析。</p>
          <Textarea
            placeholder="粘贴营业执照、开票资料或银行账户信息"
            value={importText}
            onChange={val => setImportText(val as string)}
            autosize={{ minRows: 8, maxRows: 12 }}
            disabled={parsing}
          />
        </div>
      </Dialog>

      {/* 删除确认 */}
      <Dialog className="order-form-dialog"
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
          确定要删除 <span className="font-medium text-gray-900">{deleteTarget?.companyName}</span> 吗？此操作不可撤销。
        </p>
      </Dialog>
    </div>
  );
}

/** 公司表单字段 */
function CompanyFormFields({ form, onChange }: {
  form: Omit<CompanyTemplate, '_id' | 'createTime'>;
  onChange: React.Dispatch<React.SetStateAction<Omit<CompanyTemplate, '_id' | 'createTime'>>>;
}) {
  return (
    <div className="space-y-4 max-h-[60vh] overflow-auto px-1">
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <label className="block text-xs text-gray-500 mb-1">单位名称 <span className="text-red-500">*</span></label>
          <Input placeholder="请输入单位名称" value={form.companyName}
            onChange={val => onChange(prev => ({ ...prev, companyName: val as string }))} />
        </div>
        <div className="col-span-2">
          <label className="block text-xs text-gray-500 mb-1">纳税人识别号</label>
          <Input placeholder="请输入纳税人识别号" value={form.taxId}
            onChange={val => onChange(prev => ({ ...prev, taxId: val as string }))} />
        </div>
        <div className="col-span-2">
          <label className="block text-xs text-gray-500 mb-1">注册地址</label>
          <Input placeholder="请输入注册地址" value={form.registeredAddress}
            onChange={val => onChange(prev => ({ ...prev, registeredAddress: val as string }))} />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">联系电话</label>
          <Input placeholder="请输入联系电话" value={form.contactPhone}
            onChange={val => onChange(prev => ({ ...prev, contactPhone: val as string }))} />
        </div>
        <div className="col-span-2">
          <label className="block text-xs text-gray-500 mb-1">开户行名称</label>
          <Input placeholder="请输入开户行名称" value={form.bankName}
            onChange={val => onChange(prev => ({ ...prev, bankName: val as string }))} />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">开户行行号</label>
          <Input placeholder="请输入开户行行号" value={form.bankCode}
            onChange={val => onChange(prev => ({ ...prev, bankCode: val as string }))} />
          </div>
          <div>
          <label className="block text-xs text-gray-500 mb-1">账号</label>
          <Input placeholder="请输入账号" value={form.bankAccount}
            onChange={val => onChange(prev => ({ ...prev, bankAccount: val as string }))} />
        </div>
      </div>
    </div>
  );
}
