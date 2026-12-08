import type { EvidencePackage, ScopePolicy } from './model.js';
import { scanLeaks } from './redact.js';
import { verifyPackageDigest, type DerivedPackage, type DistributionRecord } from './generate.js';
import { evidenceFingerprint } from './generate.js';

export type FindingSeverity = 'error' | 'warning';

export interface OpsFinding {
  code: string;
  severity: FindingSeverity;
  scopeId: string;
  message: string;
  detail?: Record<string, unknown>;
}

export interface DistributionCheck {
  scopeId: string;
  packageId: string;
  recordId: string;
  ok: boolean;
  findings: OpsFinding[];
}

export interface OpsReport {
  format: 'scoped-ops-report-1';
  checkedAt: string;
  evidencePackageId: string;
  distributions: DistributionCheck[];
  findings: OpsFinding[];
  errorCount: number;
  warningCount: number;
  conflated: boolean;
}

export interface DistributionInput {
  pkg: DerivedPackage;
  record: DistributionRecord;
}

function policyFromRecord(record: DistributionRecord): ScopePolicy {
  return {
    scopeId: record.scope.scopeId,
    itemAccess: record.scope.itemAccess,
    revealClasses: record.scope.revealClasses,
    aliasMerchantNames: record.scope.aliasMerchantNames
  };
}

