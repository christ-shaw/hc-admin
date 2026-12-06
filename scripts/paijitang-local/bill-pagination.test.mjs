import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {readPage} from '../../extensions/paijitang-wallet/read-page.js';

test('网页账单只读取当前分类分页，并在不一致时报告该分类的计数', async () => {
  const browser = await chromium.launch({
    executablePath:process.env.WALLET_TEST_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    headless:true
  });
  try {
    const page = await browser.newPage();
    const day = '2026-11-28';
    await page.setContent(`<input value="${day}"><input value="${day}"><button>查询</button>
      <div class="ant-table-wrapper"><table><thead><tr><th>付款/退款时间</th></tr></thead></table>
        <div class="ant-pagination" onclick="throw Error('点到了其他表格的分页')">
          共 909 条 <button class="ant-pagination-item-1">1</button>
          <button class="ant-pagination-item-active" title="2">2</button><button class="ant-pagination-next">下一页</button>
        </div>
      </div><section id="categories"></section>`);
    await page.evaluate(day => {
      const root = document.getElementById('categories');
      const labels = ['二手物品买入','二手物品卖出','维修物品','其他调整'];
      const headers = ['付款/退款时间','结算/扣款时间','时间','账户调整时间'];
      const tabs = [], panels = [];
      for (const [i,label] of labels.entries()) {
        const tab = document.createElement('button'), panel = document.createElement('section');
        tab.setAttribute('role','tab');
        tab.textContent = label;
        panel.id = 'panel-'+i;
        tab.setAttribute('aria-controls',panel.id);
        panel.setAttribute('role','tabpanel');
        tabs.push(tab);
        panels.push(panel);
        root.append(tab,panel);
        tab.onclick = () => tabs.forEach((item,k) => {
          item.setAttribute('aria-selected',String(k===i));
          panels[k].hidden = k!==i;
        });
        // Buy has a sibling pager, adjustments put theirs inside the table wrapper.
        const columns = '<thead><tr><th>'+headers[i]+'</th></tr></thead>';
        function draw(n) {
          const times = n===1 ? ['08:00','09:00'] : ['10:00'];
          const table = '<table>'+columns+'<tbody>'+times.map(t=>'<tr><td>'+day+' '+t+'</td></tr>').join('')+'</tbody></table>';
          const pager = '<div class="ant-pagination"><span>共 '+(panel.dataset.total || 3)+' 条</span>'+
            '<button class="ant-pagination-item-1">1</button><span class="ant-pagination-item-active" title="'+n+'">'+n+'</span>'+
            '<button class="ant-pagination-next" aria-disabled="'+(n===2)+'">下一页</button></div>';
          panel.innerHTML = '<div class="ant-table-wrapper">'+table+(i===0?'':pager)+'</div>'+(i===0?pager:'');
          panel.querySelector('.ant-pagination-item-1').onclick = () => draw(1);
          panel.querySelector('.ant-pagination-next').onclick = () => draw(2);
        }
        if (i===0 || i===3) draw(2);
        else panel.innerHTML='<div class="ant-table-wrapper"><table>'+columns+'<tbody><tr class="ant-table-placeholder"><td>暂无数据</td></tr></tbody></table></div>';
      }
      tabs[0].click();
    },day);
    await page.addScriptTag({content:'window.collectBill = '+readPage.toString()});
    const collect = () => page.evaluate(day=>window.collectBill('bill','',day,true,true),day);
    const first = await collect();
    assert.ok(first.value,first.problem);
    assert.deepEqual(first.value.bills['二手物品买入'].map(row=>row['付款/退款时间']),['08:00','09:00','10:00'].map(t=>day+' '+t));
    assert.equal(first.value.bills['其他调整'].length,3);
    assert.deepEqual(first.value.bills['二手物品卖出'],[]);
    await page.locator('#panel-3').evaluate(panel=>{panel.dataset.total='4'});
    const mismatch = await collect();
    assert.equal(mismatch.problem,day+' · 其他调整 账单分页条数不一致：页面总数 4 条，实际读取 3 条，请重新同步');
    assert.equal(mismatch.value,undefined);
  } finally { await browser.close(); }
});
