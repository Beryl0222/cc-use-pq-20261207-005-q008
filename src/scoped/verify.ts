import type { DerivedPackage } from './generate.js';
import { verifyPackageDigest } from './generate.js';

export interface RefVerifyResult {
  ok: boolean;
  mode: 'ref';
  refId: string;
  sourceId: string;
  start: number;
  end: number;
  expected: string;
  actual: string;
  packageDigestOk: boolean;
  reason?: string;
}

export interface SpanVerifyResult {
  ok: boolean;
  mode: 'span';
  sourceId: string;
  start: number;
  end: number;
  text: string;
}

/** 用派生材料中的位置重新切片，核对证据引用的可见文字。 */
export function verifyRef(pkg: DerivedPackage, refId: string): RefVerifyResult {
  const ref = pkg.evidence.find((item) => item.refId === refId);
  const digest = verifyPackageDigest(pkg);
  if (!ref) {
    return {
      ok: false, mode: 'ref', refId, sourceId: '', start: -1, end: -1,
      expected: '', actual: '', packageDigestOk: digest.ok, reason: '派生材料中没有该证据编号'
    };
  }
  const source = pkg.sources.find((item) => item.sourceId === ref.sourceId);
  if (!source) {
    return {
      ok: false, mode: 'ref', refId, sourceId: ref.sourceId, start: ref.start, end: ref.end,
      expected: ref.quote, actual: '', packageDigestOk: digest.ok, reason: '证据来源不在派生材料中'
    };
  }
  if (ref.start < 0 || ref.end > source.text.length || ref.end <= ref.start) {
    return {
      ok: false, mode: 'ref', refId, sourceId: ref.sourceId, start: ref.start, end: ref.end,
      expected: ref.quote, actual: '', packageDigestOk: digest.ok, reason: '引用坐标超出派生文本范围'
    };
  }
  const actual = source.text.slice(ref.start, ref.end);
  return {
    ok: actual === ref.quote && digest.ok,
    mode: 'ref', refId, sourceId: ref.sourceId, start: ref.start, end: ref.end,
    expected: ref.quote, actual, packageDigestOk: digest.ok,
    reason: actual === ref.quote ? (digest.ok ? undefined : '派生包指纹不一致') : '位置切片与引用文字不一致'
  };
}

/** 直接核对派生材料里任意一组位置所指向的可见文字。 */
export function verifySpan(
  pkg: DerivedPackage, sourceId: string, start: number, end: number
): SpanVerifyResult {
  const source = pkg.sources.find((item) => item.sourceId === sourceId);
  if (!source) throw new Error('派生材料中没有来源：' + sourceId);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > source.text.length) {
    throw new Error('位置区间无效：' + sourceId + ' [' + start + ',' + end + ')，文本长度 ' + source.text.length);
  }
  return { ok: true, mode: 'span', sourceId, start, end, text: source.text.slice(start, end) };
}

export interface QueryHit {
  sourceId: string;
  start: number;
  end: number;
  snippet: string;
  score: number;
  matched: string[];
}

function cjkBigrams(query: string): string[] {
  const runs = query.match(/[一-鿿]+/gu) ?? [];
  const grams = new Set<string>();
  for (const run of runs) {
    if (run.length === 1) grams.add(run);
    for (let i = 0; i + 2 <= run.length; i += 1) grams.add(run.slice(i, i + 2));
  }
  return [...grams];
}

function snippetAround(text: string, start: number, end: number, radius: number): string {
  const left = Math.max(0, start - radius);
  const right = Math.min(text.length, end + radius);
  return (left > 0 ? '…' : '') + text.slice(left, right).replace(/\s+/gu, ' ').trim() +
    (right < text.length ? '…' : '');
}

/** 只在收件人自己的派生文本内检索；检索结果天然不可能包含已遮蔽原值。 */
export function queryPackage(pkg: DerivedPackage, query: string, limit = 10): QueryHit[] {
  const q = query.trim();
  if (!q) throw new Error('查询词不能为空');
  const bigrams = cjkBigrams(q);
  const terms = [{ term: q, weight: 10 }];
  for (const gram of bigrams) {
    if (gram !== q) terms.push({ term: gram, weight: q.length >= 2 && q.length <= 4 ? 3 : 1 });
  }
  const hits: QueryHit[] = [];
  for (const source of pkg.sources) {
    interface RangeHit { start: number; end: number; score: number; matched: Set<string> }
    const rangeHits: RangeHit[] = [];
    for (const { term, weight } of terms) {
      let cursor = 0;
      for (;;) {
        const start = source.text.indexOf(term, cursor);
        if (start < 0) break;
        const end = start + term.length;
        const existing = rangeHits.find((hit) => start < hit.end && hit.start < end);
        if (existing) {
          existing.score += weight;
          existing.matched.add(term);
          existing.start = Math.min(existing.start, start);
          existing.end = Math.max(existing.end, end);
        } else {
          rangeHits.push({ start, end, score: weight, matched: new Set([term]) });
        }
        cursor = end;
      }
    }
    for (const hit of rangeHits) {
      if (hit.score <= 0) continue;
      hits.push({
        sourceId: source.sourceId,
        start: hit.start,
        end: hit.end,
        snippet: snippetAround(source.text, hit.start, hit.end, 18),
        score: hit.score,
        matched: [...hit.matched]
      });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.sourceId.localeCompare(b.sourceId) || a.start - b.start);
  const deduped: QueryHit[] = [];
  for (const hit of hits) {
    const duplicate = deduped.some((item) => item.sourceId === hit.sourceId &&
      hit.start < item.end + 4 && item.start < hit.end + 4);
    if (!duplicate) deduped.push(hit);
    if (deduped.length >= limit) break;
  }
  return deduped;
}
