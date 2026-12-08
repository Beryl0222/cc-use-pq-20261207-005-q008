import type {
  EvidencePackage, IdentityClass, ScopePolicy
} from './model.js';
import { maskToken } from './model.js';

export interface Occurrence {
  identityId: string;
  identityClass: IdentityClass;
  identityItemId?: string;
  value: string;
  sourceId?: string;
  start: number;
  end: number;
}

export type EditKind = 'alias' | 'mask' | 'drop';

export interface TextEdit {
  kind: EditKind;
  origStart: number;
  origEnd: number;
  replacement: string;
  identityId?: string;
  identityClass?: IdentityClass;
  itemId?: string;
  outStart?: number;
  outEnd?: number;
}

export interface EditedText {
  text: string;
  edits: TextEdit[];
  mapSpan: (start: number, end: number) => { start: number; end: number };
  intersectsDrop: (start: number, end: number) => boolean;
}

function findAll(haystack: string, needle: string): Array<{ start: number; end: number }> {
  const hits: Array<{ start: number; end: number }> = [];
  if (!needle) return hits;
  let cursor = 0;
  for (;;) {
    const start = haystack.indexOf(needle, cursor);
    if (start < 0) return hits;
    hits.push({ start, end: start + needle.length });
    cursor = start + needle.length;
  }
}

/** 在全部来源原文中扫描登记过的识别信息值（含同一值的所有重复出现）。 */
export function collectOccurrences(evidence: EvidencePackage): Occurrence[] {
  const occurrences: Occurrence[] = [];
  for (const identity of evidence.identities) {
    for (const value of identity.values) {
      for (const source of evidence.sources) {
        for (const hit of findAll(source.text, value)) {
          occurrences.push({
            identityId: identity.identityId,
            identityClass: identity.class,
            identityItemId: identity.itemId,
            value,
            sourceId: source.sourceId,
            ...hit
          });
        }
      }
    }
  }
  return occurrences.sort((a, b) => a.start - b.start || a.end - b.end);
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export interface RedactionContext {
  policy: ScopePolicy;
  /** 规范件别 itemId -> 外发代称（如 货件甲）。 */
  aliasByItem: ReadonlyMap<string, string>;
  /** 当前范围可访问的件别集合；'all' 表示全部。 */
  accessibleItems: ReadonlySet<string> | 'all';
}

function isItemAccessible(ctx: RedactionContext, itemId?: string): boolean {
  if (ctx.accessibleItems === 'all') return true;
  return itemId ? ctx.accessibleItems.has(itemId) : false;
}

/** 对一段文本应用遮蔽/代称/删除编辑，返回派生文本与坐标映射。 */
export function applyEdits(original: string, edits: TextEdit[]): EditedText {
  const sorted = [...edits].sort((a, b) => a.origStart - b.origStart || a.origEnd - b.origEnd);
  for (let i = 0; i < sorted.length; i += 1) {
    const edit = sorted[i];
    if (edit.origStart < 0 || edit.origEnd > original.length || edit.origEnd <= edit.origStart) {
      throw new Error('非法编辑区间 ' + JSON.stringify({ origStart: edit.origStart, origEnd: edit.origEnd }));
    }
    for (let j = 0; j < i; j += 1) {
      const previous = sorted[j];
      if (overlaps(edit.origStart, edit.origEnd, previous.origStart, previous.origEnd)) {
        throw new Error('遮蔽编辑区间重叠：' + original.slice(
          Math.min(edit.origStart, previous.origStart), Math.max(edit.origEnd, previous.origEnd)));
      }
    }
  }

  const chunks: string[] = [];
  let cursor = 0;
  let outputLength = 0;
  for (const edit of sorted) {
    chunks.push(original.slice(cursor, edit.origStart));
    outputLength += edit.origStart - cursor;
    edit.outStart = outputLength;
    chunks.push(edit.replacement);
    outputLength += edit.replacement.length;
    edit.outEnd = outputLength;
    cursor = edit.origEnd;
  }
  chunks.push(original.slice(cursor));
  const text = chunks.join('');

  const mapPosition = (position: number): number => {
    if (position <= 0) return 0;
    if (position >= original.length) return text.length;
    for (const edit of sorted) {
      if (position === edit.origStart) return edit.outStart ?? 0;
      if (position === edit.origEnd) return edit.outEnd ?? 0;
      if (position > edit.origStart && position < edit.origEnd) {
        // 区间内部的边界不应出现在证据坐标上；保守映射到替换段起点。
        return edit.outStart ?? 0;
      }
    }
    let mapped = position;
    for (const edit of sorted) {
      if (edit.origEnd <= position) {
        mapped += edit.replacement.length - (edit.origEnd - edit.origStart);
      }
    }
    return mapped;
  };

  return {
    text,
    edits: sorted,
    mapSpan(start: number, end: number) {
      return { start: mapPosition(start), end: mapPosition(end) };
    },
    intersectsDrop(start: number, end: number) {
      return sorted.some((edit) => edit.kind === 'drop' && overlaps(start, end, edit.origStart, edit.origEnd));
    }
  };
}

/** 为某个来源构造完整编辑列表（含范围投影删除与识别信息遮蔽）。 */
export function buildSourceEdits(
  evidence: EvidencePackage,
  sourceId: string,
  ctx: RedactionContext,
  occurrences: Occurrence[]
): TextEdit[] {
  const dropEdits: TextEdit[] = [];
  for (const item of evidence.items) {
    if (isItemAccessible(ctx, item.itemId)) continue;
    for (const range of item.ranges ?? []) {
      if (range.sourceId !== sourceId) continue;
      dropEdits.push({ kind: 'drop', origStart: range.start, origEnd: range.end, replacement: '', itemId: item.itemId });
    }
  }
  const drops = dropEdits.map((edit) => ({ start: edit.origStart, end: edit.origEnd }));
  const insideDrop = (start: number, end: number): boolean =>
    drops.some((drop) => overlaps(start, end, drop.start, drop.end));

  const edits: TextEdit[] = [...dropEdits];
  for (const occurrence of occurrences) {
    if (occurrence.sourceId !== sourceId) continue;
    if (insideDrop(occurrence.start, occurrence.end)) continue;
    if (ctx.policy.revealClasses.includes(occurrence.identityClass)) continue;
    const useAlias = occurrence.identityClass === 'merchant-name' &&
      ctx.policy.aliasMerchantNames !== false &&
      isItemAccessible(ctx, occurrence.identityItemId) &&
      occurrence.identityItemId !== undefined &&
      ctx.aliasByItem.has(occurrence.identityItemId);
    if (useAlias && occurrence.identityItemId) {
      const alias = ctx.aliasByItem.get(occurrence.identityItemId) as string;
      edits.push({
        kind: 'alias',
        origStart: occurrence.start,
        origEnd: occurrence.end,
        replacement: '【' + alias + '】',
        identityId: occurrence.identityId,
        identityClass: occurrence.identityClass,
        itemId: occurrence.identityItemId
      });
    } else {
      edits.push({
        kind: 'mask',
        origStart: occurrence.start,
        origEnd: occurrence.end,
        replacement: maskToken(ctx.policy, occurrence.identityClass),
        identityId: occurrence.identityId,
        identityClass: occurrence.identityClass,
        itemId: occurrence.identityItemId
      });
    }
  }
  return edits;
}

/** 对结论陈述等独立字符串做同样的识别信息替换（无投影删除）。 */
export function redactStandalone(text: string, evidence: EvidencePackage, ctx: RedactionContext): string {
  const edits: TextEdit[] = [];
  for (const identity of evidence.identities) {
    if (ctx.policy.revealClasses.includes(identity.class)) continue;
    for (const value of identity.values) {
      for (const hit of findAll(text, value)) {
        const useAlias = identity.class === 'merchant-name' &&
          ctx.policy.aliasMerchantNames !== false &&
          isItemAccessible(ctx, identity.itemId) &&
          identity.itemId !== undefined &&
          ctx.aliasByItem.has(identity.itemId);
        edits.push(useAlias && identity.itemId
          ? {
              kind: 'alias', origStart: hit.start, origEnd: hit.end, replacement: '【' + (ctx.aliasByItem.get(identity.itemId) as string) + '】',
              identityId: identity.identityId, identityClass: identity.class, itemId: identity.itemId
            }
          : {
              kind: 'mask', origStart: hit.start, origEnd: hit.end, replacement: maskToken(ctx.policy, identity.class),
              identityId: identity.identityId, identityClass: identity.class, itemId: identity.itemId
            });
      }
    }
  }
  return applyEdits(text, edits).text;
}

export interface LeakFinding {
  path: string;
  identityId: string;
  identityClass: IdentityClass;
  value: string;
}

function collectStrings(value: unknown, path: string, out: Array<{ path: string; text: string }>): void {
  if (typeof value === 'string') {
    out.push({ path, text: value });
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => collectStrings(item, path + '[' + index + ']', out));
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      collectStrings(item, path + '.' + key, out);
    }
  }
}

