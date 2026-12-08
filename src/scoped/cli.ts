import { parseArgs } from 'node:util';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeAtomic } from '../io/documents.js';
import {
  parseEvidencePackage, parseReviewRequest, readJsonFile, resolveScopePolicy
} from './model.js';
import type { EvidencePackage, ScopePolicy } from './model.js';
import { generateDistribution, type DerivedPackage, type DistributionRecord } from './generate.js';
import { queryPackage, verifyRef, verifySpan } from './verify.js';
import { checkCredentialReuse, issueCredential } from './credential.js';
import { opsCheckBatch } from './ops.js';

interface CliValues {
  evidence?: string; policy?: string; scope?: string; out?: string;
  record?: string[]; report?: string; package?: string; ref?: string; alias?: string;
  source?: string; start?: string; end?: string; query?: string; limit?: string;
  reviews?: string; secret?: string; credential?: string; conclusion?: string;
  'out-dir'?: string;
  strict?: boolean; help?: boolean;
}

const HELP = [
  '用法：node dist/src/scoped/cli.js <命令> [选项]',
  '',
  'generate         按范围策略生成可单独核对的派生材料与内部记录',
  '  --evidence <证据包.json> --scope <范围ID> --out <外发包.json>',
  '  [--policy <范围策略.json>（省略时用默认外发策略：全件、遮蔽全部识别类别）]',
  '  [--record <内部记录.json>] [--report <可读报告.md>]',
  'keygen           生成凭据 HMAC 密钥文件：--out <key.key>',
  'verify           用派生位置核对可见文字：--package <包.json> --ref E-01',
  '                 或 --package <包.json> --source <来源> --start <n> --end <n>',
  'query            在收件人自己的派生材料中检索：--package <包.json> --query <词> [--limit n]',
  'trace            授权内部定位原片段与版本：--record <记录.json> [--ref E-01|--alias 货件甲|--conclusion C-..]',
  'review           收件人提交复核并签发凭据：--package <包.json> --reviews <复核.json> --secret <密钥> --out <凭据.json>',
  'credential-check 跨范围重用判定：--credential <凭据.json> --package <目标范围包.json> --secret <密钥> [--record <目标记录.json>]',
  'ops-check        运营混同/泄漏/完整性检查：--evidence <证据包.json> (--record <记录.json> 可重复 | --out-dir <目录>) [--strict]',
  ''
].join('\n');

function parseCli(argv: string[]): { command: string; values: CliValues } | { help: true } {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    return { help: true };
  }
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      evidence: { type: 'string' }, policy: { type: 'string' }, scope: { type: 'string' },
      out: { type: 'string' }, record: { type: 'string', multiple: true }, report: { type: 'string' },
      package: { type: 'string' }, ref: { type: 'string' }, alias: { type: 'string' },
      source: { type: 'string' },
      start: { type: 'string' }, end: { type: 'string' }, query: { type: 'string' },
      limit: { type: 'string' }, reviews: { type: 'string' }, secret: { type: 'string' },
      credential: { type: 'string' }, conclusion: { type: 'string' },
      'out-dir': { type: 'string' },
      strict: { type: 'boolean' }, help: { type: 'boolean' }
    }
  });
  if (parsed.positionals.length !== 1) {
    throw new Error('请提供且只提供一个子命令，运行 --help 查看入口');
  }
  return { command: parsed.positionals[0], values: parsed.values as CliValues };
}

function needPath(value: string | undefined, flag: string): string {
  if (!value) throw new Error('缺少必需参数 ' + flag);
  return resolve(value);
}

async function loadEvidence(path: string): Promise<EvidencePackage> {
  return parseEvidencePackage(await readJsonFile(path));
}

async function loadPolicy(path: string, scopeId: string): Promise<ScopePolicy> {
  return resolveScopePolicy(await readJsonFile(path), scopeId);
}

function asPackage(raw: unknown, path: string): DerivedPackage {
  if (!raw || typeof raw !== 'object' || !('format' in raw) ||
    (raw as { format?: string }).format !== 'scoped-derived-material-1') {
    throw new Error('不是范围派生材料：' + path);
  }
  return raw as DerivedPackage;
}

function asRecord(raw: unknown, path: string): DistributionRecord {
  if (!raw || typeof raw !== 'object' || !('format' in raw) ||
    (raw as { format?: string }).format !== 'scoped-distribution-record-1') {
    throw new Error('不是内部分发记录：' + path);
  }
  return raw as DistributionRecord;
}

