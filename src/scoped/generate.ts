import { randomUUID } from 'node:crypto';
import type {
  EvidenceEntry, EvidencePackage, IdentityClass, ItemAttributes, ScopePolicy
} from './model.js';
import {
  DERIVED_FORMAT, RECORD_FORMAT, digestObject, sha256Hex
} from './model.js';
import {
  applyEdits, buildSourceEdits, collectOccurrences, redactStandalone, scanLeaks,
  type EditedText, type TextEdit
} from './redact.js';

const ALIAS_STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];

export interface DerivedSource {
  sourceId: string;
  version: string;
  title?: string;
  text: string;
}

export interface DerivedItem {
  code: string;
  alias: string;
  attributes: ItemAttributes;
  evidenceRefs: string[];
}

export interface AliasSpan {
  alias: string;
  code: string;
  sourceId: string;
  start: number;
  end: number;
  text: string;
}

export interface DerivedRelation {
  relationId: string;
  type: string;
  sourceId: string;
  items: Array<{ code: string; alias: string }>;
  aliasSpans: AliasSpan[];
  note?: string;
}

export interface DerivedEvidence {
  refId: string;
  sourceId: string;
  start: number;
  end: number;
  quote: string;
  role: EvidenceEntry['role'];
  itemCode: string;
  fingerprint: string;
}

export interface BlockedInfo {
  reasonCode: 'sole-basis-hidden' | 'all-bases-unavailable';
  message: string;
  withheldCount: number;
}

export interface DerivedConclusion {
  conclusionId: string;
  itemCode: string;
  alias: string;
  kind: string;
  statement: string;
  status: 'verifiable' | 'blocked';
  verdict?: string;
  evidence?: string[];
  blocked?: BlockedInfo;
}

export interface DerivedPackage {
  format: typeof DERIVED_FORMAT;
  packageId: string;
  generatedAt: string;
  evidencePackageId: string;
  caseId: string;
  title?: string;
  coordinateUnit: string;
  verificationHint: string;
  scope: { scopeId: string; title?: string; audience?: string };
  sources: DerivedSource[];
  items: DerivedItem[];
  relations: DerivedRelation[];
  evidence: DerivedEvidence[];
  conclusions: DerivedConclusion[];
  packageDigest?: string;
}

export interface RecordRef {
  emitted: boolean;
  refId?: string;
  canonicalEvidenceId: string;
  itemId: string;
  role: string;
  fingerprint: string;
  origin: { sourceId: string; version: string; start: number; end: number; originalText: string };
  withheldReason?: string;
}

export interface DistributionRecord {
  format: typeof RECORD_FORMAT;
  recordId: string;
  createdAt: string;
  evidencePackageId: string;
  evidenceDigest: string;
  scope: {
    scopeId: string;
    title?: string;
    audience?: string;
    itemAccess: ScopePolicy['itemAccess'];
    revealClasses: IdentityClass[];
    aliasMerchantNames: boolean;
  };
  derivedPackageId: string;
  derivedDigest: string;
  aliasMap: Record<string, { code: string; canonicalItemId: string }>;
  refMap: Record<string, RecordRef>;
  fingerprintIndex: Record<string, { canonicalEvidenceId: string; emitted: boolean; refId?: string }>;
  conclusionMap: Record<string, { itemId: string; outwardStatus: string; refIds: string[] }>;
  redactions: Array<{
    sourceId: string; kind: TextEdit['kind'];
    origStart: number; origEnd: number; outStart?: number; outEnd?: number;
    replacement: string; identityId?: string; identityClass?: IdentityClass; itemId?: string;
  }>;
  leakScan: { status: 'clean'; findings: number };
}

interface SourceBuild {
  sourceId: string;
  version: string;
  edited: EditedText;
  edits: TextEdit[];
}

