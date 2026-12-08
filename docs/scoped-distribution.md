# 按接收范围生成与核对材料（scoped distribution）

质检室需要把同一份证据包分发给客服、不同商家和内部授权人员。原始文本常用商家姓名、检测人员姓名、电话号码、证书编号指代“某人的那一件”，而同一段里可能有两件货、靠姓名区分。本模块在既有珠宝核对工作台之外，提供一条独立的**范围化分发与核对流水线**：

1. `generate` 按接收范围策略把完整证据包投影、遮蔽成**可单独核对的派生材料**；
2. 收件人用 `query` 在自己的材料里检索、用 `verify` 按派生位置逐字核对引用、用 `review` 提交复核并获得绑定材料指纹的**复核凭据**；
3. `credential-check` 判断一个范围签发的凭据拿到另一个范围时，每条证据在新范围是否适用；
4. 授权人员用 `trace` 经内部记录定位原片段、来源版本与坐标；
5. 运营用 `ops-check` 检查新外发件是否把两个原本不同的证据混成同一个，并复查泄漏与指纹。

所有坐标均为 JavaScript/TypeScript 字符串下标，即 **UTF-16 码元半开区间** `[start, end)`，与主工作台一致，可直接用 `text.slice(start, end)` 核对。

## 一键演示

```bash
npm run scope:fixtures   # 由 scripts/build-scoped-fixture.mjs 重建合成证据包/策略/复核样例
npm run scope:demo       # 编译并把四个范围的完整流程跑到 scope-output/
npm test                 # 原有 26 个业务测试 + tests/scoped/scoped.test.ts 的 8 个范围测试
```

合成样本 `fixtures/scoped/evidence-package.json`（案号 `PQ-20261207-005-008`）故意包含：

- 同一段收样登记里沈玉珍的金镶玉戒指（货件甲，3.26 克）与周明远的铂金项链（货件乙，7.80 克），姓名是两件货的区分依据；
- 商家姓名、检测人员姓名（林慧、赵启铭）、两个手机号、两个证书编号、店铺拼音账号 `shen_yuzhen`，且同一识别值在登记、文案、证书、核对备注、标题等多个字段重复出现；
- 结论 `C-LINK-58/C-LINK-59` 的**唯一**依据是含证书号与姓名的比对句；
- 结论 `C-SHEN-CERT-MATCH/C-ZHOU-CERT-MATCH` 同时含被遮蔽的身份对应依据和两条独立材质证据。

## 证据包格式 `scoped-evidence-package-1`

工具只读取下列字段（多余字段不进入外发包）；加载时会逐条复核 `start/end` 切片必须等于 `quote`，否则拒绝办理。

| 字段 | 说明 |
| --- | --- |
| `packageId` / `caseId` / `revision` | 证据包编号、案号、版本 |
| `sources[]` | 完整原文来源：`sourceId`、`kind`、`version`（溯源用）、`title?`、`text`、可选 `primaryItemId`（该来源整体属于某件，商家范围投影时可整源移除） |
| `identities[]` | 识别信息表：`identityId`、`class`（`merchant-name`/`inspector-name`/`phone`/`certificate-no`/`account`）、`values[]`（所有要全局遮蔽的字面量，含别名/拼音账号）、可选 `itemId`（该身份区分/归属哪一件） |
| `items[]` | 规范件别：`itemId`（内部编号，不对外）、`alias`（外发代称，如 `货件甲`）、`canonicalLabel`（仅内部）、`attributes`（部件/材质/重量等可公开属性）、`ranges[]`（`{sourceId,quote,start,end}`，声明该件在共享来源中的专属区间；其他件被范围排除时整段删除） |
| `evidence[]` | 证据条目：`evidenceId`、`sourceId`、`start/end/quote`（原坐标）、`role`（`item-description`/`material-measure`/`identity-link`/`other`）、`itemId` |
| `conclusions[]` | 结论：`conclusionId`、`itemId`、`statement`（可含原始识别值，生成时统一遮蔽）、可选 `verdict`、`supports[]`（`{evidenceId,basis}`，`basis` 为 `substantive` 实质依据或 `identification` 身份依据） |
| `relations[]` | 件别关系：如 `same-paragraph-item-distinction`，声明 `sourceId`、`itemIds[]`、`discriminatorIdentityIds[]` |

## 范围策略 `scoped-scope-policy-1`

