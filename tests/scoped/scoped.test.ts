import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseEvidencePackage, parseReviewRequest, resolveScopePolicy
} from '../../src/scoped/model.js';
import type { EvidencePackage, ScopePolicy } from '../../src/scoped/model.js';
import { generateDistribution, verifyPackageDigest } from '../../src/scoped/generate.js';
import { queryPackage, verifyRef } from '../../src/scoped/verify.js';
import { checkCredentialReuse, issueCredential } from '../../src/scoped/credential.js';
import { opsCheckBatch, opsCheckOne } from '../../src/scoped/ops.js';

const fixtureDir = resolve(process.cwd(), 'fixtures/scoped');
const evidence: EvidencePackage = parseEvidencePackage(
  JSON.parse(readFileSync(join(fixtureDir, 'evidence-package.json'), 'utf8'))
);
const policyDoc = JSON.parse(readFileSync(join(fixtureDir, 'scope-policy.json'), 'utf8')) as {
  scopes: ScopePolicy[];
};
const reviewCs = parseReviewRequest(JSON.parse(readFileSync(join(fixtureDir, 'review-cs.json'), 'utf8')));
const reviewShen = parseReviewRequest(JSON.parse(readFileSync(join(fixtureDir, 'review-merchant-shen.json'), 'utf8')));
const SECRET = 'unit-test-hmac-secret-0123456789';
const NOW = new Date('2026-12-08T03:00:00.000Z');

function policy(scopeId: string): ScopePolicy {
  return resolveScopePolicy(policyDoc, scopeId);
}
function generate(scopeId: string) {
  return generateDistribution(evidence, policy(scopeId), NOW);
}

const HIDDEN_VALUES = [
  '沈玉珍', '周明远', '林慧', '赵启铭',
  '13802617049', '13911772260',
  'NGTC-20261207-0058', 'NGTC-20261207-0059', 'shen_yuzhen'
];

test('证据包坐标与同段两件关系可被加载校验', () => {
  assert.equal(evidence.sources.length, 5);
  assert.equal(evidence.items.length, 2);
  assert.equal(evidence.evidence.length, 7);
  const pair = evidence.relations?.find((r) => r.relationId === 'REL-INTAKE-PAIR');
  assert.ok(pair);
  assert.deepEqual(pair!.itemIds, ['ITEM-SHEN-RING', 'ITEM-ZHOU-NECKLACE']);
});

