// i18n 分片（Batch R：排程负载预警 v0.3 —— 统一计划量模型）
export default {
  loadR: {
    thresholdLabel: '单日工作量预警上限',
    thresholdHint: '仅用于超出提醒：单日计划番茄超过该值时，工作量提示标红；0=关闭',
    warnBadge: '工作量 {x}/{y}',
    warnTooltip: '今日排程 {x} 番茄，超过上限 {y}',
    bandLabel: '今日计划',
    bandLabelDay: '当日计划',
    bandPlanned: '{planned} / {target} 番茄',
    bandOverload: '超出 {n}',
    bandAllDone: '今日已全部完成',
    bandUnestimated: '{n} 项未估时',
    bandUnestimatedAll: '{n} 项任务 · 尚未估时'
  }
}