策略文件可含 `scopes[]`（演示文件即如此），用 `--scope` 选择；也可直接传单个范围对象。

```json
{
  "scopeId": "cs",
  "title": "客服核对范围",
  "audience": "customer-service",
  "itemAccess": "all",
  "revealClasses": [],
  "aliasMerchantNames": true,
  "maskLabels": { "phone": "【电话号码】", "certificate-no": "【证书编号】" }
}
```

- `itemAccess`：`"all"` 或允许看到的 `itemId` 数组（商家自查范围只放自己那件）。
- `revealClasses`：本范围允许显示原值的识别类别；外发范围通常为空。未揭示类别一律替换。
- `aliasMerchantNames`：姓名类身份若绑定件别，替换为稳定代称令牌 `【货件甲】`；其他类别替换为类别占位符（`【电话号码】` 等，可用 `maskLabels` 覆盖）。
- 生成器对**全部来源、标题、结论陈述、关系备注、范围标题**做同一套字面量清扫，并在写出前对整个外发包做泄漏扫描；发现未揭示原值即失败闭合，不产出材料。检索只索引外发派生文本。

## 命令入口

编译后入口为 `node dist/src/scoped/cli.js`（或 `npm run scope -- ...` 不适用本独立入口；直接用下列命令，或参考 `scripts/scoped-demo.sh`）。

### 1. 生成材料（同一件可先后生成多个范围）

```bash
node dist/src/scoped/cli.js generate \
  --evidence fixtures/scoped/evidence-package.json \
  --policy   fixtures/scoped/scope-policy.json \
  --scope    cs \
  --out      scope-output/cs.package.json \
  --record   scope-output/cs.record.json \
  --report   scope-output/cs.report.md
```

- `*.package.json`：收件人材料（格式 `scoped-derived-material-1`），含遮蔽/投影后的 `sources`、代称 `items`、带**派生坐标**的 `evidence`、门控后的 `conclusions`、件别 `relations`，以及 `packageDigest`（对除指纹字段外的稳定规范化 JSON 取 SHA-256）。
- `*.record.json`：**仅限授权人员**的内部分发记录（原子写权限 0600），含 `aliasMap`（代称→规范件别）、`refMap`（外发编号→规范证据、原 `sourceId/version/start/end/originalText`、指纹）、`fingerprintIndex`、`conclusionMap`、全部遮蔽/删除编辑日志。
- `--report` 可选，输出人读 Markdown 核对版。

证据编号按证据包数组顺序全局编号（`E-01…E-07`），同一规范证据在不同范围包中编号稳定；被遮蔽/投影而不发出的编号留缺，可由内部记录查出去向。

### 2. 收件人核对位置与查询

```bash
# 按证据引用核对：重新切片并与 quote 比对，同时校验包指纹
node dist/src/scoped/cli.js verify --package scope-output/cs.package.json --ref E-01

# 核对派生材料里任意位置指向的可见文字
node dist/src/scoped/cli.js verify --package scope-output/cs.package.json --source intake --start 53 --end 58

# 只在自己的材料内检索（中文相邻字组 + 整词排序，返回派生坐标与片段）
node dist/src/scoped/cli.js query --package scope-output/cs.package.json --query 和田玉 --limit 10
```

`verify --ref` 在切片不一致或包指纹被改动时以退出码 1 返回。

### 3. 收件人提交复核、签发凭据

复核文件格式 `scoped-review-request-1`（样例 `fixtures/scoped/review-cs.json`）：

```json
{
  "format": "scoped-review-request-1",
  "reviewer": "cs-agent-07",
  "decisions": [
    { "conclusionId": "C-SHEN-MAT", "outcome": "confirm",
      "reason": "E-01/E-03/E-04 位置切片与可见文字一致",
      "evidence": ["E-01", "E-03", "E-04"] }
  ]
}
```

`outcome` 为 `confirm` / `dispute` / `cannot-verify`。规则：`confirm` 只能针对包内 `verifiable` 结论且必须附属于该结论的非空证据编号；对 `blocked` 结论提交确认会被拒绝。

```bash
node dist/src/scoped/cli.js keygen --out scope-output/secret.key   # 一次性生成 HMAC 密钥
node dist/src/scoped/cli.js review \
  --package scope-output/cs.package.json \
  --reviews fixtures/scoped/review-cs.json \
  --secret  scope-output/secret.key \
  --out     scope-output/credential-cs.json
```

