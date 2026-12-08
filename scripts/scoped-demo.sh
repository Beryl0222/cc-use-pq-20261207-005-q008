#!/usr/bin/env bash
# pq-20261207-005-008 范围化核对材料 · 端到端演示
# 对同一份证据包（同一批两件货）先后生成 internal / cs / merchant-shen / merchant-zhou
# 四个接收范围的可单独核对材料，并演示收件人核对、复核凭据跨范围重用判定与运营混同检查。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLI="node ${ROOT}/dist/src/scoped/cli.js"
FIX="${ROOT}/fixtures/scoped"
OUT="${ROOT}/scope-output"
EVIDENCE="${FIX}/evidence-package.json"
POLICY="${FIX}/scope-policy.json"

echo "== 0/9 编译 TypeScript =="
node "${ROOT}/node_modules/typescript/bin/tsc" -p "${ROOT}/tsconfig.json"

rm -rf "${OUT}"
mkdir -p "${OUT}"
cd "${ROOT}"

echo "== 1/9 生成凭据签名密钥 =="
$CLI keygen --out "${OUT}/secret.key" >/dev/null
echo "密钥已写入 ${OUT}/secret.key（演示用；生产由质检室密钥管理）"

echo "== 2/9 对同一件先后生成四个接收范围的材料 =="
for scope in internal cs merchant-shen merchant-zhou; do
  $CLI generate \
    --evidence "${EVIDENCE}" --policy "${POLICY}" --scope "${scope}" \
    --out "${OUT}/${scope}.package.json" \
    --record "${OUT}/${scope}.record.json" \
    --report "${OUT}/${scope}.report.md" > "${OUT}/${scope}.generate.json"
  node -e "const j=require('${OUT}/${scope}.generate.json');console.log('  '+j.scope+' -> '+j.packageId+' | 来源'+j.sources+' 件别'+j.items+' 证据'+j.evidenceRefs+' | 结论: '+j.conclusions.map(c=>c.conclusionId+'='+c.status+(c.blockedReason?'('+c.blockedReason+')':'')).join(', '));"
done

echo "== 3/9 收件人用派生位置核对引用可见文字（cs 包 E-01 / 任意位置 53,58） =="
$CLI verify --package "${OUT}/cs.package.json" --ref E-01 > "${OUT}/verify-e01.json"
node -e "const r=require('${OUT}/verify-e01.json');console.log('  E-01 ok='+r.ok+' 切片: '+r.actual);"
$CLI verify --package "${OUT}/cs.package.json" --source intake --start 53 --end 58 > "${OUT}/verify-span.json"
node -e "const r=require('${OUT}/verify-span.json');console.log('  位置 [53,58) 切片: '+r.text);"
$CLI verify --package "${OUT}/merchant-shen.package.json" --ref E-04 > "${OUT}/verify-e04-shen.json"
node -e "const r=require('${OUT}/verify-e04-shen.json');console.log('  merchant-shen E-04 ok='+r.ok+' 切片: '+r.actual);"

echo "== 4/9 收件人在自己的材料里查询（隐藏姓名/电话检索应为空） =="
$CLI query --package "${OUT}/cs.package.json" --query 和田玉 --limit 5 > "${OUT}/query-hetian.json"
node -e "const r=require('${OUT}/query-hetian.json');console.log('  和田玉 命中 '+r.hits.length+' 处: '+r.hits.map(h=>h.sourceId+'['+h.start+','+h.end+']').join(' '));"
$CLI query --package "${OUT}/cs.package.json" --query 沈玉珍 > "${OUT}/query-name.json"
node -e "const r=require('${OUT}/query-name.json');console.log('  沈玉珍 命中 '+r.hits.length+' 处（应为 0）');"
$CLI query --package "${OUT}/merchant-zhou.package.json" --query 3.26 > "${OUT}/query-zhou-weight.json"
node -e "const r=require('${OUT}/query-zhou-weight.json');console.log('  merchant-zhou 查 3.26 命中 '+r.hits.length+' 处（货件甲重量应已投影移除）');"

echo "== 5/9 授权人员内部溯源：E-06 来自哪个原片段与版本 =="
$CLI trace --record "${OUT}/cs.record.json" --ref E-06 > "${OUT}/trace-e06.json"
node -e "const r=require('${OUT}/trace-e06.json');console.log('  '+r.refId+' -> '+r.origin.sourceId+'@'+r.origin.version+' ['+r.origin.start+','+r.origin.end+']');console.log('  原文: '+r.origin.originalText);"
$CLI trace --record "${OUT}/cs.record.json" --alias 货件甲 > "${OUT}/trace-alias-shen.json"
node -e "const r=require('${OUT}/trace-alias-shen.json');console.log('  代称 '+r.alias+' -> 规范件别 '+r.canonicalItemId+'；证据 '+r.refs.map(x=>x.refId+(x.emitted?'(外发)':'(遮蔽)')).join(' '));"