/** 检查单份新外发件：指纹完整性、引用坐标、泄漏，以及是否把两个规范件别混成一个。 */
export function opsCheckOne(evidence: EvidencePackage, input: DistributionInput): DistributionCheck {
  const { pkg, record } = input;
  const scopeId = pkg.scope.scopeId;
  const findings: OpsFinding[] = [];
  const push = (code: string, severity: FindingSeverity, message: string, detail?: Record<string, unknown>) => {
    findings.push({ code, severity, scopeId, message, detail });
  };

  if (record.scope.scopeId !== scopeId) {
    push('SCOPE_MISMATCH', 'error', '记录与外发包的范围标识不一致', {
      recordScope: record.scope.scopeId, packageScope: scopeId
    });
  }
  if (record.evidencePackageId !== evidence.packageId) {
    push('EVIDENCE_PACKAGE_MISMATCH', 'error', '分发记录绑定的证据包与受检证据包不同', {
      recordEvidencePackage: record.evidencePackageId, evidencePackage: evidence.packageId
    });
  }
  const digest = verifyPackageDigest(pkg);
  if (!digest.ok) {
    push('PACKAGE_DIGEST_MISMATCH', 'error', '外发材料指纹与内容不一致（文件可能被改动）', {
      expected: digest.expected, actual: digest.actual
    });
  }
  if (record.derivedDigest !== pkg.packageDigest) {
    push('RECORD_DIGEST_MISMATCH', 'error', '内部分发记录的材料指纹与外发包不一致', {
      recordDigest: record.derivedDigest, packageDigest: pkg.packageDigest
    });
  }

  const sourceById = new Map(evidence.sources.map((source) => [source.sourceId, source]));
  const evidenceById = new Map(evidence.evidence.map((entry) => [entry.evidenceId, entry]));

  // 引用编号、指纹与派生坐标逐项核对。
  for (const ref of pkg.evidence) {
    const recRef = record.refMap[ref.refId];
    if (!recRef) {
      push('REF_NOT_IN_RECORD', 'error', '外发证据编号缺少内部分发映射：' + ref.refId, { refId: ref.refId });
      continue;
    }
    if (recRef.fingerprint !== ref.fingerprint) {
      push('REF_FINGERPRINT_MISMATCH', 'error', '证据指纹与内部记录不一致：' + ref.refId, { refId: ref.refId });
    }
    const canonical = evidenceById.get(recRef.canonicalEvidenceId);
    if (canonical) {
      const version = sourceById.get(canonical.sourceId)?.version ?? '';
      const expectedFp = evidenceFingerprint(canonical, version);
      if (expectedFp !== ref.fingerprint) {
        push('REF_FINGERPRINT_NOT_CANONICAL', 'error', '证据指纹不能由原片段坐标与版本复算：' + ref.refId, {
          refId: ref.refId, canonicalEvidenceId: canonical.evidenceId
        });
      }
      const source = sourceById.get(canonical.sourceId);
      if (source && source.text.slice(canonical.start, canonical.end) !== canonical.quote) {
        push('CANONICAL_SPAN_INVALID', 'error', '证据包自身坐标切片不一致：' + canonical.evidenceId);
      }
      if (recRef.origin.start !== canonical.start || recRef.origin.end !== canonical.end ||
        recRef.origin.sourceId !== canonical.sourceId) {
        push('RECORD_ORIGIN_MISMATCH', 'error', '内部记录的原位置与证据包不一致：' + ref.refId);
      }
    }
    const derivedSource = pkg.sources.find((source) => source.sourceId === ref.sourceId);
    if (!derivedSource) {
      push('REF_SOURCE_MISSING', 'error', '证据 ' + ref.refId + ' 的来源不在外发包中');
    } else if (derivedSource.text.slice(ref.start, ref.end) !== ref.quote) {
      push('REF_POSITION_QUOTE_MISMATCH', 'error', '派生位置切片与引用文字不一致：' + ref.refId, { refId: ref.refId });
    }
  }

  // 结论引用不变量：可复核结论必须有非空且存在的引用；blocked 结论不得带确定结论与引用。
  const pkgRefIds = new Set(pkg.evidence.map((ref) => ref.refId));
  for (const conclusion of pkg.conclusions) {
    if (conclusion.status === 'verifiable') {
      if (!conclusion.evidence || conclusion.evidence.length === 0) {
        push('VERIFIABLE_WITHOUT_REFS', 'error', '可复核结论没有可用引用：' + conclusion.conclusionId);
      }
      for (const refId of conclusion.evidence ?? []) {
        if (!pkgRefIds.has(refId)) {
          push('CONCLUSION_REF_MISSING', 'error', '结论 ' + conclusion.conclusionId + ' 引用了包内不存在的 ' + refId);
        }
      }
    } else if (conclusion.status === 'blocked') {
      if (conclusion.verdict || (conclusion.evidence && conclusion.evidence.length > 0)) {
        push('BLOCKED_CONCLUSION_HAS_CITATION', 'error',
          '被遮蔽而阻断的结论仍携带确定结论或空引用：' + conclusion.conclusionId);
      }
      if (!conclusion.blocked) {
        push('BLOCKED_WITHOUT_REASON', 'warning', '阻断结论缺少 blocked 原因：' + conclusion.conclusionId);
      }
    }
  }

  // 核心：逐外发件别回溯规范件别集合，识别“两个原本不同的证据被混成同一个”。
  for (const item of pkg.items) {
    const aliasEntry = record.aliasMap[item.alias];
    if (!aliasEntry) {
      push('ALIAS_NOT_IN_RECORD', 'error', '外发代称缺少内部映射：' + item.alias, { alias: item.alias });
      continue;
    }
    if (aliasEntry.code !== item.code) {
      push('ALIAS_CODE_MISMATCH', 'error', '代称 ' + item.alias + ' 的外发编号与记录不一致', {
        packageCode: item.code, recordCode: aliasEntry.code
      });
    }
    const canonicalItemIds = new Set<string>([aliasEntry.canonicalItemId]);
    const tracedRefs = new Map<string, { refId: string; canonicalEvidenceId: string; itemId: string }>();
    const collectRef = (refId: string) => {
      const recRef = record.refMap[refId];
      if (!recRef) return;
      tracedRefs.set(refId + ':' + recRef.canonicalEvidenceId, {
        refId, canonicalEvidenceId: recRef.canonicalEvidenceId, itemId: recRef.itemId
      });
      canonicalItemIds.add(recRef.itemId);
    };
    item.evidenceRefs.forEach(collectRef);
    for (const conclusion of pkg.conclusions.filter((c) => c.itemCode === item.code)) {
      const conclusionMap = record.conclusionMap[conclusion.conclusionId];
      if (conclusionMap) canonicalItemIds.add(conclusionMap.itemId);
      (conclusion.evidence ?? []).forEach(collectRef);
    }
    if (canonicalItemIds.size > 1) {
      push('CONFLATION_ITEM_MERGED', 'error',
        '外发件别 ' + item.alias + '（' + item.code + '）把多个原本不同的规范件别混为同一个', {
          alias: item.alias, code: item.code,
          canonicalItemIds: [...canonicalItemIds],
          tracedRefs: [...tracedRefs.values()]
        });
    }
  }

  // 同一个外发编号不得在记录里映射到两个规范件别（记录结构上不会，留作纵深校验）。
  for (const [refId, recRef] of Object.entries(record.refMap)) {
    const pkgRef = pkg.evidence.find((ref) => ref.refId === refId);
    if (pkgRef && pkgRef.itemCode) {
      const item = pkg.items.find((candidate) => candidate.code === pkgRef.itemCode);
      const mappedCanonical = item ? record.aliasMap[item.alias]?.canonicalItemId : undefined;
      if (mappedCanonical && mappedCanonical !== recRef.itemId) {
        push('REF_ITEM_BINDING_CONFLICT', 'error', '证据 ' + refId + ' 绑定的件别与其外发件别不一致', {
          refId, refItem: recRef.itemId, outwardItem: mappedCanonical
        });
      }
    }
  }

  // 泄漏复查（非全揭示范围必须干净）。
  const leaks = scanLeaks(pkg, evidence, policyFromRecord(record));
  for (const leak of leaks) {
    push('LEAK_IDENTITY_NOT_MASKED', 'error',
      '外发材料仍含未获范围揭示的识别信息：' + leak.identityClass + ' @ ' + leak.path, {
        path: leak.path, identityId: leak.identityId, value: leak.value
      });
  }

  return {
    scopeId, packageId: pkg.packageId, recordId: record.recordId,
    ok: findings.every((finding) => finding.severity !== 'error'),
    findings
  };
}

