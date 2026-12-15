# DSH Finance 问题跟进与独立验收

2026-12-15 核对 [上游 Issue](https://github.com/DKKD13/dsh-finance/issues)，#5 至 #14 共 10 条，均为 Open。开发基线为 `3a78296`，下表的测试链接固定到对应分支的验收版本。九项开发均通过独立本地验收，#14 只计入汇总。角色配置遵循 [Codex 项目级子 Agent 格式](https://developers.openai.com/codex/subagents/)，保存在此工作区的 `.codex/agents/`。表中结论只针对本地改动，GitHub 状态单独记录。

[汇总 #14](https://github.com/DKKD13/dsh-finance/issues/14) 由 [dsh_issue_14](../../.codex/agents/dsh_issue_14.toml) 协调，核对下面九项的负责人、证据和遗留问题。汇总验收 **PASS**，不计入九项开发结果。

| Issue | 开发 Agent | 主要验收点和边界 | 测试入口 | 独立验收 |
| --- | --- | --- | --- | --- |
| [#5 组合计算](https://github.com/DKKD13/dsh-finance/issues/5) | [dsh_issue_05](../../.codex/agents/dsh_issue_05.toml) | 合并同标的多笔持仓，复算含现金和空头的净值、成本汇率、反向汇率、集中度阈值、报价时效与杠杆。单个快照无法计算回撤。 | [组合快照](https://github.com/comi-zhang/dsh-finance/blob/bebdc5f8ff6495e07bff7e4e67c0872c29e55ad5/tests/host/portfolio-snapshot.spec.ts)、[图表](https://github.com/comi-zhang/dsh-finance/blob/422568e04288c243f9fdeb03a938bcedc05aa26d/tests/client/portfolio-analysis.spec.tsx) | PASS |
| [#6 模拟账本](https://github.com/DKKD13/dsh-finance/issues/6) | [dsh_issue_06](../../.codex/agents/dsh_issue_06.toml) | 逐笔复算成交价、费用、滑点、换手和标记价，验证陈旧报价及超卖拒绝。仅支持同币种做多，未设报价年龄上限时需标明，分红拆股另见回测。 | [成交与估值](https://github.com/comi-zhang/dsh-finance/blob/c51918b79f7a5b6df499251e72d0fefec8212c04/tests/host/virtual-fund-execution.spec.ts) | PASS |
| [#7 数据时点](https://github.com/DKKD13/dsh-finance/issues/7) | [dsh_issue_07](../../.codex/agents/dsh_issue_07.toml) | 核对 OpenBB、Yahoo 抓取时间，排除无效及未完成行情。按 SEC 申报日分组，只有日期时从次日 05:00 UTC 起可见。历史查询需已核实的 CIK。 | [来源截面](https://github.com/comi-zhang/dsh-finance/blob/5c9c2ba905df653e119188a75dea68a9e12a33d9/tests/host/finance-source-cutoffs.spec.ts) | PASS |
| [#8 预测与观点](https://github.com/DKKD13/dsh-finance/issues/8) | [dsh_issue_08](../../.codex/agents/dsh_issue_08.toml) | 未到期预测可见且不参与到期评分，结算前检索不得泄露结果。缺少原始快照的旧结算记录不提前展示。新观点须填失效条件。 | [预测回放](https://github.com/comi-zhang/dsh-finance/blob/5e12206488252ec0f8ccb8477d2584351a97a4a3/tests/host/prediction-cutoff.spec.ts)、[失效条件](https://github.com/comi-zhang/dsh-finance/blob/5e12206488252ec0f8ccb8477d2584351a97a4a3/tests/client/hypothesis-criteria.spec.tsx) | PASS |
| [#9 试用流程](https://github.com/DKKD13/dsh-finance/issues/9) | [dsh_issue_09](../../.codex/agents/dsh_issue_09.toml) | 对照 [试用说明](https://github.com/comi-zhang/dsh-finance/blob/6151283515dcca08e12affae47cf59b080480164/docs/guides/first-trial.md) 检查日期范围、报价精度、引用去重、前台提醒及 AI 核验提示。暂停须核对会话并回读状态，旧宿主不能以删除代替暂停。 | [暂停](https://github.com/comi-zhang/dsh-finance/blob/6151283515dcca08e12affae47cf59b080480164/tests/client/coverage-pause.spec.ts)、[报价](https://github.com/comi-zhang/dsh-finance/blob/6151283515dcca08e12affae47cf59b080480164/tests/client/discovery-watchlist.spec.tsx)、[资料库](../../tests/client/inbox-library-render.spec.tsx) | PASS |
| [#10 目标与暴露](https://github.com/DKKD13/dsh-finance/issues/10) | [dsh_issue_10](../../.codex/agents/dsh_issue_10.toml) | 区分未填和零目标，复算偏离与调仓差额，保留未分类持仓。多主题可重叠，不能相加推算总仓位。优化方法标为未执行。 | [目标与行业](https://github.com/comi-zhang/dsh-finance/blob/2516b58b7e27e982e5b0ec39e446c9e0d34a244f/tests/host/portfolio-allocation.spec.ts) | PASS |
| [#11 合约与相关性](https://github.com/DKKD13/dsh-finance/issues/11) | [dsh_issue_11](../../.codex/agents/dsh_issue_11.toml) | 复算合约乘数对市值、成本与敞口的影响，区分期权权利金与标的名义价值。只配对当时已知的同期收益，样本不足或零方差不报相关系数。 | [合约风险](https://github.com/comi-zhang/dsh-finance/blob/422568e04288c243f9fdeb03a938bcedc05aa26d/tests/host/portfolio-risk.spec.ts) | PASS |
| [#12 含成本回测](https://github.com/DKKD13/dsh-finance/issues/12) | [dsh_issue_12](../../.codex/agents/dsh_issue_12.toml) | 复跑[单标的示例](https://github.com/comi-zhang/dsh-finance/blob/eb4dbcd96cfff9f56d3daeaf98c359f372b6c9a6/docs/guides/backtest.md)，核对信号在下一期成交、费用、滑点、拆股、分红和退市全损。只支持买入持有和单期动量，依赖调用方提供历史输入。 | [历史回测](https://github.com/comi-zhang/dsh-finance/blob/eb4dbcd96cfff9f56d3daeaf98c359f372b6c9a6/tests/host/finance-backtest.spec.ts) | PASS |
| [#13 筛选与期限](https://github.com/DKKD13/dsh-finance/issues/13) | [dsh_issue_13](../../.codex/agents/dsh_issue_13.toml) | 检查上市、退市、代码复用与披露时间，验证观点检验日保存、重载和逾期提示。历史筛选只覆盖本次粘贴的样本。 | [时点样本](https://github.com/comi-zhang/dsh-finance/blob/00ee67ad669792894a9193c983180e7c022c9842/tests/client/historical-screen.spec.tsx) | PASS |

## 本地复验记录

本轮使用 Node.js 24.21.0，GitHub Actions 配置使用 Node.js 22。以下结果来自本地工作区，远端 CI 请查阅对应 PR。上游没有独立的 lint 脚本。

| 检查 | 结果 |
| --- | --- |
| `npm ci --prefer-offline --no-audit --no-fund` | 锁文件安装成功，未增加项目依赖 |
| `npm run typecheck` 和 `npm run build` | 宿主和客户端类型检查、插件及剪藏扩展构建通过 |
| `npx vitest run --maxWorkers=1 --minWorkers=1` | 83 个文件，760 项通过 |
| `node --test --test-concurrency=1 "tests/skills/*.test.mjs"` | 32 项通过 |
| `node scripts/migrate-skills.mjs --check` | 技能及目录与生成源一致 |
| `npm pack --dry-run` 和 `git diff --check` | 打包预演与差异检查通过 |

验收 Agent 独立复跑组合、账本及相关服务和页面的 9 个套件，101 项通过。这些用例已包含在全量测试中。

### 交叉检查

- 用[虚构组合](https://github.com/comi-zhang/dsh-finance/blob/422568e04288c243f9fdeb03a938bcedc05aa26d/docs/guides/portfolio.md)跑通提交、落盘和页面重载。净资产 100、浮盈 9、目标差额 −15 和 +10，两个标的三期相关系数为 1。修复了 HHI 恰为 0.20 时的误报。
- 模拟账本初验发现刚好用完现金时误报透支。逐笔改用十进制运算后，100 扣除 90.2 和 9.8 后归零，0.3 股分卖 0.1 和 0.2 后清仓，真实微额透支仍会被拒绝。
- 在隔离的浏览器预览内，新建观点未填放弃条件时无法提交。补齐后检验日与已逾期提示可见。历史样本在披露前显示空指标，披露后显示数值，退市日移出。
- 在预览页中接入 DSH Schedule 0.2.2-rc.5 的查看、编辑和版本冲突逻辑，任务表与通知均隔离。点击并确认暂停后，服务回读为 paused，重载页面后仍显示已暂停。本地原生 DSH 为 0.2.1-rc.2，未在完整新版原生宿主验证，未改动真实任务。
- 在构建产物上复算[回测示例](https://github.com/comi-zhang/dsh-finance/blob/eb4dbcd96cfff9f56d3daeaf98c359f372b6c9a6/docs/guides/backtest.md)，期末净值 510、手续费 10.1、滑点成本 10。使用虚构数据，行情源测试通过本地传输夹具完成，未核实线上数据完整性。

## 再次调度与复验

1. 在仓库会话中请求主 Agent 调用 `dsh_issue_14`，重新读取 Issue 和评论，记录分支、版本及变化。原始需求有变化时，按编号指派对应开发 Agent。新编号另行分配，PR 单独核对。若当前会话不支持二级派发，#14 将清单交回主 Agent，由它启动同级的开发和验收角色。
2. #5 的组合入口先稳定，再接入 #10 和 #11。#8 与 #13 依次修改观点表单，#7 与 #9 共用行情质量标记。协调人指定共享文件的唯一编辑者。
3. 开发者提交本地改动说明和回归证据。在项目根目录运行 `npx vitest run --maxWorkers=1 --minWorkers=1 <测试文件路径>` 可单独复验一项。
4. 由 [dsh_acceptance](../../.codex/agents/dsh_acceptance.toml) 独立对照需求和差异复核，按 [CI 配置](../../.github/workflows/ci.yml) 运行类型检查、构建、全量测试与打包预演。区分本地夹具、浏览器预览和原生宿主验证，禁止触碰真实账户或任务。
5. 每项记录结论和证据。满足要求记 PASS，复现偏差记 FAIL，必要证据不足记 PARTIAL。失败项交原开发者修复再验，汇总由协调人更新。发布、推送及关闭 Issue 需单独授权。