test('cs 范围：全部识别值被遮蔽，姓名区分转为稳定代称且位置可核对', () => {
  const { pkg, record } = generate('cs');
  const raw = JSON.stringify(pkg);
  for (const value of HIDDEN_VALUES) {
    assert.ok(!raw.includes(value), 'cs 外发包残留隐藏值：' + value);
  }
  assert.ok(raw.includes('【货件甲】'));
  assert.ok(raw.includes('【货件乙】'));

  // 关系里的代称位置切片必须正好是代称令牌。
  let aliasSpanCount = 0;
  for (const relation of pkg.relations) {
    for (const span of relation.aliasSpans) {
      aliasSpanCount += 1;
      const source = pkg.sources.find((s) => s.sourceId === span.sourceId);
      assert.ok(source);
      assert.equal(source!.text.slice(span.start, span.end), span.text);
      assert.equal(span.text, '【' + span.alias + '】');
    }
  }
  assert.ok(aliasSpanCount >= 6, '应保留同段两件的多个代称位置');

  const verified = verifyRef(pkg, 'E-01');
  assert.equal(verified.ok, true, verified.reason ?? '');
  assert.match(verified.actual, /^【货件甲】的金镶玉戒指/);
  assert.equal(verifyPackageDigest(pkg).ok, true);

  // 检索只能命中派生可见文本；用隐藏身份值检索必须为空。
  assert.ok(queryPackage(pkg, '和田玉').length >= 3);
  assert.equal(queryPackage(pkg, '沈玉珍').length, 0);
  assert.equal(queryPackage(pkg, '周明远').length, 0);
  assert.equal(queryPackage(pkg, '13802617049').length, 0);
  assert.equal(queryPackage(pkg, 'NGTC-20261207-0058').length, 0);

  const byId = new Map(pkg.conclusions.map((c) => [c.conclusionId, c]));
  assert.deepEqual(byId.get('C-SHEN-MAT')!.evidence, ['E-01', 'E-03', 'E-04']);
  assert.deepEqual(byId.get('C-ZHOU-MAT')!.evidence, ['E-02', 'E-05']);

  // 唯一鉴定依据被隐藏：blocked，且没有确定结论与空引用。
  const link58 = byId.get('C-LINK-58')!;
  assert.equal(link58.status, 'blocked');
  assert.equal(link58.blocked?.reasonCode, 'sole-basis-hidden');
  assert.equal(link58.verdict, undefined);
  assert.equal(link58.evidence, undefined);
  const link59 = byId.get('C-LINK-59')!;
  assert.equal(link59.status, 'blocked');
  assert.equal(link59.blocked?.withheldCount, 1);

  // 另有独立授权证据：混合结论仍可在该范围复核，只带可见引用。
  const match = byId.get('C-SHEN-CERT-MATCH')!;
  assert.equal(match.status, 'verifiable');
  assert.deepEqual(match.evidence, ['E-03', 'E-04']);
  assert.ok(!match.statement.includes('NGTC'));
  assert.ok(match.statement.includes('【证书编号】'));

  // 内部记录仍可定位被遮蔽证据的原片段与版本。
  const traced = record.refMap['E-06'];
  assert.equal(traced.emitted, false);
  assert.equal(traced.origin.sourceId, 'recon-note');
  assert.equal(traced.origin.version, 'recon-v1');
  assert.ok(traced.origin.originalText.includes('沈玉珍'));
  assert.equal(record.aliasMap['货件甲'].canonicalItemId, 'ITEM-SHEN-RING');
});

test('merchant-shen 范围：只投影货件甲，对方件别的文字/数字/编号全部不可见', () => {
  const { pkg } = generate('merchant-shen');
  const raw = JSON.stringify(pkg);
  for (const value of ['沈玉珍', '周明远', '13802617049', '13911772260',
    'NGTC-20261207-0058', 'NGTC-20261207-0059', 'shen_yuzhen', '7.80', '货件乙',
    'E-02', 'E-05', 'C-ZHOU']) {
    assert.ok(!raw.includes(value), 'merchant-shen 不应包含：' + value);
  }
  assert.deepEqual(pkg.sources.map((s) => s.sourceId), ['intake', 'listing-shen', 'cert-58', 'recon-note']);
  assert.deepEqual(pkg.evidence.map((r) => r.refId), ['E-01', 'E-03', 'E-04']);
  assert.equal(pkg.items.length, 1);
  assert.equal(pkg.items[0].alias, '货件甲');
  assert.equal(pkg.relations.length, 0, '单一件别投影不应保留两件关系');
  const byId = new Map(pkg.conclusions.map((c) => [c.conclusionId, c]));
  assert.equal(byId.get('C-SHEN-MAT')!.status, 'verifiable');
  assert.equal(byId.get('C-LINK-58')!.status, 'blocked');
  assert.equal(byId.get('C-ZHOU-MAT'), undefined);
  assert.equal(verifyRef(pkg, 'E-04').ok, true);
  assert.equal(queryPackage(pkg, '7.80').length, 0);
});

test('merchant-zhou 范围：对称地只保留货件乙', () => {
  const { pkg } = generate('merchant-zhou');
  const raw = JSON.stringify(pkg);
  for (const value of ['周明远', '沈玉珍', '13911772260', '13802617049',
    'NGTC-20261207-0059', 'NGTC-20261207-0058', '3.26', '货件甲', 'E-01', 'E-03', 'E-04']) {
    assert.ok(!raw.includes(value), 'merchant-zhou 不应包含：' + value);
  }
  assert.deepEqual(pkg.sources.map((s) => s.sourceId), ['intake', 'cert-59', 'recon-note']);
  assert.deepEqual(pkg.evidence.map((r) => r.refId), ['E-02', 'E-05']);
  assert.equal(pkg.items[0].alias, '货件乙');
  assert.equal(verifyRef(pkg, 'E-02').ok, true);
});

