# 设计规格（领域层，先写不用登录 Atlassian 的部分）

> **12/2 Leo 的一线经验，跟下文冲突时以这一节为准**
> 1. **区域**：蔬菜区是一排开放式冷柜（open multideck chiller），叶菜、沙拉、香草都在里面；水果区一边是苹果、梨这类，另一边是土豆、洋葱、南瓜这些「地里长的」干货散装。另外有一个**专门放降价货的区域**（markdown 抽屉 / 架子）。**没有后仓**，所以种子数据里去掉「后仓 / 冷库」区域。
> 2. **每天到货，没有后备库存**：空架不一定能马上补。gap 的处理要分两种：当天货里还有，就补货；当天货里已经没有了，就标成「今天缺货」（`out_until_delivery`），改为靠拢排面（re-face，把旁边的货挪过来填空）+ 记一笔下次订货，SLA 不再算超时。lost sales 也照这个算：缺货就一直算到下一次到货（默认第二天 06:00，门店可配置）。
> 3. **坏货先降价，不是直接扔**。处理选项改成：
>    - `markdown`：贴黄标，按折扣卖（30% 或 50%），放到降价区；
>    - `value_bag`：挑出来装袋，按固定价卖（门店可配置，默认 $1.99 和 $2.99 两档，每袋约 1 kg 或按件数）；
>    - `juicing`：苹果、橙子这类有 `juicing: true` 的商品，坏的装成 juicing 袋卖（也是固定价）；
>    - `dump`：只有 grade C（烂、霉、漏液）才扔。
>    推荐的时候在能用的选项里挑预计回收最多的；grade C 只能 dump。
> 4. **不会随便降价**：只有两种情况才降，(a) 快过期，(b) 卖得慢、按现在的速度在保质期内卖不完。expiry.js 要加「卖不完预测」：`剩余库存 ÷ 每天卖出量 > 剩余天数` 就进今天的降价清单，理由写清楚是哪一种。
> 5. 肉类降价流程更严，这个 app 只管蔬果，不做肉。

这一层是纯函数，不 import 任何 `@forge/*`，以后 Forge 的 trigger、resolver、Rovo action 都只是薄薄一层调它。代码注释和标识符用英文，界面文字用英文（比赛要求英文）。

## 技术约定
- Node 24，ESM，纯 JavaScript + JSDoc 类型（不用 TypeScript，免得 Forge 打包和 Node 原生测试打架）。
- 测试用 Node 自带的 `node:test` + `node:assert/strict`，零依赖；跑 `npm test`，覆盖率 `npm run coverage`。两个脚本都带 `--experimental-test-module-mocks`：forge 层碰 KVS 和 Jira 的测试用 `mock.module` 换成内存假件（`test/helpers/forge-fakes.js`）。
- **钱一律用整数分（cents）**，只在展示时格式化。
- 时间：函数都收 `now`（Date 或 ISO 字符串）参数，不在内部调 `Date.now()`。门店时区放在 store 配置里（默认 `Australia/Sydney`），用 `Intl.DateTimeFormat` 取本地小时和星期。
- 种子数据用固定种子的 PRNG（如 mulberry32），同一个种子每次生成完全一样。
- 门店、人名、商品都是虚构的，不能出现任何真实超市的名字。

## 目录
```
src/domain/
  catalog.js     商品目录
  zones.js       楼面区域（带地图坐标）
  roster.js      班表，查某区域此刻谁当班
  triage.js      分诊：优先级、派给谁、SLA、判重、$ at risk、理由文字
  disposition.js 处理决定：降价 30% / 降价 50% / 报废，算回收金额和损耗
  expiry.js      保质期：今天该降价的批次清单
  reports.js     日/周损耗报告、交班摘要
  money.js       分 ↔ 显示、小工具
  seed.js        一键演示门店：区域、商品、班表、库存批次、30 天历史
test/            每个模块一个 *.test.js
```

## 四种上报（对应 JSM 的 4 个 request type）
| type | 中文 | 字段 | 说明 |
|---|---|---|---|
| `damaged` | 坏货 / 要挑拣 | zone, productId, qty（按商品单位：kg / each / bunch / punnet / bag）, grade, photo（可选） | grade：`A` 外观小瑕疵，`B` 发软、快到期，`C` 烂、发霉、漏液 |
| `gap` | 空架 / 缺货 | zone, productId, facingsEmpty（可选） | 补货 |
| `price` | 价签错 / 没价签 | zone, productId, issue：`missing` / `wrong_price` / `wrong_product` | 价签合规（澳洲有 unit pricing 规定，正文里别夸大） |
| `hazard` | 安全隐患 | zone, kind：`spill` / `wet_floor` / `broken_crate` / `other` | 地面湿滑、碎箱子 |