/** 外发材料泄漏扫描：未获范围揭示的识别信息原值不得出现在任何外发字符串中。 */
export function scanLeaks(packageValue: unknown, evidence: EvidencePackage, policy: ScopePolicy): LeakFinding[] {
  const strings: Array<{ path: string; text: string }> = [];
  collectStrings(packageValue, '$', strings);
  const findings: LeakFinding[] = [];
  for (const identity of evidence.identities) {
    if (policy.revealClasses.includes(identity.class)) continue;
    for (const value of identity.values) {
      for (const entry of strings) {
        if (entry.text.includes(value)) {
          findings.push({
            path: entry.path, identityId: identity.identityId,
            identityClass: identity.class, value
          });
        }
      }
    }
  }
  return findings;
}

/** 额外的结构化 PII 形态扫描（电话号码、证书编号样式），用于来源文本纵深防御。 */
export function scanPiiPatterns(text: string): Array<{ pattern: string; match: string; start: number }> {
  const findings: Array<{ pattern: string; match: string; start: number }> = [];
  const phone = /(?<![0-9])1[3-9][0-9]{9}(?![0-9])/gu;
  for (const match of text.matchAll(phone)) {
    findings.push({ pattern: 'phone', match: match[0], start: match.index ?? 0 });
  }
  const cert = /[A-Z]{2,}(?:-[A-Z0-9]{4,}){2,}/gu;
  for (const match of text.matchAll(cert)) {
    findings.push({ pattern: 'certificate-no', match: match[0], start: match.index ?? 0 });
  }
  return findings;
}