test('internal 授权范围：原文与全部结论可见，记录提供完整溯源', () => {
  const { pkg, record } = generate('internal');
  const raw = JSON.stringify(pkg);
  for (const value of HIDDEN_VALUES) assert.ok(raw.includes(value), 'internal 应保留原文识别值：' + value);
  assert.equal(pkg.evidence.length, 7);
  assert.ok(pkg.conclusions.every((c) => c.status === 'verifiable'));
  assert.equal(verifyRef(pkg, 'E-06').ok, true);
  assert.equal(record.scope.revealClasses.length, 5);
  assert.equal(record.leakScan.status, 'clean');
});

test('复核凭据：同范围适用，跨范围按证据指纹逐条判定，篡改即失效', () => {
  const cs = generate('cs');
  const shen = generate('merchant-shen');
  const zhou = generate('merchant-zhou');

  const csCredential = issueCredential(cs.pkg, reviewCs, SECRET, NOW);
  assert.ok(csCredential.sig?.startsWith('hmac-sha256:'));
  const same = checkCredentialReuse(csCredential, cs.pkg, SECRET, cs.record);
  assert.equal(same.verdict, 'applicable');
  assert.equal(same.signatureValid, true);
  assert.equal(same.counts.applicable, 5);

  const reusedOnShen = checkCredentialReuse(csCredential, shen.pkg, SECRET, shen.record);
  assert.equal(reusedOnShen.verdict, 'partial');
  assert.equal(reusedOnShen.scopeMatch, false);
  assert.deepEqual(reusedOnShen.counts, { bindingsTotal: 5, applicable: 3, notApplicable: 2 });
  const e02 = reusedOnShen.bindings.find((b) => b.issuerRefId === 'E-02')!;
  assert.equal(e02.status, 'not-applicable');
  assert.ok(e02.reason?.includes('目标范围'));
  const e01 = reusedOnShen.bindings.find((b) => b.issuerRefId === 'E-01')!;
  assert.equal(e01.status, 'applicable');
  assert.equal(e01.targetRefId, 'E-01');
  const zhouConclusions = reusedOnShen.conclusions.filter((c) => c.targetStatus === 'absent');
  assert.equal(zhouConclusions.length, 2);

  const shenCredential = issueCredential(shen.pkg, reviewShen, SECRET, NOW);
  const reuseShenToZhou = checkCredentialReuse(shenCredential, zhou.pkg, SECRET, zhou.record);
  assert.equal(reuseShenToZhou.verdict, 'not-applicable');
  assert.equal(reuseShenToZhou.counts.applicable, 0);

  const tampered = structuredClone(csCredential);
  tampered.bindings[0].fingerprint = '0'.repeat(64);
  const tamperReport = checkCredentialReuse(tampered, cs.pkg, SECRET, cs.record);
  assert.equal(tamperReport.verdict, 'invalid');
  assert.equal(tamperReport.signatureValid, false);

  assert.throws(
    () => issueCredential(cs.pkg, {
      ...reviewCs,
      decisions: [{ conclusionId: 'C-LINK-58', outcome: 'confirm', reason: '试图确认被阻断结论', evidence: [] }]
    }, SECRET, NOW),
    /blocked/
  );
  assert.throws(
    () => issueCredential(cs.pkg, {
      ...reviewCs,
      decisions: [{ conclusionId: 'C-SHEN-MAT', outcome: 'confirm', reason: '引用不存在', evidence: ['E-99'] }]
    }, SECRET, NOW),
    /不存在的证据/
  );
});