## 分诊规则（triage.js）
输入：上报、目录、区域、班表、当前还开着的上报、`now`、门店设置。输出：
```
{ priority: 'P1'|'P2'|'P3'|'P4', slaMinutes, dueAt, assignee: {staffId,name}|null,
  duplicateOf: reportId|null, relatedIds: [], atRiskCents, recommendation|null, reasons: [string] }
```
- **优先级**
  - `hazard` → P1，SLA 10 分钟。
  - `damaged`：grade C → P2，SLA 30 分钟（霉菌会传给旁边的货、招果蝇）；`atRiskCents ≥ 5000` → P2；其余 P3，SLA 60 分钟。
  - `gap`：畅销品（目录 `hourlyUnits` 排前 10，或 `hourlyUnits ≥ 门店阈值`）→ P2，SLA 30 分钟；其余 P3，SLA 60 分钟。高峰时段（默认平日 16:00–18:30、周六 09:00–12:00，可配置）再升一级，P1 封顶只给 hazard，所以 gap 最多到 P2。
  - `price` → P3，SLA 240 分钟。
  - P4 留给以后的低优先级类别。
- **派给谁**：此刻在班、负责区域包含这个 zone 的人里，手上开着的单最少的；平手按 staffId 排。没有就派给在班的 lead；还没有就 `null`（理由里写「没人当班，等早班」）。
- **判重**：同 type、同 zone、同 productId（hazard 和不带商品的只比 zone）、还开着、在时间窗内（hazard 30 分钟、damaged 2 小时、gap 4 小时、price 24 小时）→ `duplicateOf` 填最早那条。**只建议，不自动合并。** 同 zone 同商品但 type 不同的放 `relatedIds`（比如同一个商品既有坏货又有空架）。
- **$ at risk**
  - damaged：`qty × costCents`（如果全报废要冲掉的成本）。
  - gap：`hourlyUnits × sellCents × 预计空架小时数`（默认按 SLA 算，至少 1 小时），标成 lost sales。
  - price、hazard：0。
- **reasons**：每条规则命中都推一句英文短句，以后直接写进 Jira 评论，比如 `"Grade C (mould/leaking) → P2: spreads to neighbouring stock"`、`"Assigned to Mia: on shift 14:00–22:00, covers Wet Rack A, 1 open item"`。

## 处理决定（disposition.js）
- 选项：`markdown30`、`markdown50`、`dump`（以后可加 `donate`）。
- 预计卖出率（门店可配置）：markdown30 → 0.65，markdown50 → 0.85。
- 预计回收 = `qty × sellCents × (1 − 折扣) × 卖出率`，取整到分。
- grade C 只能 `dump`（食品安全）；grade A 推荐 markdown30 和 markdown50 里回收高的；grade B 同理，但 markdown30 的卖出率打七折（发软的货 30% off 卖不动）。
- 损耗 shrink = `max(0, qty × costCents − 回收)`；另记 `marginGivenUpCents = qty × sellCents − 回收`。
- 主管确认后写一条 ledger：`{reportId, action, qty, costCents, recoveredCents, shrinkCents, decidedBy, decidedAt}`。

## 保质期（expiry.js）
- 库存按批次：`{batchId, productId, qty, receivedAt}`；商品有 `shelfLifeDays`。
- 剩余天数 = shelfLifeDays − 已放天数（按门店本地日期算）。
- 今天的清单：剩 ≤ 1 天 → 建议 markdown50；剩 2 天且商品 `markdownEarly` 为真（浆果、叶菜这类）→ markdown30；已过期 → dump。按 $ at risk 从大到小排。

## 报告（reports.js）
- 日 / 周损耗：shrink $、kg（each 类商品用 `avgUnitKg` 折成 kg）、件数，分别按 zone、原因（damaged A/B/C、expired、gap lost sales）、商品 top 10 汇总，再和上一期对比（差额和百分比，上一期是 0 时不算百分比）。
- 交班摘要：按 zone 列还开着的单（优先级、超没超 SLA）、本班做完的、本班 shrink $、下一班要先做的前 3 件。纯数据结构，渲染以后再做。