function renderMarkdown(pkg: DerivedPackage, record: DistributionRecord): string {
  const lines: string[] = [];
  lines.push('# 范围核对材料 · ' + pkg.scope.scopeId);
  lines.push('');
  lines.push('- 材料编号：`' + pkg.packageId + '`');
  lines.push('- 证据包：`' + pkg.evidencePackageId + '` / 件案 `' + pkg.caseId + '`');
  lines.push('- 接收范围：' + pkg.scope.scopeId + (pkg.scope.title ? '（' + pkg.scope.title + '）' : ''));
  lines.push('- 生成时间：' + pkg.generatedAt);
  lines.push('- 材料指纹：`' + (pkg.packageDigest ?? '') + '`');
  lines.push('');
  lines.push('## 件别（代称绑定）');
  lines.push('');
  for (const item of pkg.items) {
    const attrs = Object.entries(item.attributes)
      .map(([key, value]) => key + '=' + String(value)).join('，');
    lines.push('- **' + item.alias + '**（' + item.code + '）：' + (attrs || '无附加属性') +
      '；可核对位置 ' + item.evidenceRefs.join('、'));
  }
  lines.push('');
  for (const relation of pkg.relations) {
    lines.push('## 件别关系：' + relation.type);
    if (relation.note) lines.push(relation.note);
    for (const span of relation.aliasSpans) {
      lines.push('- `' + span.alias + '` 出现在 `' + span.sourceId + '` [' + span.start + ',' + span.end +
        ')，切片为 `' + span.text + '`');
    }
    lines.push('');
  }
  lines.push('## 结论与引用');
  lines.push('');
  for (const conclusion of pkg.conclusions) {
    if (conclusion.status === 'verifiable') {
      lines.push('- [' + conclusion.conclusionId + '] **可复核·' + (conclusion.verdict ?? '') + '**（' +
        conclusion.alias + '）：' + conclusion.statement);
      lines.push('  - 引用位置：' + (conclusion.evidence ?? []).join('、'));
    } else {
      lines.push('- [' + conclusion.conclusionId + '] **阻断·不下确定结论**（' + conclusion.alias + '）：' +
        conclusion.statement);
      lines.push('  - 原因：' + conclusion.blocked?.reasonCode + '；' + conclusion.blocked?.message);
    }
  }
  lines.push('');
  lines.push('## 证据位置（可用 verify 逐字核对）');
  lines.push('');
  for (const ref of pkg.evidence) {
    lines.push('- `' + ref.refId + '` @ `' + ref.sourceId + '` [' + ref.start + ',' + ref.end +
      ')：' + ref.quote.replace(/\n/gu, ' ⏎ '));
  }
  lines.push('');
  lines.push('> 内部溯源记录 `' + basename(record.recordId) + '` 仅限授权人员；收件人材料不含原识别值与原坐标。');
  return lines.join('\n') + '\n';
}