test('运营检查：四份正常外发件无混同；错误合并 E-02 到货件甲会被 CONFLATION 抓到', () => {
  const distributions = ['cs', 'merchant-shen', 'merchant-zhou', 'internal'].map((scopeId) => generate(scopeId));
  const report = opsCheckBatch(evidence, distributions);
  assert.equal(report.conflated, false);
  assert.equal(report.errorCount, 0, JSON.stringify(report.findings, null, 1));

  const cs = distributions[0];
  const mutated = structuredClone(cs.pkg);
  mutated.items[0].evidenceRefs.push('E-02'); // 把货件乙的证据挂到货件甲
  const check = opsCheckOne(evidence, { pkg: mutated, record: cs.record });
  assert.ok(check.findings.some((f) => f.code === 'CONFLATION_ITEM_MERGED'));
  const conflation = check.findings.find((f) => f.code === 'CONFLATION_ITEM_MERGED')!;
  assert.deepEqual(conflation.detail?.canonicalItemIds, ['ITEM-SHEN-RING', 'ITEM-ZHOU-NECKLACE']);
});

test('CLI 入口：生成、核对、查询、运营检查可在临时目录端到端运行', () => {
  const cliPath = fileURLToPath(new URL('../../src/scoped/cli.js', import.meta.url));
  const work = mkdtempSync(join(tmpdir(), 'scoped-cli-'));
  const keyPath = join(work, 'secret.key');
  const pkgPath = join(work, 'cs.package.json');
  const recordPath = join(work, 'cs.record.json');
  const evidencePath = join(fixtureDir, 'evidence-package.json');
  const policyPath = join(fixtureDir, 'scope-policy.json');

  execFileSync(process.execPath, [cliPath, 'keygen', '--out', keyPath], { encoding: 'utf8' });
  const genOut = execFileSync(process.execPath, [cliPath, 'generate',
    '--evidence', evidencePath, '--policy', policyPath, '--scope', 'cs',
    '--out', pkgPath, '--record', recordPath], { encoding: 'utf8' });
  assert.match(genOut, /"ok": true/);

  // 省略 --policy 时使用内置默认外发策略，也应能生成干净材料。
  const defaultPkgPath = join(work, 'cs-default.package.json');
  const defaultRecordPath = join(work, 'cs-default.record.json');
  const defaultGen = execFileSync(process.execPath, [cliPath, 'generate',
    '--evidence', evidencePath, '--scope', 'cs',
    '--out', defaultPkgPath, '--record', defaultRecordPath], { encoding: 'utf8' });
  assert.match(defaultGen, /"ok": true/);
  const defaultPkg = JSON.parse(readFileSync(defaultPkgPath, 'utf8')) as {
    conclusions: Array<{ conclusionId: string; status: string }>;
  };
  assert.equal(defaultPkg.conclusions.find((c) => c.conclusionId === 'C-LINK-58')?.status, 'blocked');

  const verifyOut = execFileSync(process.execPath, [cliPath, 'verify', '--package', pkgPath, '--ref', 'E-03'], { encoding: 'utf8' });
  const verified = JSON.parse(verifyOut) as { ok: boolean };
  assert.equal(verified.ok, true);

  const queryOut = execFileSync(process.execPath, [cliPath, 'query', '--package', pkgPath, '--query', '翡翠'], { encoding: 'utf8' });
  assert.ok((JSON.parse(queryOut) as { hits: unknown[] }).hits.length >= 1);

  const opsOut = execFileSync(process.execPath, [cliPath, 'ops-check', '--evidence', evidencePath, '--out-dir', work], { encoding: 'utf8' });
  const ops = JSON.parse(opsOut) as { conflated: boolean; errorCount: number };
  assert.equal(ops.conflated, false);
  assert.equal(ops.errorCount, 0);

  writeFileSync(join(work, 'review.json'), JSON.stringify(reviewCs));
  const credPath = join(work, 'cred.json');
  execFileSync(process.execPath, [cliPath, 'review', '--package', pkgPath, '--reviews', join(work, 'review.json'),
    '--secret', keyPath, '--out', credPath], { encoding: 'utf8' });
  const checkOut = execFileSync(process.execPath, [cliPath, 'credential-check',
    '--credential', credPath, '--package', pkgPath, '--record', recordPath, '--secret', keyPath], { encoding: 'utf8' });
  assert.equal((JSON.parse(checkOut) as { verdict: string }).verdict, 'applicable');

  assert.throws(() => execFileSync(process.execPath, [cliPath, 'verify', '--package', pkgPath, '--ref', 'E-99'], {
    encoding: 'utf8'
  }), /exit code 1|Command failed/);
});