## 演示门店（seed.js）
- 10 个左右区域，带地图矩形坐标 `{x,y,w,h}`（0–100 的相对坐标）：入口季节台、Wet Rack A（叶菜）、Wet Rack B（香草沙拉）、番茄黄瓜台、柑橘、苹果梨、浆果和核果（punnet）、香蕉热带水果、土豆洋葱（干货散装）、预包装沙拉冷柜、后仓 / 冷库。
- 约 40 个常见的澳洲蔬果，带单位、成本价和售价（澳元分，数字合理就行，是演示数据）、`shelfLifeDays`、`hourlyUnits`、`avgUnitKg`（each 类）、`markdownEarly`、所属区域。
- 6–8 个虚构员工，有 lead 也有 team member；早班 06:00–14:30、晚班 14:00–22:00，周末不一样。
- 30 天历史上报和处理记录，规律要像真的：周一收货后坏货多，高峰时段空架多，叶菜和浆果损耗高、土豆洋葱低。每天 15–30 条。
- `createDemoStore({seed, now})` 返回 `{store, zones, products, staff, shifts, batches, reports, ledger}`，以后安装时写进 KVS 或 SQL。

## 测试要求
- 每条分诊、处理决定、保质期规则至少有一个正例和一个边界例（刚好在阈值上、时间窗刚好过期、跨午夜的班、没人当班）。
- 种子数据：同一个种子两次结果相等；30 天总 shrink 落在合理范围；所有 productId 和 zone 都能对上。
- 手动做 5 个以上变异（比如把 `≥` 改成 `>`、把时间窗改短、把 grade C 的限制去掉），确认都有测试会挂。

## Open questions

写领域层时碰到的地方。A 是规格本身前后对不上或者算出来有问题的；B 是规格没写细、我先定了的（都能改，多数在 `store.js` 的 `DEFAULT_SETTINGS` 里）；C 要 Leo 拍板。

### A. 规格里过时或有问题的地方
1. **下文好几节没跟着开头的实地说明改**，代码按实地说明做：
   - 「处理决定」一节还只有 `markdown30`/`markdown50`/`dump`；现在是 markdown 30%/50%、`value_bag`、`juicing`、`dump`，grade C 只能 dump，A/B 永远不能 dump。
   - 「演示门店」一节还有 Wet Rack A/B 和后仓/冷库；现在是 3 个 multideck 区（叶菜和沙拉菜、香草和散装沙拉叶、预包装和切好的水果）+ 降价架，共 11 个区，没有后仓。reasons 例句里的 "covers Wet Rack A" 现在是 "covers Multideck: Leafy Greens & Salad Veg"。
   - 「目录」里 disposition.js 那行、「报告」里的原因列表也是旧的：报告原因现在有 7 个（damaged_A/B/C、near_expiry、slow_seller、expired、gap_lost_sales）。
2. **缺货的 lost sales 只算营业时间**。实地说明写「一直算到下一次到货（默认第二天 06:00）」，但关门的时候没人买东西。比如周二 17:00 卖空、周三 06:00 到货，按营业时间是 5 小时（17:00–22:00），按钟点是 13 小时，后者把损失夸大一倍多。默认营业时间：平日 07–22、周六 07–21、周日 08–20，每周 101 小时，可配置。
3. **按默认卖出率，降价 30% 永远赢不了 50%**：按售价算，0.7 × 0.6 = 0.42，0.5 × 0.85 = 0.425；grade B 的 30% 还要再打七折。所以坏货的推荐基本都是 50%，30% 只出现在保质期规则（易坏品剩 2 天）和卖不完预测里。想让 30% 有机会赢，markdown30 的卖出率要调到 0.61 以上。（12/2 已把默认值调到 0.65：grade A 推 30%，grade B 叠七折后推 50%。）
4. **juicing 很少赢**：一袋 2 kg 卖 $2.99、卖出率 0.75，约合 $1.12/kg，只有便宜的论 kg 的苹果、橙子偶尔比降价回收得多。种子 11 的 30 天里一次都没选上，value bag 一个月 9 次，都在便宜的论 kg 商品上。
5. **记下来的损耗偏低**：30 天约 $3,200，约占成本价销售的 1.8%（零售价销售的 1.2%）。原因是 ledger 记的是扣掉预计回收后的净损耗，而且没算没人记的那部分（试吃、偷、修叶子、失水）。真实蔬果部常说的损耗是零售额的几个百分点。演示时可以同时显示「按成本处理掉的货」（上周 $1,874）和净损耗（上周 $617），不然数字看着太小。

