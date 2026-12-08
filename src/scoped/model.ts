import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const EVIDENCE_FORMAT = 'scoped-evidence-package-1';
export const POLICY_FORMAT = 'scoped-scope-policy-1';
export const DERIVED_FORMAT = 'scoped-derived-material-1';
export const RECORD_FORMAT = 'scoped-distribution-record-1';
export const REVIEW_FORMAT = 'scoped-review-request-1';
export const CREDENTIAL_FORMAT = 'scoped-review-credential-1';

export type IdentityClass =
  | 'merchant-name'
  | 'inspector-name'
  | 'phone'
  | 'certificate-no'
  | 'account';

export const IDENTITY_CLASS_LABELS: Record<IdentityClass, string> = {
  'merchant-name': '商家姓名',
  'inspector-name': '检测人员',
  phone: '电话号码',
  'certificate-no': '证书编号',
  account: '商家账号'
};

export interface SourceRecord {
  sourceId: string;
  kind: string;
  version: string;
  title?: string;
  text: string;
  primaryItemId?: string;
}

export interface IdentityRecord {
  identityId: string;
  class: IdentityClass;
  values: string[];
  itemId?: string;
}

export interface ItemRange {
  sourceId: string;
  quote: string;
  start: number;
  end: number;
}

export interface ItemAttributes {
  partDescription?: string;
  material?: string;
  weightText?: string;
  weightMg?: number;
  [key: string]: unknown;
}

export interface ItemRecord {
  itemId: string;
  alias: string;
  canonicalLabel: string;
  ownerIdentityIds?: string[];
  attributes?: ItemAttributes;
  ranges?: ItemRange[];
}

export interface EvidenceEntry {
  evidenceId: string;
  sourceId: string;
  start: number;
  end: number;
  quote: string;
  role: 'item-description' | 'material-measure' | 'identity-link' | 'other';
  itemId: string;
}

export interface SupportRef {
  evidenceId: string;
  basis: 'substantive' | 'identification';
}

export interface ConclusionRecord {
  conclusionId: string;
  itemId: string;
  kind: string;
  statement: string;
  verdict?: string;
  supports: SupportRef[];
}

export interface RelationRecord {
  relationId: string;
  type: string;
  sourceId: string;
  itemIds: string[];
  discriminatorIdentityIds?: string[];
  note?: string;
}

export interface EvidencePackage {
  format: string;
  packageId: string;
  revision?: string;
  caseId: string;
  title?: string;
  coordinateUnit?: string;
  sources: SourceRecord[];
  identities: IdentityRecord[];
  items: ItemRecord[];
  evidence: EvidenceEntry[];
  conclusions: ConclusionRecord[];
  relations?: RelationRecord[];
}

export interface ScopePolicy {
  scopeId: string;
  title?: string;
  audience?: string;
  itemAccess: 'all' | string[];
  revealClasses: IdentityClass[];
  aliasMerchantNames?: boolean;
  traceAuthorized?: boolean;
  maskLabels?: Partial<Record<IdentityClass, string>>;
}

export interface ScopePolicyDoc {
  format: string;
  revision?: string;
  maskLabels?: Partial<Record<IdentityClass, string>>;
  scopes: ScopePolicy[];
}

export interface ReviewDecisionInput {
  conclusionId: string;
  outcome: 'confirm' | 'dispute' | 'cannot-verify';
  reason: string;
  evidence?: string[];
}

export interface ReviewRequest {
  format: string;
  reviewer: string;
  submittedAt?: string;
  decisions: ReviewDecisionInput[];
}