凭据 `scoped-review-credential-1` 绑定 `scopeId`、`derivedPackageId`、`derivedDigest`、`reviewDigest` 与每条证据的**跨范围指纹** `sha256(sourceId\0version\0start\0end)`，并用 HMAC-SHA256 签名。

### 4. 跨范围重用判定

```bash
node dist/src/scoped/cli.js credential-check \
  --credential scope-output/credential-cs.json \
  --package    scope-output/merchant-shen.package.json \
  --record     scope-output/merchant-shen.record.json \
  --secret     scope-output/secret.key
```

报告逐条给出绑定证据在目标范围的状态：`applicable`（按指纹在目标包找到同一证据并映射到目标 `refId`）或 `not-applicable`（目标包没有；若提供目标记录，可区分“同一规范证据被策略遮蔽/投影”还是“根本不在该范围”），并逐条判断凭据中的结论在目标范围是 `verifiable` / `blocked` / `absent`。总判定为 `applicable` / `partial` / `not-applicable` / `invalid`（签名失败）。演示中：客服凭据（含两件货证据）用于沈商家包得 `partial`（3/5 适用，货件乙两条被投影）；沈商家凭据用于周商家包得 `not-applicable`（0/3）；篡改任一字段得 `invalid`。

### 5. 授权内部溯源

```bash
node dist/src/scoped/cli.js trace --record scope-output/cs.record.json --ref E-06
node dist/src/scoped/cli.js trace --record scope-output/cs.record.json --alias 货件甲
node dist/src/scoped/cli.js trace --record scope-output/cs.record.json --conclusion C-LINK-58
node dist/src/scoped/cli.js trace --record scope-output/cs.record.json   # 索引
```

返回原片段 `sourceId@version [start,end]` 与原文（含识别值）、规范件别映射、该代称下全部证据及其外发/遮蔽状态。该入口与记录文件不得分发给收件人。

### 6. 运营混同检查

```bash
node dist/src/scoped/cli.js ops-check \
  --evidence fixtures/scoped/evidence-package.json \
  --out-dir  scope-output --strict
# 或显式列举记录（可重复）：
node dist/src/scoped/cli.js ops-check --evidence fixtures/scoped/evidence-package.json \
  --record scope-output/cs.record.json --record scope-output/merchant-shen.record.json
```

检查内容：包/记录指纹与互相绑定；每个外发编号的指纹可由原坐标版本复算、派生坐标切片等于引文；blocked 结论不得带确定结论或引用；泄漏复查；**核心混同检测**——把每个外发代称/件别经记录回溯到规范件别集合，若一个外发件别挂到 ≥2 个规范件别即报 `CONFLATION_ITEM_MERGED`（并列出追溯到的证据）；批量模式还检查跨包代称碰撞/漂移。`--strict` 下存在错误时退出码 1。测试中构造的“把 E-02 挂到货件甲”的坏包被准确判为混同。

## 结论门控语义

- 结论的可用支持 = 范围策略下仍可见的依据：`substantive` 证据只要来源未被整源移除、区间未被投影删除即可用（区间内部的姓名会变成代称，描述仍可核对）；`identification` 证据要求其区间内出现的全部识别类别都在 `revealClasses` 中，否则视为被隐藏。
- 至少一条可用支持：结论输出 `status:"verifiable"`、原 `verdict` 与**仅含可用引用**的 `evidence`。这覆盖“另有独立授权证据”的情形（如材质证据独立于身份对应依据）。
- 没有可用支持：输出 `status:"blocked"`，`blocked.reasonCode` 为 `sole-basis-hidden`（全部依据仅一条且被隐藏）或 `all-bases-unavailable`；记录 `withheldCount`。外发对象不含 `verdict`、不含 `evidence`，因此不存在“空引用的确定结论”。

## 扩展到真实证据包

把质检室导出的完整原文与位置按上述 schema 写成 JSON，或在现有 `cases.jsonl` 流程外另接标注步骤产出 `identities/items/evidence/conclusions/relations`；命令本身不依赖合成样本，路径全部通过参数传入。若真实包的识别信息由上游 NLP 标注给出，只需保证 `identities[].values` 覆盖所有需要全局清扫的字面量（含重复出现与别名），坐标使用 UTF-16 半开区间。