### B. 我先定了的
1. **派单多了一层**：规格写的是「区域里没人就给在班的 lead，还没有就 null」。我在中间加了一层：没人负责这个区、也没有 lead 在班时，派给任何在班的人（`tier: 'anyone'`）。理由是周日晚上只有一个 team member，地上有水不能等第二天早班。只有完全没人在班才是 null。
2. **高峰升级只对 gap**，damaged、price 不升；hazard 本来就是 P1。高峰判断用的是分诊那一刻的 `now`。
3. **判重**：时间窗含端点（刚好 4 小时还算重复）；只跟没处理完的单比（open 和 waiting）；标了 `out_until_delivery` 的空架在下次到货前一直接住重复上报，不管 4 小时窗口；`relatedIds` 不限时间。
4. **新增状态 `waiting`**：空架标成 `out_until_delivery` 后 SLA 暂停、不算超时，交班单单独列「等到货」；到货补上后才算 done。
5. **缺货损失单独合计**，不算进 shrink（货没丢），在报告里作为第 7 个原因并排显示。空架还能补的，按 SLA 时长算损失，至少 1 小时。
6. **处理选项里的数字是我定的**：value bag 卖出率 0.8，每袋约 1 kg（论件的按单个重量折算，柠檬这类可以在商品上直接写 `valueBagUnits`），价格从 $1.99/$2.99 里挑不超过「原价打七折」的最高一档；juicing 一袋 2 kg、$2.99，卖出率 0.75。生菜、散装沙拉叶、按把卖的香草和按盒卖的浆果不能装 value bag（商品上 `valueBag: false`，或单位是 bunch/punnet/bag）。
7. **推荐时回收金额一样**，按 50% → 30% → value bag → juicing → dump 的顺序挑（清货多的优先）。回收超过成本时 shrink 记 0（不记负数），`marginGivenUpCents` 照记。
8. **没打分的库存**（降价清单里已过期的批次）只能 dump；有分级的 A/B 永远不能 dump。
9. **卖不完预测**：同一商品的批次按先进先出累计（新到的货排在旧货后面卖）；每天卖量 = `hourlyUnits` × 平均每天营业小时（101/7 ≈ 14.4）；剩余 0 天算最后一天；已经进了降价清单的旧货不再占后面批次的时间；快过期的规则优先于卖不完。种子里卖不完很少（30 天 1–3 次），因为订货本来就按卖量订。
10. **畅销品排名**按规格把不同单位（kg、个、punnet）的 `hourlyUnits` 混在一起比；以后可以改成按每小时销售额排。
11. **多了两个模块**：`time.js`（门店时区、本地日期、按星期的时间窗）和 `store.js`（门店设置、营业时间、到货时间）。上报的区域字段叫 `zoneId`。
12. **种子数据**：
    - 历史是一天天模拟出来的（06:00 到货、07:30 降价巡查、上报、分诊、卖货），不是随机撒的；
    - 今天的降价清单不处理，留给 app 演示时 lead 来确认；
    - 坏货报重了就当真的重复：不写 ledger，也不扣库存；
    - 处理决定一律由在班的 lead 确认。没有 lead 在班时（周日下午以后、关门以后），货先放着，等下一个上班的 lead，ledger 时间记成他上班后 5–30 分钟；
    - 交班单的「本班开始」取现在在班的人里最早的上班时间；
    - `DEFAULT_SEED` 用 11（12/2 改，原来是 28）：演示时刻（周六 09:40，在高峰里）降价清单有 9 条，其中一条是卖不完预测（树莓）；
    - 历史里有二十来条空架标过 `out_until_delivery`，都已到货补上；演示时刻没有商品卖空，那一刻只有 1 条开着的单；
    - 周六早班 3 个人负责的区域里都没有叶菜，所以 demo 里叶菜区地上有水那条派给了 lead（正好演示第二层派单）。

### C. 要 Leo 拍板
1. value bag、juicing 的价格和卖出率，是不是跟店里差不多。
2. 缺货损失只算营业时间，同不同意。
3. 周日下午以后没有 lead、周六早班没人管叶菜，这样的班表真不真实，要不要调。
