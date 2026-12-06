import test from 'node:test';
import assert from 'node:assert/strict';
import {buildMovement} from '../../extensions/paijitang-wallet/movement.js';

const y = '2026-11-25', t = '2026-11-26';
const balance = {amounts:{总资金:'1200.00',买家资金:'1000.00',卖家资金:'200.00'}};
const buy = (product,day) => ({下单时间:y+' 00:00:00',交易类型:'交易',订单号:'A1',物品编号:product,IMEI:'012345678901234',物品金额:'-100.00',交易服务费:'-2',合计:'-102','付款/退款时间':day+' 00:02:00'});
const fee = (type,amount,id='A1') => ({费用类型:type,'实收/实扣金额':amount,费用说明:'订单编号：'+id,账户调整时间:t+' 00:02:00'});
function sample() {
  return [
    {day:y,bill:{bills:{二手物品买入:[buy('001',y)],其他调整:[]}}},
    {day:t,bill:{bills:{
      二手物品买入:[buy('002',t),{...buy('003',t),交易类型:'退款',合计:'50.00'}],二手物品卖出:[{合计:'5.00'}],维修物品:[{换屏服务费:'-2.00'}],其他调整:[fee('买家订单发货服务费','-1.20'),fee('充值','+10'),fee('充值手续费','-0.01'),fee('买家订单发货服务费','-1','A2')]
    }}}
  ];
}
test('跨日扣款、退款、卖出与维修、按单归费均只入账一次',()=>{
  const r = buildMovement(sample(),balance,balance);
  assert.deepEqual(r.yesterdayPurchases,{orders:1,units:2,lateDebits:-10320,unknown:0});
  assert.equal(r.days[0].income,0);
  assert.equal(r.days[0].expense,-10200);
  assert.equal(r.days[1].expense,-10621);
  assert.equal(r.days[1].income,6500);
  assert.equal(r.totalClose,124121);
  assert.equal(r.orders.length,1);
  assert.equal(r.orders[0].items.length,3);
  assert.equal(r.orders[0].items[0].imei,'012345678901234');
  assert.equal(r.orders[0].net,-15520);
  assert.equal(r.days[1].recharge,1000);
  assert.equal(r.days[1].rechargeFee,-1);
  assert.equal(r.days[1].unmatchedShipping,-100);
});
test('采集时余额变动、未出账与缺失金额字段',()=>{
  const days = sample();
  days[1].bill = null;
  days[1].billError = '未出账';
  const r = buildMovement(days,balance,{amounts:{...balance.amounts,买家资金:'888.00'}});
  assert.equal(r.totalClose,null);
  assert.equal(r.days[1].totals,null);
  assert.equal(r.days[1].income,null);
  assert.equal(buildMovement(days,balance,balance).totalClose,null);
  assert.equal(buildMovement(days,null,null).days[0].expense,-10200);
  delete days[0].bill.bills.二手物品买入[0].合计;
  assert.throws(()=>buildMovement(days,balance,balance),/合计/);
});