async function execute(command: string, values: CliValues): Promise<{ text: string; exitCode: number }> {
  switch (command) {
    case 'help':
      return { text: HELP, exitCode: 0 };

    case 'keygen': {
      const out = needPath(values.out, '--out');
      const key = randomBytes(32).toString('hex') + '\n';
      await writeAtomic(out, key, []);
      return { text: JSON.stringify({ ok: true, command: 'keygen', out, bytes: 32 }, null, 2) + '\n', exitCode: 0 };
    }

    case 'generate': {
      const evidencePath = needPath(values.evidence, '--evidence');
      const policyPath = values.policy ? resolve(values.policy) : undefined;
      const scopeId = values.scope?.trim();
      if (!scopeId) throw new Error('generate 需要 --scope <范围ID>');
      const outPath = needPath(values.out, '--out');
      const evidence = await loadEvidence(evidencePath);
      const policy: ScopePolicy = policyPath
        ? await loadPolicy(policyPath, scopeId)
        : { scopeId, itemAccess: 'all', revealClasses: [], aliasMerchantNames: true };
      const { pkg, record } = generateDistribution(evidence, policy);
      const recordPath = values.record?.length
        ? resolve(values.record[0])
        : outPath.endsWith('.package.json')
          ? outPath.replace(/\.package\.json$/u, '.record.json')
          : outPath + '.record.json';
      const sourceInputs = [evidencePath, policyPath].filter((path): path is string => path !== undefined);
      await writeAtomic(outPath, JSON.stringify(pkg, null, 2) + '\n', sourceInputs);
      await writeAtomic(recordPath, JSON.stringify(record, null, 2) + '\n', [...sourceInputs, outPath]);
      if (values.report) {
        const reportPath = resolve(values.report);
        await writeAtomic(reportPath, renderMarkdown(pkg, record), [...sourceInputs, outPath]);
      }
      return {
        text: JSON.stringify({
          ok: true, command: 'generate', scope: scopeId,
          packagePath: outPath, recordPath,
          packageId: pkg.packageId, packageDigest: pkg.packageDigest,
          sources: pkg.sources.length, items: pkg.items.length,
          evidenceRefs: pkg.evidence.length,
          conclusions: pkg.conclusions.map((c) => ({
            conclusionId: c.conclusionId, status: c.status,
            evidence: c.status === 'verifiable' ? (c.evidence ?? []) : null,
            blockedReason: c.blocked?.reasonCode ?? null
          })),
          leakScan: record.leakScan
        }, null, 2) + '\n',
        exitCode: 0
      };
    }

    case 'verify': {
      const packagePath = needPath(values.package, '--package');
      const pkg = asPackage(await readJsonFile(packagePath), packagePath);
      if (values.ref) {
        const result = verifyRef(pkg, values.ref);
        return { text: JSON.stringify(result, null, 2) + '\n', exitCode: result.ok ? 0 : 1 };
      }
      if (values.source && values.start !== undefined && values.end !== undefined) {
        const start = Number(values.start);
        const end = Number(values.end);
        const result = verifySpan(pkg, values.source, start, end);
        return { text: JSON.stringify(result, null, 2) + '\n', exitCode: 0 };
      }
      throw new Error('verify 需要 --ref E-01，或 --source/--start/--end 位置参数');
    }

    case 'query': {
      const packagePath = needPath(values.package, '--package');
      const pkg = asPackage(await readJsonFile(packagePath), packagePath);
      if (!values.query) throw new Error('query 需要 --query');
      const limit = values.limit ? Number(values.limit) : 10;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('--limit 须为 1..100 整数');
      const hits = queryPackage(pkg, values.query, limit);
      return { text: JSON.stringify({ ok: true, query: values.query, scope: pkg.scope.scopeId, hits }, null, 2) + '\n', exitCode: 0 };
    }

    case 'trace': {
      const recordPath = needPath(values.record?.[0], '--record');
      const record = asRecord(await readJsonFile(recordPath), recordPath);
      if (values.ref) {
        const ref = record.refMap[values.ref];
        if (!ref) throw new Error('记录中没有该派生编号：' + values.ref + '（记录含全部 E 编号及其去向）');
        return {
          text: JSON.stringify({
            ok: true, mode: 'ref-trace', authorized: true,
            scope: record.scope.scopeId, refId: values.ref,
            canonicalEvidenceId: ref.canonicalEvidenceId, itemId: ref.itemId, role: ref.role,
            fingerprint: ref.fingerprint, origin: ref.origin, emitted: ref.emitted,
            withheldReason: ref.withheldReason ?? null
          }, null, 2) + '\n', exitCode: 0
        };
      }
      if (values.alias) {
        const mapping = record.aliasMap[values.alias];
        if (!mapping) throw new Error('记录中没有代称：' + values.alias);
        const refs = Object.entries(record.refMap)
          .filter(([, ref]) => ref.itemId === mapping.canonicalItemId)
          .map(([refId, ref]) => ({ refId, emitted: ref.emitted, canonicalEvidenceId: ref.canonicalEvidenceId, origin: ref.origin }));
        const conclusions = Object.entries(record.conclusionMap)
          .filter(([, conclusion]) => conclusion.itemId === mapping.canonicalItemId)
          .map(([conclusionId, conclusion]) => ({ conclusionId, ...conclusion }));
        return {
          text: JSON.stringify({
            ok: true, mode: 'alias-trace', authorized: true,
            alias: values.alias, code: mapping.code, canonicalItemId: mapping.canonicalItemId,
            refs, conclusions
          }, null, 2) + '\n', exitCode: 0
        };
      }
      if (values.conclusion) {
        const conclusion = record.conclusionMap[values.conclusion];
        if (!conclusion) throw new Error('记录中没有该结论：' + values.conclusion);
        const refs = conclusion.refIds.map((refId) => ({
          refId, ...(record.refMap[refId] ?? {})
        }));
        return {
          text: JSON.stringify({
            ok: true, mode: 'conclusion-trace', authorized: true,
            scope: record.scope.scopeId, conclusionId: values.conclusion, ...conclusion, refs
          }, null, 2) + '\n', exitCode: 0
        };
      }
      return {
        text: JSON.stringify({
          ok: true, mode: 'index', authorized: true,
          recordId: record.recordId, evidencePackageId: record.evidencePackageId,
          derivedPackageId: record.derivedPackageId, derivedDigest: record.derivedDigest,
          aliasMap: record.aliasMap, conclusionMap: record.conclusionMap,
          refIds: Object.keys(record.refMap)
        }, null, 2) + '\n', exitCode: 0
      };
    }

    case 'review': {
      const packagePath = needPath(values.package, '--package');
      const reviewsPath = needPath(values.reviews, '--reviews');
      const secretPath = needPath(values.secret, '--secret');
      const outPath = needPath(values.out, '--out');
      const pkg = asPackage(await readJsonFile(packagePath), packagePath);
      const review = parseReviewRequest(await readJsonFile(reviewsPath));
      const secret = (await readFile(secretPath, 'utf8')).trim();
      const credential = issueCredential(pkg, review, secret);
      await writeAtomic(outPath, JSON.stringify(credential, null, 2) + '\n',
        [packagePath, reviewsPath, secretPath]);
      return {
        text: JSON.stringify({
          ok: true, command: 'review', credentialId: credential.credentialId,
          scope: credential.scopeId, out: outPath,
          reviewer: credential.reviewer,
          decisionCount: credential.decisions.length,
          bindingCount: credential.bindings.length,
          derivedDigest: credential.derivedDigest
        }, null, 2) + '\n', exitCode: 0
      };
    }

    case 'credential-check': {
      const credentialPath = needPath(values.credential, '--credential');
      const packagePath = needPath(values.package, '--package');
      const secretPath = needPath(values.secret, '--secret');
      const credential = await readJsonFile(credentialPath);
      const targetPkg = asPackage(await readJsonFile(packagePath), packagePath);
      const secret = (await readFile(secretPath, 'utf8')).trim();
      let targetRecord: DistributionRecord | undefined;
      if (values.record?.[0]) {
        targetRecord = asRecord(await readJsonFile(resolve(values.record[0])), values.record[0]);
      }
      const report = checkCredentialReuse(credential, targetPkg, secret, targetRecord);
      return { text: JSON.stringify(report, null, 2) + '\n', exitCode: 0 };
    }

    case 'ops-check': {
      const evidencePath = needPath(values.evidence, '--evidence');
      const evidence = await loadEvidence(evidencePath);
      const recordPaths: string[] = [...(values.record ?? [])].map((path) => resolve(path));
      if (values['out-dir']) {
        const dir = resolve(values['out-dir']);
        const entries = await readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isFile() && entry.name.endsWith('.record.json')) {
            recordPaths.push(join(dir, entry.name));
          }
        }
      }
      const uniquePaths = [...new Set(recordPaths)];
      if (uniquePaths.length === 0) {
        throw new Error('ops-check 需要 --record（可重复）或 --out-dir');
      }
      const distributions = [];
      for (const recordPath of uniquePaths) {
        const packagePath = recordPath.replace(/\.record\.json$/u, '.package.json');
        const record = asRecord(await readJsonFile(recordPath), recordPath);
        const pkg = asPackage(await readJsonFile(packagePath), packagePath);
        distributions.push({ pkg, record });
      }
      const report = opsCheckBatch(evidence, distributions);
      const exitCode = values.strict && (report.conflated || report.errorCount > 0) ? 1 : 0;
      return { text: JSON.stringify(report, null, 2) + '\n', exitCode };
    }

    default:
      throw new Error('未知子命令：' + command + '，运行 --help 查看入口');
  }
}

export async function runCli(argv: string[], print: (value: string) => void = (value) => process.stdout.write(value)): Promise<number> {
  const parsed = parseCli(argv);
  if ('help' in parsed) {
    print(HELP);
    return 0;
  }
  const result = await execute(parsed.command, parsed.values);
  print(result.text);
  return result.exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2)).then((code) => {
    if (code !== 0) process.exitCode = code;
  }).catch((error: unknown) => {
    process.stderr.write((error instanceof Error ? error.message : '范围核对工具执行失败') + '\n');
    process.exitCode = 1;
  });
}
