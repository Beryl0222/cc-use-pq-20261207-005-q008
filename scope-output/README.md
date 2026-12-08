# 范围分发核对 · 演示产物

- `*.package.json`：各接收范围的可单独核对材料（外发，已遮蔽/投影）。
- `*.record.json`：内部分发记录（授权人员专用，含代称→规范件别、派生编号→原片段/版本映射，权限 600）。
- `*.report.md`：同一材料的可读核对版。
- `credential-*.json`：收件人复核凭据（HMAC 签名，绑定材料指纹与证据指纹）。
- `check-*.json`：凭据同范围/跨范围/篡改判定结果。
- `ops-report.json`：运营混同、泄漏与完整性检查报告。
- `verify-*.json` / `query-*.json` / `trace-*.json`：核对、查询与内部溯源的实际命令输出。

复跑：`npm run scope:demo`（或 `bash scripts/scoped-demo.sh`）。