/** 批量运营检查：除单份检查外，还核对同一规范件别在多个新外发件中的代称是否漂移。 */
export function opsCheckBatch(evidence: EvidencePackage, distributions: DistributionInput[]): OpsReport {
  const distributionsCheck = distributions.map((input) => opsCheckOne(evidence, input));
  const findings = distributionsCheck.flatMap((check) => check.findings);

  const aliasOwnership = new Map<string, Map<string, string>>();
  for (const { record } of distributions) {
    for (const [alias, mapping] of Object.entries(record.aliasMap)) {
      let byAlias = aliasOwnership.get(alias);
      if (!byAlias) {
        byAlias = new Map<string, string>();
        aliasOwnership.set(alias, byAlias);
      }
      const previous = byAlias.get(record.scope.scopeId);
      if (previous && previous !== mapping.canonicalItemId) {
        findings.push({
          code: 'CROSS_PACKAGE_ALIAS_COLLISION', severity: 'error', scopeId: record.scope.scopeId,
          message: '同一代称 ' + alias + ' 在不同外发件中指向不同规范件别，存在混同风险',
          detail: { alias, canonicalItemIds: [previous, mapping.canonicalItemId] }
        });
      }
      byAlias.set(record.scope.scopeId, mapping.canonicalItemId);
    }
  }
  const canonicalAlias = new Map<string, Map<string, string>>();
  for (const { record } of distributions) {
    for (const [alias, mapping] of Object.entries(record.aliasMap)) {
      let byItem = canonicalAlias.get(mapping.canonicalItemId);
      if (!byItem) {
        byItem = new Map<string, string>();
        canonicalAlias.set(mapping.canonicalItemId, byItem);
      }
      const previousAlias = byItem.get(record.scope.scopeId);
      if (previousAlias && previousAlias !== alias) {
        findings.push({
          code: 'ALIAS_DRIFT', severity: 'warning', scopeId: record.scope.scopeId,
          message: '同一规范件别在不同范围材料中使用了不同代称',
          detail: { canonicalItemId: mapping.canonicalItemId, aliases: [previousAlias, alias] }
        });
      }
      byItem.set(record.scope.scopeId, alias);
    }
  }

  const errorCount = findings.filter((finding) => finding.severity === 'error').length;
  const warningCount = findings.filter((finding) => finding.severity === 'warning').length;
  return {
    format: 'scoped-ops-report-1',
    checkedAt: new Date().toISOString(),
    evidencePackageId: evidence.packageId,
    distributions: distributionsCheck,
    findings,
    errorCount,
    warningCount,
    conflated: findings.some((finding) =>
      finding.code === 'CONFLATION_ITEM_MERGED' || finding.code === 'CROSS_PACKAGE_ALIAS_COLLISION')
  };
}