echo "== 6/9 收件人提交复核，工具签发绑定包指纹的复核凭据 =="
$CLI review --package "${OUT}/cs.package.json" --reviews "${FIX}/review-cs.json" \
  --secret "${OUT}/secret.key" --out "${OUT}/credential-cs.json" > "${OUT}/review-cs.receipt.json"
$CLI review --package "${OUT}/merchant-shen.package.json" --reviews "${FIX}/review-merchant-shen.json" \
  --secret "${OUT}/secret.key" --out "${OUT}/credential-merchant-shen.json" > "${OUT}/review-shen.receipt.json"
node -e "const c=require('${OUT}/credential-cs.json');console.log('  cs 凭据 '+c.credentialId+' 绑定 '+c.bindings.length+' 条证据、'+c.decisions.length+' 条决定，签名 '+c.sig.slice(0,18)+'...');"

echo "== 7/9 跨范围重用判定 =="
$CLI credential-check --credential "${OUT}/credential-cs.json" --package "${OUT}/cs.package.json" \
  --record "${OUT}/cs.record.json" --secret "${OUT}/secret.key" > "${OUT}/check-cs-same.json"
node -e "const r=require('${OUT}/check-cs-same.json');console.log('  cs 凭据用于 cs 材料: '+r.verdict+'（适用 '+r.counts.applicable+'/'+r.counts.bindingsTotal+'）');"
$CLI credential-check --credential "${OUT}/credential-cs.json" --package "${OUT}/merchant-shen.package.json" \
  --record "${OUT}/merchant-shen.record.json" --secret "${OUT}/secret.key" > "${OUT}/check-cs-vs-shen.json"
node -e "const r=require('${OUT}/check-cs-vs-shen.json');console.log('  cs 凭据拿到 merchant-shen: '+r.verdict+'（适用 '+r.counts.applicable+'/'+r.counts.bindingsTotal+'；不适用: '+r.bindings.filter(b=>b.status==='not-applicable').map(b=>b.issuerRefId).join(',')+'）');"
$CLI credential-check --credential "${OUT}/credential-merchant-shen.json" --package "${OUT}/merchant-zhou.package.json" \
  --record "${OUT}/merchant-zhou.record.json" --secret "${OUT}/secret.key" > "${OUT}/check-shen-vs-zhou.json"
node -e "const r=require('${OUT}/check-shen-vs-zhou.json');console.log('  merchant-shen 凭据拿到 merchant-zhou: '+r.verdict+'（适用 '+r.counts.applicable+'/'+r.counts.bindingsTotal+'）');"
node -e "const fs=require('fs');const c=JSON.parse(fs.readFileSync('${OUT}/credential-cs.json','utf8'));c.bindings[0].fingerprint='0'.repeat(64);fs.writeFileSync('${OUT}/credential-tampered.json',JSON.stringify(c));"
$CLI credential-check --credential "${OUT}/credential-tampered.json" --package "${OUT}/cs.package.json" \
  --secret "${OUT}/secret.key" > "${OUT}/check-tampered.json"
node -e "const r=require('${OUT}/check-tampered.json');console.log('  篡改凭据: '+r.verdict+'（签名有效='+r.signatureValid+'）');"

echo "== 8/9 运营检查：四份新外发件是否把两个不同证据混成同一个 =="
$CLI ops-check --evidence "${EVIDENCE}" --out-dir "${OUT}" --strict > "${OUT}/ops-report.json"
node -e "const r=require('${OUT}/ops-report.json');console.log('  混同='+r.conflated+' 错误='+r.errorCount+' 警告='+r.warningCount);for(const d of r.distributions)console.log('   '+d.scopeId+': '+(d.ok?'干净':d.findings.map(f=>f.code).join(',')));"

echo "== 9/9 生成演示说明 =="
cat > "${OUT}/README.md" <<'EOF'
# 范围分发核对 · 演示产物

- `*.package.json`：各接收范围的可单独核对材料（外发，已遮蔽/投影）。
- `*.record.json`：内部分发记录（授权人员专用，含代称→规范件别、派生编号→原片段/版本映射，权限 600）。
- `*.report.md`：同一材料的可读核对版。
- `credential-*.json`：收件人复核凭据（HMAC 签名，绑定材料指纹与证据指纹）。
- `check-*.json`：凭据同范围/跨范围/篡改判定结果。
- `ops-report.json`：运营混同、泄漏与完整性检查报告。
- `verify-*.json` / `query-*.json` / `trace-*.json`：核对、查询与内部溯源的实际命令输出。

复跑：`npm run scope:demo`（或 `bash scripts/scoped-demo.sh`）。
EOF

echo
echo "演示完成。全部产物位于 ${OUT}/"
echo "入口：node dist/src/scoped/cli.js --help"