interface EvidenceInfo {
  entry: EvidenceEntry;
  refId: string;
  source?: SourceBuild;
  dropped: boolean;
  identificationRevealed: boolean;
  derivedStart?: number;
  derivedEnd?: number;
  redactedQuote?: string;
  fingerprint: string;
  unavailableReason?: string;
}

export function evidenceFingerprint(entry: EvidenceEntry, version: string): string {
  return sha256Hex([entry.sourceId, version, String(entry.start), String(entry.end)].join('\u0000'));
}

export function aliasForIndex(index: number): string {
  return '货件' + (ALIAS_STEMS[index] ?? String(index + 1));
}

export interface GenerateResult {
  pkg: DerivedPackage;
  record: DistributionRecord;
}

/** 按接收范围策略生成可单独核对的派生材料，以及仅供授权人员使用的内部定位记录。 */
export function generateDistribution(
  evidence: EvidencePackage,
  policy: ScopePolicy,
  now: Date = new Date()
): GenerateResult {
  const accessible: ReadonlySet<string> | 'all' = policy.itemAccess === 'all'
    ? 'all'
    : new Set(policy.itemAccess);
  const isAccessible = (itemId: string): boolean =>
    accessible === 'all' || accessible.has(itemId);

  const aliasByItem = new Map<string, string>();
  const codeByItem = new Map<string, string>();
  evidence.items.forEach((item, index) => {
    aliasByItem.set(item.itemId, item.alias || aliasForIndex(index));
    codeByItem.set(item.itemId, 'I-' + (index + 1));
  });
  const aliasList = [...aliasByItem.values()];
  if (new Set(aliasList).size !== aliasList.length) {
    throw new Error('证据包件别代称重复，无法保留件别区分');
  }

  const ctx = { policy, aliasByItem, accessibleItems: accessible };
  const occurrences = collectOccurrences(evidence);

  // 1) 逐来源投影 + 遮蔽。
  const sourceBuilds = new Map<string, SourceBuild>();
  const allRedactions: DistributionRecord['redactions'] = [];
  for (const source of evidence.sources) {
    if (source.primaryItemId && !isAccessible(source.primaryItemId)) {
      continue; // 整件属于未授权件别，来源整体不进入外发材料
    }
    const edits = buildSourceEdits(evidence, source.sourceId, ctx, occurrences);
    const edited = applyEdits(source.text, edits);
    sourceBuilds.set(source.sourceId, { sourceId: source.sourceId, version: source.version, edited, edits: edited.edits });
    for (const edit of edited.edits) {
      allRedactions.push({
        sourceId: source.sourceId, kind: edit.kind,
        origStart: edit.origStart, origEnd: edit.origEnd,
        outStart: edit.outStart, outEnd: edit.outEnd,
        replacement: edit.replacement,
        identityId: edit.identityId, identityClass: edit.identityClass, itemId: edit.itemId
      });
    }
  }

  // 2) 每条规范证据计算派生坐标、可见性与指纹。
  const evidenceInfo = new Map<string, EvidenceInfo>();
  evidence.evidence.forEach((entry, index) => {
    const refId = 'E-' + String(index + 1).padStart(2, '0');
    const source = sourceBuilds.get(entry.sourceId);
    const fingerprint = evidenceFingerprint(entry, evidence.sources.find((s) => s.sourceId === entry.sourceId)?.version ?? '');
    if (!source) {
      evidenceInfo.set(entry.evidenceId, {
        entry, refId, dropped: true, identificationRevealed: false, fingerprint,
        unavailableReason: '来源不在当前范围'
      });
      return;
    }
    const dropped = source.edited.intersectsDrop(entry.start, entry.end);
    const overlappingClasses = new Set<IdentityClass>();
    for (const occurrence of occurrences) {
      if (occurrence.sourceId !== entry.sourceId) continue;
      if (occurrence.start < entry.end && entry.start < occurrence.end) {
        overlappingClasses.add(occurrence.identityClass);
      }
    }
    const identificationRevealed = [...overlappingClasses].every((cls) => policy.revealClasses.includes(cls));
    const mapped = source.edited.mapSpan(entry.start, entry.end);
    const redactedQuote = source.edited.text.slice(mapped.start, mapped.end);
    evidenceInfo.set(entry.evidenceId, {
      entry, refId, source, dropped, identificationRevealed,
      derivedStart: mapped.start, derivedEnd: mapped.end, redactedQuote, fingerprint,
      unavailableReason: dropped ? '证据区间被范围投影删除' : undefined
    });
  });

  // 3) 结论门控：唯一依据被隐藏 => blocked，绝不出空引用的确定结论。
  interface OutConclusion {
    conclusion: (typeof evidence.conclusions)[number];
    status: 'verifiable' | 'blocked';
    refIds: string[];
    statement: string;
    blocked?: BlockedInfo;
  }
  const outConclusions: OutConclusion[] = [];
  const conclusionMap: DistributionRecord['conclusionMap'] = {};
  const emittedRefs = new Set<string>();

  for (const conclusion of evidence.conclusions) {
    if (!isAccessible(conclusion.itemId)) {
      conclusionMap[conclusion.conclusionId] = {
        itemId: conclusion.itemId, outwardStatus: 'excluded', refIds: []
      };
      continue;
    }
    const usable: Array<{ evidenceId: string; refId: string }> = [];
    const withheld: string[] = [];
    for (const support of conclusion.supports) {
      const info = evidenceInfo.get(support.evidenceId);
      if (!info) continue;
      let usableNow = false;
      if (!info.source || info.dropped) {
        withheld.push(support.evidenceId + ':' + (info.unavailableReason ?? '不可见'));
      } else if (support.basis === 'identification') {
        if (info.identificationRevealed) {
          usableNow = true;
        } else {
          withheld.push(support.evidenceId + ':鉴定身份依据在当前范围被遮蔽');
        }
      } else {
        usableNow = true;
      }
      if (usableNow) usable.push({ evidenceId: support.evidenceId, refId: info.refId });
    }

    const statement = redactStandalone(conclusion.statement, evidence, ctx);
    if (usable.length > 0) {
      const refIds = [...new Set(usable.map((item) => item.refId))];
      refIds.forEach((refId) => emittedRefs.add(refId));
      outConclusions.push({ conclusion, status: 'verifiable', refIds, statement });
      conclusionMap[conclusion.conclusionId] = {
        itemId: conclusion.itemId, outwardStatus: 'verifiable', refIds
      };
    } else {
      const sole = conclusion.supports.length === 1;
      const reasonCode: BlockedInfo['reasonCode'] = sole ? 'sole-basis-hidden' : 'all-bases-unavailable';
      const message = sole
        ? '支持该结论的唯一鉴定依据在当前接收范围被遮蔽或不可见；外发材料不下确定结论，也不提供空引用。'
        : '支持该结论的全部依据在当前接收范围均不可见；外发材料不下确定结论。';
      outConclusions.push({
        conclusion, status: 'blocked', refIds: [], statement,
        blocked: { reasonCode, message, withheldCount: conclusion.supports.length }
      });
      conclusionMap[conclusion.conclusionId] = {
        itemId: conclusion.itemId, outwardStatus: 'blocked', refIds: []
      };
    }
  }

  // 4) 组装外发证据（仅含本范围实际可用的引用，编号保持全局稳定）。
  const derivedEvidence: DerivedEvidence[] = [];
  const refMap: DistributionRecord['refMap'] = {};
  const fingerprintIndex: DistributionRecord['fingerprintIndex'] = {};
  for (const info of evidenceInfo.values()) {
    const version = evidence.sources.find((s) => s.sourceId === info.entry.sourceId)?.version ?? '';
    fingerprintIndex[info.fingerprint] = {
      canonicalEvidenceId: info.entry.evidenceId,
      emitted: emittedRefs.has(info.refId),
      refId: emittedRefs.has(info.refId) ? info.refId : undefined
    };
    if (emittedRefs.has(info.refId) && info.source && info.derivedStart !== undefined &&
      info.derivedEnd !== undefined && info.redactedQuote !== undefined) {
      derivedEvidence.push({
        refId: info.refId,
        sourceId: info.entry.sourceId,
        start: info.derivedStart,
        end: info.derivedEnd,
        quote: info.redactedQuote,
        role: info.entry.role,
        itemCode: codeByItem.get(info.entry.itemId) as string,
        fingerprint: info.fingerprint
      });
      refMap[info.refId] = {
        emitted: true, refId: info.refId,
        canonicalEvidenceId: info.entry.evidenceId,
        itemId: info.entry.itemId, role: info.entry.role,
        fingerprint: info.fingerprint,
        origin: {
          sourceId: info.entry.sourceId, version,
          start: info.entry.start, end: info.entry.end,
          originalText: evidence.sources.find((s) => s.sourceId === info.entry.sourceId)?.text
            .slice(info.entry.start, info.entry.end) ?? ''
        }
      };
    } else {
      refMap[info.refId] = {
        emitted: false,
        canonicalEvidenceId: info.entry.evidenceId,
        itemId: info.entry.itemId, role: info.entry.role,
        fingerprint: info.fingerprint,
        origin: {
          sourceId: info.entry.sourceId, version,
          start: info.entry.start, end: info.entry.end,
          originalText: evidence.sources.find((s) => s.sourceId === info.entry.sourceId)?.text
            .slice(info.entry.start, info.entry.end) ?? ''
        },
        withheldReason: info.unavailableReason ?? '在该范围未作为可用引用发出'
      };
    }
  }

  // 5) 外发件别与件别关系（保留同段两件的代称绑定）。
  const derivedItems: DerivedItem[] = evidence.items
    .filter((item) => isAccessible(item.itemId))
    .map((item) => ({
      code: codeByItem.get(item.itemId) as string,
      alias: aliasByItem.get(item.itemId) as string,
      attributes: item.attributes ?? {},
      evidenceRefs: derivedEvidence
        .filter((ref) => ref.itemCode === codeByItem.get(item.itemId))
        .map((ref) => ref.refId)
    }));

  const derivedRelations: DerivedRelation[] = [];
  for (const relation of evidence.relations ?? []) {
    if (!relation.itemIds.every((itemId) => isAccessible(itemId))) continue; // 投影后不足两件，不再声称同段区分
    const sourceBuild = sourceBuilds.get(relation.sourceId);
    if (!sourceBuild) continue;
    const relationItems = relation.itemIds.map((itemId) => ({
      code: codeByItem.get(itemId) as string,
      alias: aliasByItem.get(itemId) as string
    }));
    const aliasSpans: AliasSpan[] = [];
    for (const itemId of relation.itemIds) {
      const alias = aliasByItem.get(itemId) as string;
      const code = codeByItem.get(itemId) as string;
      for (const edit of sourceBuild.edits) {
        if (edit.kind !== 'alias' || edit.itemId !== itemId || edit.outStart === undefined || edit.outEnd === undefined) {
          continue;
        }
        aliasSpans.push({
          alias, code, sourceId: relation.sourceId,
          start: edit.outStart, end: edit.outEnd,
          text: sourceBuild.edited.text.slice(edit.outStart, edit.outEnd)
        });
      }
    }
    derivedRelations.push({
      relationId: relation.relationId,
      type: relation.type,
      sourceId: relation.sourceId,
      items: relationItems,
      aliasSpans,
      note: relation.note ? redactStandalone(relation.note, evidence, ctx) : undefined
    });
  }

  // 6) 外发结论对象。
  const derivedConclusions: DerivedConclusion[] = outConclusions.map(({ conclusion, status, refIds, statement, blocked }) => {
    const base = {
      conclusionId: conclusion.conclusionId,
      itemCode: codeByItem.get(conclusion.itemId) as string,
      alias: aliasByItem.get(conclusion.itemId) as string,
      kind: conclusion.kind,
      statement
    };
    if (status === 'verifiable') {
      return { ...base, status: 'verifiable' as const, verdict: conclusion.verdict ?? 'supported', evidence: refIds };
    }
    return { ...base, status: 'blocked' as const, blocked };
  });

  const generatedAt = now.toISOString();
  const content: Omit<DerivedPackage, 'packageId' | 'packageDigest'> = {
    format: DERIVED_FORMAT,
    generatedAt,
    evidencePackageId: evidence.packageId,
    caseId: evidence.caseId,
    title: evidence.title,
    coordinateUnit: evidence.coordinateUnit ?? 'utf16-code-unit-half-open',
    verificationHint: '所有 start/end 均为本派生文本的 UTF-16 半开区间；用证据的 quote 切片或 verify 命令可逐字核对。',
    scope: {
      scopeId: policy.scopeId,
      title: policy.title ? redactStandalone(policy.title, evidence, ctx) : undefined,
      audience: policy.audience
    },
    sources: [...sourceBuilds.values()].map((build) => {
      const canonical = evidence.sources.find((source) => source.sourceId === build.sourceId);
      return {
        sourceId: build.sourceId,
        version: build.version,
        title: canonical?.title ? redactStandalone(canonical.title, evidence, ctx) : undefined,
        text: build.edited.text
      };
    }) as DerivedSource[],
    items: derivedItems,
    relations: derivedRelations,
    evidence: derivedEvidence,
    conclusions: derivedConclusions
  };

  const packageId = 'DP-' + policy.scopeId + '-' + digestObject(content).slice(0, 12);
  const pkg: DerivedPackage = { ...content, packageId };
  pkg.packageDigest = digestObject(pkg);

  // 7) 失败闭合的泄漏扫描：外发包不得残留任何未获揭示的识别原值。
  const leaks = scanLeaks(pkg, evidence, policy);
  if (leaks.length > 0) {
    const first = leaks.slice(0, 5).map((finding) => finding.path + ' 残留 ' + finding.identityClass);
    throw new Error('范围 ' + policy.scopeId + ' 生成被泄漏检查拦截：' + first.join('；'));
  }

  const aliasMap: DistributionRecord['aliasMap'] = {};
  for (const item of evidence.items) {
    if (isAccessible(item.itemId)) {
      aliasMap[aliasByItem.get(item.itemId) as string] = {
        code: codeByItem.get(item.itemId) as string,
        canonicalItemId: item.itemId
      };
    }
  }

  const record: DistributionRecord = {
    format: RECORD_FORMAT,
    recordId: 'REC-' + randomUUID(),
    createdAt: generatedAt,
    evidencePackageId: evidence.packageId,
    evidenceDigest: digestObject(evidence),
    scope: {
      scopeId: policy.scopeId, title: policy.title, audience: policy.audience,
      itemAccess: policy.itemAccess, revealClasses: policy.revealClasses,
      aliasMerchantNames: policy.aliasMerchantNames !== false
    },
    derivedPackageId: pkg.packageId,
    derivedDigest: pkg.packageDigest,
    aliasMap,
    refMap,
    fingerprintIndex,
    conclusionMap,
    redactions: allRedactions,
    leakScan: { status: 'clean', findings: 0 }
  };

  return { pkg, record };
}

/** 校验外发派生包自身指纹完整性。 */
export function verifyPackageDigest(pkg: DerivedPackage): { ok: boolean; expected: string; actual: string } {
  const { packageDigest, ...rest } = pkg;
  const actual = digestObject(rest);
  return { ok: packageDigest === actual, expected: packageDigest ?? '', actual };
}
