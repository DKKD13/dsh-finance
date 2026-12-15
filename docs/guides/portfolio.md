# 组合快照、目标与风险

打开「虚拟基金 → 我的持仓」。基础表单可以填写基准币现金和带正负号的持仓数量。使用高级输入可以指定成本汇率、合约乘数、行业主题、目标权重和同期收益率。工具入口是 `finance_model` 的 `portfolio`，命令入口是 `/finance portfolio <JSON>`。这三个入口都保存组合快照，不发送交易指令。

## 可复算的虚构示例

以下内容用于临时工作区，保存会写入图谱。相同标的多笔持仓必须使用同一个标的 ID 和一致的标的定义，每笔持仓 ID 独立。

```json
{
  "portfolio":{"id":"portfolio:example","title":"合约与现金示例","metadata":{"provider":"example","asOf":"2026-01-04","availableAt":"2026-01-04","fetchedAt":"2026-01-04"}},
  "metadata":{"provider":"example","asOf":"2026-01-04","availableAt":"2026-01-04","fetchedAt":"2026-01-04"},
  "baseCurrency":"USD","asOf":"2026-01-04","cash":40,"fx":[],
  "positions":[
    {
      "id":"position:example-a","quantity":1,"price":0.4,"costBasisPerUnit":0.35,
      "metadata":{"provider":"example","asOf":"2026-01-04","availableAt":"2026-01-04","fetchedAt":"2026-01-04"},
      "instrument":{"id":"instrument:example-a","title":"示例期权","assetType":"option","contractMultiplier":100,"currency":"USD","sector":"软件","themes":["云服务"],
        "metadata":{"provider":"example","asOf":"2026-01-04","availableAt":"2026-01-04","fetchedAt":"2026-01-04"}}
    },
    {
      "id":"position:example-b","quantity":1,"price":20,"costBasisPerUnit":16,
      "metadata":{"provider":"example","asOf":"2026-01-04","availableAt":"2026-01-04","fetchedAt":"2026-01-04"},
      "instrument":{"id":"instrument:example-b","title":"示例股票","assetType":"stock","currency":"USD",
        "metadata":{"provider":"example","asOf":"2026-01-04","availableAt":"2026-01-04","fetchedAt":"2026-01-04"}}
    }
  ],
  "targetWeights":{"instrument:example-a":0.25,"instrument:example-c":0.1},
  "returnSeries":{
    "instrument:example-a":[
      {"asOf":"2026-01-01","availableAt":"2026-01-01","value":0.01},
      {"asOf":"2026-01-02","availableAt":"2026-01-02","value":-0.02},
      {"asOf":"2026-01-03","availableAt":"2026-01-03","value":0.03}
    ],
    "instrument:example-b":[
      {"asOf":"2026-01-01","availableAt":"2026-01-01","value":0.02},
      {"asOf":"2026-01-02","availableAt":"2026-01-02","value":-0.04},
      {"asOf":"2026-01-03","availableAt":"2026-01-03","value":0.06}
    ]
  }
}
```

示例的现金、期权权利金市值和股票市值分别为 40、40 和 20，净资产为 100，未实现盈亏为 9。期权当前权重 40%，比目标高 15 个百分点，对应差额 −15 美元。股票没有指定目标，差额留空。未持有的 C 指定了 10% 的目标，对应差额为 +10 美元。两个标的在三个共同周期内的收益率相关系数为 1。

## 计算约定

- `cash` 省略时权重不含现金，净资产必须为正。卖空以负数表示。集中度按同一标的净市值的绝对值除以净资产，现金只进入分母。有效持仓数则将非现金标的的绝对权重归一化后计算，避免把闲置现金当成额外标的。可用 `concentrationLimits.top1Weight` 和 `concentrationLimits.hhi` 覆盖默认的 0.25、0.20。
- 外币持仓使用截至快照日已知的最新正向或反向汇率。每笔可在 `costFx` 填买入时汇率，字段与 `fx` 元素一致，包括 `from`、`to`、`rate`、`asOf`、`availableAt` 和 `provider`。未提供时成本也用快照汇率折算，缺少持有期汇兑盈亏。价格和估值汇率超过七天默认提示，显式设置 `maxAgeDays` 时超过上限直接拒绝。
- `option` 或 `contract` 必须显式填写正的合约乘数。期权只计算权利金市值，不估算 Delta 或标的名义金额。杠杆基金可在持仓填有符号的 `leverage` 和 `underlyingId` 汇总敞口。单点快照不计算回撤。
- 目标以标的 ID 为键，取值 0 至 1，合计不能超过 1。显式 0 表示目标为空仓。调仓差额为目标金额减去当前市值，未计成本或可用资金限制。行业与主题分别汇总，多主题允许重叠。没有执行权重优化。
- 相关性按相同期末和当时已知的收益率配对，不计持仓方向。至少需要三个共同周期，序列无波动或样本不足时不估算。最多支持 100 个非零持仓标的，每个序列至多 5,000 点。该统计取决于输入序列，不会自动抓取历史数据。
