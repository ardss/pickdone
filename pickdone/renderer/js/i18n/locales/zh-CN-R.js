// i18n 分片（Batch R：排程负载预警 v0.2）
export default {
  loadR: {
    thresholdLabel: '单日工作量预警上限',
    thresholdHint: '单日排程预估番茄超过该值时，今日页与项目面板提示超出上限；0=关闭',
    warnBadge: '工作量 {x}/{y}',
    warnTooltip: '今日排程 {x} 番茄，超过上限 {y}',
    bandLabel: '今日工作量',
    bandLabelDay: '当日工作量',
    bandPlanned: '{planned} / {cap} 番茄',
    bandRemaining: '余 {n}',
    bandOverload: '超出 {n}',
    bandAllDone: '今日已全部完成',
    bandNoEst: '未设番茄数',
    bandUnestimated: '{n} 项未设番茄数'
  }
}
