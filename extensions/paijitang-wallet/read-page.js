// Injected as one self-contained function into a collection tab.
export async function readPage(kind, expectedCompany, day, embedded=false, live=false, end=day) {
  try { return { value: await collect() }; }
  catch (error) { return { problem: error.message }; }

  async function collect() {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const compact = s => (s || '').replace(/\s+/gu, '');
    const txt = e => e?.innerText?.trim() || '';
    const visible = e => Boolean(e.getClientRects().length);
    const list = (root, sel) => [...root.querySelectorAll(sel)].filter(visible);
    let doc = document;
    const company=()=>globalThis.readWalletCompany?.();
    function check() {
      if (/\/login(?:\/|$)/.test(location.pathname) || [document, doc].some(d =>
        /访问验证|登录已过期|登录已失效|请重新登录|密码登录/.test(d.body?.innerText || ''))) {
        throw Error('需要登录或完成访问验证');
      }
      if (!embedded && company() && expectedCompany && company() !== expectedCompany) throw Error('公司不匹配，请核对官网当前账号');
      const errors = list(doc, '.ant-message-error,.ant-notification-notice-error,[role=alert]');
      if (errors.some(e => /失败|错误|异常|超时/.test(txt(e)))) throw Error('拍机堂查询失败');
    }
    async function wait(fn, message, timeout=20000) {
      const until = Date.now() + timeout;
      do {
        check();
        const value = fn();
        if (value) return value;
        await sleep(150);
      } while (Date.now() < until);
      throw Error(message);
    }
    function confirmCompany() {
      if (!embedded && company() !== expectedCompany) throw Error('无法确认本次采集公司');
    }
    if (!embedded) {
      const identity=await wait(company, '无法识别拍机堂账号，请检查登录');
      if (kind==='identify') return identity;
      confirmCompany();
    }
    const emptyTable = table => /暂无数据|暂无记录/.test(txt(table.closest('.ant-table-wrapper') || table.closest('.ant-table') || table.parentElement));
    const busy = () => list(doc, '.ant-spin-spinning,[aria-busy=true]').length > 0;
    if (kind === 'funds') {
      const values = await wait(() => {
        const body = compact(doc.body.innerText).split('银行卡')[0];
        if (busy() || !body.includes('卖家资金') || !body.includes('买家资金')) return;
        const result = {};
        for (const label of ['总资金','总可用资金','总不可用资金']) {
          const value = body.match(new RegExp(label + '[（(]元[）)][:：￥¥]?([\\d,]+\\.\\d{2})(?!\\d)'));
          if (!value) return;
          result[label] = value[1].replaceAll(',', '');
        }
        for (const [label, part] of [['买家',body.split('买家资金')[1]?.split('卖家资金')[0]],['卖家',body.split('卖家资金')[1]]]) {
          const match = part?.match(/^[:：￥¥]*([\d,]+\.\d{2})元.*?可用资金[:：￥¥]*([\d,]+\.\d{2})元.*?冻结资金[:：￥¥]*([\d,]+\.\d{2})元/);
          if (!match) return;
          for (const [index, field] of ['资金','可用','冻结'].entries()) result[label + field] = match[index + 1].replaceAll(',', '');
        }
        return result;
      }, '余额尚未完整加载');
      confirmCompany();
      return { currency: 'CNY', capturedAt: new Date().toISOString(), amounts: values };
    }

    const range = () => list(doc, 'input').filter(e => /^\d{4}-\d{2}-\d{2}$/.test(e.value)).slice(0,2);
    async function setRange(day) {
      const inputs = await wait(() => range().length === 2 && range(), '日期筛选框未加载');
      const covers = () => {
        const [a,b] = range().map(e => e.value);
        return a === day && b === end;
      };
      if (covers()) return false;
      // HTMLElement.click() alone does not focus an input in a background tab.
      // RangePicker opens on pointer/mouse down or focus, depending on its version.
      const start = inputs[0];
      start.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}));
      start.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));
      start.focus({preventScroll:true});
      start.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0}));
      start.click();
      const picker = await wait(() => list(doc, '.ant-picker-dropdown,.ant-calendar-picker-container').at(-1), '日期选择器未打开');
      const dates = () => list(picker, 'td[title]').map(el => {
        const parts = el.title.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
        return { el, date: parts && [parts[1],parts[2].padStart(2,'0'),parts[3].padStart(2,'0')].join('-') };
      }).filter(x => x.date);
      async function selectDate(target) {
        for (let i=0; i<240; i++) {
          const all=dates();
          const cells=all.filter(c=>!/disabled/.test(c.el.className));
          const hit=cells.find(c=>c.date===target && !/last-month|next-month/.test(c.el.className)) || cells.find(c=>c.date===target);
          if (hit) { hit.el.click(); await sleep(180); return; }
          if (all.some(c=>c.date===target && /disabled/.test(c.el.className) && !/last-month|next-month/.test(c.el.className)))
            throw Error('平台暂未开放该账期 '+target);
          const previous=!all.length || target<all[0].date;
          const nav=list(picker,previous ? '.ant-picker-header-prev-btn,.ant-calendar-prev-month-btn' : '.ant-picker-header-next-btn,.ant-calendar-next-month-btn')[0];
          if (!nav) break;
          nav.click();
          await sleep(100);
        }
        throw Error('无法选择指定账期 '+target);
      }
      await selectDate(day);
      if (!covers() || visible(picker)) await selectDate(end);
      await wait(covers,'账期选择未生效');
      return true;
    }
    const queryButton = () => list(doc,'button').find(e => compact(txt(e)) === '查询');
    await setRange(day);
    const query = await wait(queryButton,'未找到查询按钮');
    query.click();
    await sleep(450);
    await wait(() => !busy() && range().length===2 && range()[0].value===day && range()[1].value===end, '日期查询未完成');
    const button = text => list(doc,'button').find(e=>compact(txt(e))===text && !e.disabled);
    if (live) {
      const bills = {};
      for (const [name, time] of Object.entries({'二手物品买入':'付款/退款时间','二手物品卖出':'结算/扣款时间','维修物品':'时间','其他调整':'账户调整时间'})) {
        const tab = list(doc,'[role=tab]').find(el => compact(txt(el)) === name);
        if (!tab) throw Error('找不到账单标签 ' + name);
        if (tab.getAttribute('aria-selected') !== 'true') {
          tab.click();
          await sleep(450);
          await wait(() => tab.getAttribute('aria-selected') === 'true' && !busy(), '账单标签尚未加载');
        }
        bills[name] = await readTable(tab, name, time);
      }
      confirmCompany();
      return { bills };
    }

    async function readTable(tab, category, timeField) {
      const rows = [];
      const label = day+' · '+category;
      function tableContext() {
        if (tab.getAttribute('aria-selected') !== 'true') return;
        const panelId = tab.getAttribute('aria-controls');
        const panel = panelId ? doc.getElementById(panelId) :
          tab.closest('.ant-tabs')?.querySelector('.ant-tabs-tabpane-active');
        if (panelId && !panel) return;
        const tables = list(panel || doc,'table').filter(table =>
          [...table.querySelectorAll('thead th')].some(th => txt(th) === timeField));
        if (tables.length !== 1) return;
        const table = tables[0];
        const wrapper = table.closest('.ant-table-wrapper');
        const scope = wrapper || panel || table;
        // Some layouts place the category pager beside the table wrapper in its tab panel.
        let pagers = list(scope,'.ant-pagination').filter(el=>el.closest('.ant-table-wrapper')===wrapper);
        if (!pagers.length && panel && wrapper) {
          pagers = list(panel,'.ant-pagination').filter(el=>!el.closest('.ant-table-wrapper') &&
            el.closest('[role=tabpanel],.ant-tabs-tabpane')===table.closest('[role=tabpanel],.ant-tabs-tabpane'));
        }
        if (pagers.length > 1) throw Error(label+' 无法唯一确定账单分页');
        return {table,pager:pagers[0],scope};
      }
      const currentPage = pager => pager?.querySelector('.ant-pagination-item-active')?.getAttribute('title');
      const rowCount = ({pager,scope}) => {
        const pattern = /共\s*([\d,]+)\s*条/;
        const match = txt(pager).match(pattern) || txt(scope).match(pattern);
        return match ? Number(match[1].replaceAll(',','')) : null;
      };
      const initial = await wait(tableContext,label+' 账单表格尚未加载');
      const first = initial.pager?.querySelector('.ant-pagination-item-1');
      if (first && currentPage(initial.pager) !== '1') {
        first.click();
        await wait(() => currentPage(tableContext()?.pager) === '1' && !busy(), label+' 未返回第一页');
        await sleep(300);
      }
      let expected = null;
      let page = 1;
      for (;;) {
        const {data,pager,total,body} = await wait(() => {
          const context = tableContext();
          if (!context || busy()) return;
          const {table,pager} = context;
          const active = currentPage(pager);
          if (active && active !== String(page)) return;
          const headers = Array.from(table.querySelectorAll('thead th')).map(txt);
          const result = [];
          for (const tr of list(table,'tbody tr')) {
            if (tr.matches('.ant-table-measure-row,.ant-table-placeholder') || txt(tr) === '暂无数据') continue;
            if (tr.cells.length !== headers.length) return;
            const row = Object.fromEntries(headers.map((h,i) => [h,txt(tr.cells[i])]));
            if (!row[timeField]?.startsWith(day)) return;
            result.push(row);
          }
          if (!result.length && !emptyTable(table)) return;
          return {data:result,pager,total:rowCount(context),body:txt(table.querySelector('tbody'))};
        }, label+' 账单表格或日期未能核实');
        rows.push(...data);
        if (expected !== null && total !== null && total !== expected) {
          throw Error(label+' 采集期间页面总数由 '+expected+' 条变为 '+total+' 条，实际已读取 '+rows.length+' 条，请重新同步');
        }
        expected ??= total;
        const arrow = pager?.querySelector('.ant-pagination-next');
        if (!arrow || arrow.matches('.ant-pagination-disabled,[aria-disabled=true]') || arrow.querySelector('button:disabled')) break;
        arrow.click();
        page++;
        await wait(() => {
          const context = tableContext();
          return currentPage(context?.pager) === String(page) && !busy() && txt(context.table.querySelector('tbody')) !== body;
        }, label+' 分页数据尚未更新');
      }
      if (expected !== null && rows.length !== expected)
        throw Error(label+' 账单分页条数不一致：页面总数 '+expected+' 条，实际读取 '+rows.length+' 条，请重新同步');
      confirmCompany();
      return rows;
    }
    await wait(() => button('导出整体账单表'), '未找到可用的官方导出按钮');
    confirmCompany();
    return {ready:true};
  }
}

// Called only after the worker has armed a listener for this specific export.
export function clickExport(kind, expectedCompany, day, embedded=false, end=day) {
  const company=()=>globalThis.readWalletCompany?.();
  const doc=document;
  if (!embedded && company()!==expectedCompany) return false;
  const dates=[...doc.querySelectorAll('input')].filter(e=>e.getClientRects().length && /^\d{4}-\d{2}-\d{2}$/.test(e.value));
  if (dates.length!==2 || dates[0].value!==day || dates[1].value!==end) return false;
  const name=kind==='bill'?'导出整体账单表':'下载文件';
  const button=[...doc.querySelectorAll('button')].find(e=>e.getClientRects().length && !e.disabled && e.innerText.replace(/\s+/gu,'')===name);
  if (!button) return false;
  setTimeout(()=>{ if(embedded || company()===expectedCompany) button.click(); },0);
  return true;
}
