// Old clients must enter through the versioned cancellation preview.
exports.main = async () => ({
  success: false,
  code: 'ORDER_DELETE_DISABLED',
  errMsg: '订单保留历史记录，请刷新后台并使用「撤销订单」',
});
