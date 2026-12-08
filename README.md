# 珠宝材质声明核对台

鉴定材料审校员可以把商品文案和鉴定结论放在一起核对。程序识别声明指向的部件、材质、处理方式、产地、颜色及计量值，分别列出支持、冲突、证据不足和仅为引述或存疑的内容。每条结论附带商品文字和鉴定文字中的原始位置，供编辑查看证据。这套工具处理本地文本。遇到无法绑定部件、不明确的俗称、没有注明量差的约数或鉴定结论内部冲突时，编辑需要进一步核实。

## 运行

使用 Node.js 22 和同目录锁定的 TypeScript 依赖。`npm run build` 编译，`npm test` 跑业务测试，`npm run acceptance` 核对项目自带的合成材料。在编译输出目录通过 `node dist/src/cli.js` 使用工作台。调用时提供 `--dictionary` 词表、`--input` 待核对件。可通过 `--output` 指定普通文件，程序完整写出后才替换原报告。省略该参数时输出到终端。

| 操作 | 用途 |
| --- | --- |
| `audit` | 核对鉴定文字与商品原文，输出批次摘要、逐件报告和无法受理的输入行 |
| `explain` | 用 `--case` 导出同一原件及可核对的证据，可加 `--claim` 聚焦单条声明 |
| `queue` | 按冲突、未取得证据和文字问题列出人工复核项，可传 `--limit` |
| `search` | 用 `--query` 搜索原文片段，可按 `--case` 及 `--side` 缩小范围 |
| `coverage` | 查看词表重义、长短词覆盖和有属性标签但无法识别的文字 |
| `regression` | 使用 `--previous` 的旧词表和当前词表处理同一份原文，比较声明、证据与裁定变化 |
| `evaluate` | 用 `--labels` 指定人工判读文件，按原文位置、部件和模式计数，并独立核对结论 |
| `review` | 用 `--reviews` 提交人工复核文件，得到绑定该次机器报告的决定 |

## 输入和位置

词表为含 `revision` 和 `entries` 的 UTF-8 JSON。条目含 `kind`、`code` 和 `aliases`，材质可用 `parent` 指定上位材质。`part` 类中 `item` 是整件。`fixtures/dictionary.json` 用的是简化的合成业务词表，适合了解字段及回放流程。

待核对件为 UTF-8 JSONL，每行含 `caseId`、`listing`、`certificate`、`listingVersion` 和 `certificateVersion`。不同件使用独立编号。相同编号在同一份材料中重复出现时，核对输出把每条重复输入列为错误。每个声明的 `start` 和 `end` 是原文 UTF-16 半开区间，可直接用 JavaScript 的字符串切片核对。符号统一、繁简归并和兼容字符展开都保留原文坐标。文件 `fixtures/cases.jsonl` 提供可独立办理的合成样本。

人工判读按件保存 `caseId`、`listingVersion`、`certificateVersion` 和 `labels`。每条标签含 `feature`、`mode`、`start`、`end`、`part` 和 `outcome`。复核文件每行含 `caseId`、`reportDigest`、`reviewer`、`changes`，每个决定用 `claimId` 指向商品声明，提供 `outcome`、`reason` 和证书声明编号数组 `evidence`。报告指纹以 `reportDigest(report)` 计算。人工决定另行出具，原机器核对可按原文和词表版本重现。

## 判读约定

正文用明确部件词或整件默认范围表达。逗号内的连续说明可以沿用前一处部件，句子和段落结束时重新判定。直接引用、类比和不确定陈述单独保留。词表允许一个别名具有多个已登记义项。核对时使用实际部件和对应属性，材质下位术语可支持上位声明。重量统一为毫克，尺寸统一为微米，明确给出的区间与量差保留上下限和开闭边界。相互排斥的已确认结果会进入冲突或待复核。材质或产地互斥判断只在同一部件内成立，证书没有提到的处理方式归为证据不足。

检索把中文相邻字组和登记过的术语共同用于候选排序，返回原文字段和坐标。检索命中的文字可帮助编辑定位，一旦进入核对仍须符合认定部件、属性和陈述状态的规则。词表替换会重跑同一组输入，人工复核通过报告指纹绑定明确版本。

## 按接收范围分发与核对（pq-20261207-005-008）

质检室需要给客服、不同商家和授权内部人员分发不同版本的核对材料：原文常用商家姓名、检测人员姓名、电话号码、证书编号指代“某人的那一件”，同一段还可能有两件货靠姓名区分。`src/scoped/` 是独立于上述 audit 流水线的范围分发子系统，入口为 `node dist/src/scoped/cli.js`，完整格式与语义见 [`docs/scoped-distribution.md`](docs/scoped-distribution.md)，合成证据包在 `fixtures/scoped/`。

```bash
npm run scope:fixtures   # 重建 fixtures/scoped 下的证据包、范围策略与复核样例
npm run scope:demo       # 一键跑完四范围生成、核对、查询、复核凭据、跨范围判定、运营混同检查
npm test                 # 原 26 个业务测试 + tests/scoped 的 8 个端到端测试
```

| 入口 | 用途 |
| --- | --- |
| `scoped/cli.js generate --evidence <证据包> --policy <策略> --scope <范围> --out <外发包> [--record <内部记录>] [--report <md>]` | 对同一件先后生成多个接收范围的可单独核对材料；识别值按策略遮蔽/替换为稳定代称，商家范围可按件别投影；写出前做全包泄漏扫描 |
| `scoped/cli.js verify --package <包> --ref E-01`（或 `--source/--start/--end`） | 收件人用派生材料里的 UTF-16 位置重新切片，核对所引用的可见文字与包指纹 |
| `scoped/cli.js query --package <包> --query <词>` | 只在收件人自己的派生文本内检索，返回派生坐标；隐藏身份值检索为空 |
| `scoped/cli.js review --package <包> --reviews <复核.json> --secret <密钥文件> --out <凭据.json>` | 收件人提交复核，校验结论/引用归属后签发 HMAC 签名、绑定材料与证据指纹的复核凭据；`keygen --out <key>` 生成密钥 |
| `scoped/cli.js credential-check --credential <凭据> --package <目标范围包> [--record <目标记录>] --secret <密钥>` | 把一个范围的凭据拿到另一范围重用时，按证据指纹逐条判定 `applicable/partial/not-applicable/invalid` |
| `scoped/cli.js trace --record <内部记录> [--ref E-01\|--alias 货件甲\|--conclusion C-..]` | 授权人员定位外发引用对应的原片段、来源版本、原坐标与规范件别 |
| `scoped/cli.js ops-check --evidence <证据包> [--record <记录> 可重复 \| --out-dir <目录>] [--strict]` | 运营检查新外发件的指纹、坐标、泄漏，以及是否把两个原本不同的证据/件别混成同一个（`CONFLATION_ITEM_MERGED`） |

关键保证：姓名作为同段两件货区分依据时，替换为跨范围稳定的代称（货件甲/货件乙），代称位置、部件、重量、结论的件别绑定完整保留；所有识别值在全部来源、标题、陈述和检索索引中全局清除，无法经其他字段或检索重现。结论唯一的鉴定依据在某范围被隐藏时，该结论在材料中标记为 `blocked`（`sole-basis-hidden`），不给出带空引用的确定结论；若仍有独立可见证据，则输出 `verifiable` 并只附可用引用。