export function sha256Hex(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

/** 稳定序列化：对象键排序、跳过 undefined，供指纹与签名使用。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => stableStringify(item)).join(',') + ']';
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return '{' + entries.map(([key, item]) => JSON.stringify(key) + ':' + stableStringify(item)).join(',') + '}';
}

export function digestObject(value: unknown): string {
  return sha256Hex(stableStringify(value));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function readJsonFile(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new Error('无法读取文件 ' + path + '：' + (error instanceof Error ? error.message : 'IO 失败'));
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error('不是合法 JSON 文件：' + path);
  }
}

function requireString(record: Record<string, unknown>, key: string, label: string, max = 20000): string {
  const value = record[key];
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw new Error(label + '字段 ' + key + ' 缺失、为空或过长');
  }
  return value;
}

function requireInt(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(label + '字段 ' + key + ' 必须是非负整数坐标');
  }
  return value;
}

const IDENTITY_CLASSES: readonly IdentityClass[] = [
  'merchant-name', 'inspector-name', 'phone', 'certificate-no', 'account'
];

/** 加载并校验证据包；同时复核所有自带坐标与原文切片一致。 */
export function parseEvidencePackage(raw: unknown): EvidencePackage {
  const root = raw;
  if (!isRecord(root)) throw new Error('证据包须为 JSON 对象');
  if (root.format !== EVIDENCE_FORMAT) {
    throw new Error('证据包 format 必须为 ' + EVIDENCE_FORMAT);
  }
  const packageId = requireString(root, 'packageId', '证据包', 120);
  const caseId = requireString(root, 'caseId', '证据包', 120);
  if (!Array.isArray(root.sources) || root.sources.length === 0) {
    throw new Error('证据包须含至少一个 sources 原文来源');
  }
  const sources: SourceRecord[] = root.sources.map((item, index) => {
    if (!isRecord(item)) throw new Error('sources[' + index + '] 须为对象');
    const sourceId = requireString(item, 'sourceId', '来源', 120);
    return {
      sourceId,
      kind: requireString(item, 'kind', '来源', 80),
      version: requireString(item, 'version', '来源版本', 120),
      title: typeof item.title === 'string' ? item.title : undefined,
      text: requireString(item, 'text', '来源原文', 100000),
      primaryItemId: typeof item.primaryItemId === 'string' ? item.primaryItemId : undefined
    };
  });
  const sourceMap = new Map(sources.map((source) => [source.sourceId, source]));
  if (sourceMap.size !== sources.length) throw new Error('来源 sourceId 重复');

  if (!Array.isArray(root.identities)) throw new Error('证据包须含 identities 识别信息表');
  const identities: IdentityRecord[] = root.identities.map((item, index) => {
    if (!isRecord(item)) throw new Error('identities[' + index + '] 须为对象');
    const identityId = requireString(item, 'identityId', '识别信息', 120);
    const cls = requireString(item, 'class', '识别信息', 60) as IdentityClass;
    if (!IDENTITY_CLASSES.includes(cls)) throw new Error('未知识别信息类别：' + cls);
    if (!Array.isArray(item.values) || item.values.length === 0 ||
      item.values.some((value) => typeof value !== 'string' || value.trim() === '')) {
      throw new Error('识别信息 ' + identityId + ' 须含非空 values 数组');
    }
    return {
      identityId, class: cls,
      values: item.values as string[],
      itemId: typeof item.itemId === 'string' ? item.itemId : undefined
    };
  });
  const identityMap = new Map(identities.map((identity) => [identity.identityId, identity]));

  if (!Array.isArray(root.items) || root.items.length === 0) throw new Error('证据包须含至少一个 items 件别');
  const items: ItemRecord[] = root.items.map((item, index) => {
    if (!isRecord(item)) throw new Error('items[' + index + '] 须为对象');
    const itemId = requireString(item, 'itemId', '件别', 120);
    const alias = requireString(item, 'alias', '件别代称', 40);
    const canonicalLabel = requireString(item, 'canonicalLabel', '件别', 200);
    const ranges: ItemRange[] = Array.isArray(item.ranges)
      ? item.ranges.map((range, rangeIndex) => {
          if (!isRecord(range)) throw new Error('items.' + itemId + '.ranges[' + rangeIndex + '] 须为对象');
          const sourceId = requireString(range, 'sourceId', '件别区间', 120);
          const quote = requireString(range, 'quote', '件别区间引文', 2000);
          const source = sourceMap.get(sourceId);
          if (!source) throw new Error('件别区间引用未知来源 ' + sourceId);
          const start = requireInt(range, 'start', '件别区间');
          const end = requireInt(range, 'end', '件别区间');
          if (source.text.slice(start, end) !== quote) {
            throw new Error('件别区间坐标与原文切片不一致：' + itemId + ' @' + sourceId);
          }
          return { sourceId, quote, start, end };
        })
      : [];
    return {
      itemId, alias, canonicalLabel, ranges,
      ownerIdentityIds: Array.isArray(item.ownerIdentityIds)
        ? item.ownerIdentityIds.filter((value): value is string => typeof value === 'string')
        : undefined,
      attributes: isRecord(item.attributes) ? (item.attributes as ItemAttributes) : undefined
    };
  });
  const itemMap = new Map(items.map((item) => [item.itemId, item]));
  if (itemMap.size !== items.length) throw new Error('件别 itemId 重复');
  for (const identity of identities) {
    if (identity.itemId && !itemMap.has(identity.itemId)) {
      throw new Error('识别信息 ' + identity.identityId + ' 绑定未知件别 ' + identity.itemId);
    }
  }

  if (!Array.isArray(root.evidence) || root.evidence.length === 0) throw new Error('证据包须含 evidence 证据条目');
  const evidence: EvidenceEntry[] = root.evidence.map((item, index) => {
    if (!isRecord(item)) throw new Error('evidence[' + index + '] 须为对象');
    const evidenceId = requireString(item, 'evidenceId', '证据', 120);
    const sourceId = requireString(item, 'sourceId', '证据', 120);
    const source = sourceMap.get(sourceId);
    if (!source) throw new Error('证据 ' + evidenceId + ' 引用未知来源 ' + sourceId);
    const start = requireInt(item, 'start', '证据');
    const end = requireInt(item, 'end', '证据');
    if (end <= start || end > source.text.length) throw new Error('证据 ' + evidenceId + ' 坐标超出原文');
    const quote = requireString(item, 'quote', '证据引文', 2000);
    if (source.text.slice(start, end) !== quote) {
      throw new Error('证据 ' + evidenceId + ' 的坐标切片与 quote 不一致（位置须为 UTF-16 半开区间）');
    }
    const role = requireString(item, 'role', '证据', 60) as EvidenceEntry['role'];
    if (!['item-description', 'material-measure', 'identity-link', 'other'].includes(role)) {
      throw new Error('证据 ' + evidenceId + ' 角色未知：' + role);
    }
    const itemId = requireString(item, 'itemId', '证据', 120);
    if (!itemMap.has(itemId)) throw new Error('证据 ' + evidenceId + ' 绑定未知件别 ' + itemId);
    return { evidenceId, sourceId, start, end, quote, role, itemId };
  });
  const evidenceMap = new Map(evidence.map((entry) => [entry.evidenceId, entry]));
  if (evidenceMap.size !== evidence.length) throw new Error('证据 evidenceId 重复');

  if (!Array.isArray(root.conclusions) || root.conclusions.length === 0) {
    throw new Error('证据包须含 conclusions 结论');
  }
  const conclusions: ConclusionRecord[] = root.conclusions.map((item, index) => {
    if (!isRecord(item)) throw new Error('conclusions[' + index + '] 须为对象');
    const conclusionId = requireString(item, 'conclusionId', '结论', 120);
    const itemId = requireString(item, 'itemId', '结论', 120);
    if (!itemMap.has(itemId)) throw new Error('结论 ' + conclusionId + ' 绑定未知件别 ' + itemId);
    const statement = requireString(item, 'statement', '结论陈述', 4000);
    const verdict = typeof item.verdict === 'string' ? item.verdict : undefined;
    if (!Array.isArray(item.supports) || item.supports.length === 0) {
      throw new Error('结论 ' + conclusionId + ' 须有 supports 支持依据');
    }
    const supports: SupportRef[] = item.supports.map((support, supportIndex) => {
      if (!isRecord(support)) throw new Error('结论 ' + conclusionId + ' supports[' + supportIndex + '] 须为对象');
      const evidenceId = requireString(support, 'evidenceId', '结论支持', 120);
      if (!evidenceMap.has(evidenceId)) throw new Error('结论 ' + conclusionId + ' 引用未知证据 ' + evidenceId);
      const basis = requireString(support, 'basis', '结论支持', 40) as SupportRef['basis'];
      if (basis !== 'substantive' && basis !== 'identification') {
        throw new Error('结论 ' + conclusionId + ' 的支持依据类型只能是 substantive 或 identification');
      }
      return { evidenceId, basis };
    });
    return { conclusionId, itemId, kind: requireString(item, 'kind', '结论', 80), statement, verdict, supports };
  });
  const conclusionIds = new Set(conclusions.map((conclusion) => conclusion.conclusionId));
  if (conclusionIds.size !== conclusions.length) throw new Error('结论 conclusionId 重复');

  const relations: RelationRecord[] = Array.isArray(root.relations)
    ? root.relations.map((item, index) => {
        if (!isRecord(item)) throw new Error('relations[' + index + '] 须为对象');
        const relationId = requireString(item, 'relationId', '件别关系', 120);
        const sourceId = requireString(item, 'sourceId', '件别关系', 120);
        if (!sourceMap.has(sourceId)) throw new Error('关系 ' + relationId + ' 引用未知来源 ' + sourceId);
        if (!Array.isArray(item.itemIds) || item.itemIds.length < 2 ||
          item.itemIds.some((id) => typeof id !== 'string' || !itemMap.has(id))) {
          throw new Error('关系 ' + relationId + ' 须指向至少两个已登记件别');
        }
        return {
          relationId, type: requireString(item, 'type', '件别关系', 120), sourceId,
          itemIds: item.itemIds as string[],
          discriminatorIdentityIds: Array.isArray(item.discriminatorIdentityIds)
            ? item.discriminatorIdentityIds.filter((id): id is string => typeof id === 'string' && identityMap.has(id))
            : undefined,
          note: typeof item.note === 'string' ? item.note : undefined
        };
      })
    : [];

  return {
    format: root.format as string, packageId,
    revision: typeof root.revision === 'string' ? root.revision : undefined,
    caseId,
    title: typeof root.title === 'string' ? root.title : undefined,
    coordinateUnit: typeof root.coordinateUnit === 'string' ? root.coordinateUnit : 'utf16-code-unit-half-open',
    sources, identities, items, evidence, conclusions, relations
  };
}

/** 解析范围策略文件：可以是含 scopes 数组的策略文档，也可以是单个范围。 */
export function resolveScopePolicy(raw: unknown, scopeId: string): ScopePolicy {
  if (!isRecord(raw)) throw new Error('范围策略须为 JSON 对象');
  let candidate: unknown = raw;
  if (raw.format === POLICY_FORMAT && Array.isArray(raw.scopes)) {
    candidate = (raw.scopes as unknown[]).find((item) => isRecord(item) && item.scopeId === scopeId);
    if (!candidate) throw new Error('策略文件中没有接收范围：' + scopeId);
  } else if (isRecord(raw) && raw.scopeId !== scopeId) {
    throw new Error('单范围策略的 scopeId 与请求范围不一致：' + String(raw.scopeId) + ' != ' + scopeId);
  }
  if (!isRecord(candidate)) throw new Error('范围策略 ' + scopeId + ' 须为对象');
  const id = requireString(candidate, 'scopeId', '范围', 80);
  if (id !== scopeId) throw new Error('范围标识不一致：' + id);
  const accessRaw = candidate.itemAccess;
  let itemAccess: ScopePolicy['itemAccess'];
  if (accessRaw === 'all') {
    itemAccess = 'all';
  } else if (Array.isArray(accessRaw) && accessRaw.length > 0 &&
    accessRaw.every((value) => typeof value === 'string' && value.length > 0)) {
    itemAccess = accessRaw as string[];
  } else {
    throw new Error('范围 ' + scopeId + ' 的 itemAccess 须为 "all" 或非空 itemId 数组');
  }
  const revealClasses = Array.isArray(candidate.revealClasses)
    ? candidate.revealClasses.filter((value): value is IdentityClass =>
        typeof value === 'string' && (IDENTITY_CLASSES as string[]).includes(value)) as IdentityClass[]
    : [];
  const maskLabels: Partial<Record<IdentityClass, string>> = {};
  if (isRecord(candidate.maskLabels)) {
    for (const cls of IDENTITY_CLASSES) {
      const label = candidate.maskLabels[cls];
      if (typeof label === 'string' && label.length > 0 && label.length <= 40) maskLabels[cls] = label;
    }
  }
  return {
    scopeId: id,
    title: typeof candidate.title === 'string' ? candidate.title : undefined,
    audience: typeof candidate.audience === 'string' ? candidate.audience : undefined,
    itemAccess,
    revealClasses,
    aliasMerchantNames: candidate.aliasMerchantNames !== false,
    traceAuthorized: candidate.traceAuthorized === true,
    maskLabels
  };
}

export function parseReviewRequest(raw: unknown): ReviewRequest {
  if (!isRecord(raw)) throw new Error('复核文件须为 JSON 对象');
  if (raw.format !== REVIEW_FORMAT) throw new Error('复核文件 format 必须为 ' + REVIEW_FORMAT);
  const reviewer = requireString(raw, 'reviewer', '复核人', 64);
  if (!Array.isArray(raw.decisions) || raw.decisions.length === 0 || raw.decisions.length > 100) {
    throw new Error('复核决定须为 1..100 项的数组');
  }
  const decisions: ReviewDecisionInput[] = raw.decisions.map((item, index) => {
    if (!isRecord(item)) throw new Error('decisions[' + index + '] 须为对象');
    const conclusionId = requireString(item, 'conclusionId', '复核决定', 120);
    const outcome = requireString(item, 'outcome', '复核决定', 20) as ReviewDecisionInput['outcome'];
    if (outcome !== 'confirm' && outcome !== 'dispute' && outcome !== 'cannot-verify') {
      throw new Error('复核 outcome 只能是 confirm、dispute 或 cannot-verify');
    }
    const reason = requireString(item, 'reason', '复核理由', 1000);
    const evidence = item.evidence === undefined
      ? undefined
      : Array.isArray(item.evidence)
        ? item.evidence.map((value) => {
            if (typeof value !== 'string' || !/^E-\d{2,4}$/.test(value)) {
              throw new Error('复核证据编号须为 E- 开头的派生位置编号：' + String(value));
            }
            return value;
          })
        : (() => { throw new Error('复核 evidence 须为数组'); })();
    if (evidence && new Set(evidence).size !== evidence.length) {
      throw new Error('同一条复核决定中的证据编号重复');
    }
    return { conclusionId, outcome, reason, evidence };
  });
  if (new Set(decisions.map((decision) => decision.conclusionId)).size !== decisions.length) {
    throw new Error('同一结论只能提交一条复核决定');
  }
  return {
    format: REVIEW_FORMAT, reviewer,
    submittedAt: typeof raw.submittedAt === 'string' ? raw.submittedAt : undefined,
    decisions
  };
}

export function maskToken(policy: ScopePolicy, cls: IdentityClass): string {
  return policy.maskLabels?.[cls] ?? '【' + IDENTITY_CLASS_LABELS[cls] + '】';
}
