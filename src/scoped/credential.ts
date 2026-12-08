import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ReviewRequest, ReviewDecisionInput } from './model.js';
import { CREDENTIAL_FORMAT, digestObject, isRecord, stableStringify } from './model.js';
import type { DerivedPackage } from './generate.js';
import { verifyPackageDigest } from './generate.js';
import type { DistributionRecord } from './generate.js';

export interface CredentialBinding {
  refId: string;
  fingerprint: string;
  conclusionIds: string[];
}

export interface CredentialDecision {
  conclusionId: string;
  outcome: ReviewDecisionInput['outcome'];
}

export interface ReviewCredential {
  format: typeof CREDENTIAL_FORMAT;
  credentialId: string;
  scopeId: string;
  derivedPackageId: string;
  derivedDigest: string;
  reviewer: string;
  reviewDigest: string;
  decisions: CredentialDecision[];
  bindings: CredentialBinding[];
  issuedAt: string;
  sig?: string;
}

function hmac(secret: string, payload: string): string {
  return 'hmac-sha256:' + createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** 收件人对自己范围的材料提交复核，工具校验引用归属后签发绑定包指纹的凭据。 */
export function issueCredential(
  pkg: DerivedPackage,
  review: ReviewRequest,
  secret: string,
  now: Date = new Date()
): ReviewCredential {
  if (!secret || secret.length < 8) {
    throw new Error('凭据签名密钥至少需要 8 个字符（或使用 keygen 生成的密钥文件）');
  }
  const packageDigest = pkg.packageDigest;
  const integrity = verifyPackageDigest(pkg);
  if (!integrity.ok || !packageDigest) {
    throw new Error('派生材料指纹校验失败，不能签发复核凭据');
  }
  const conclusionById = new Map(pkg.conclusions.map((item) => [item.conclusionId, item]));
  const evidenceById = new Map(pkg.evidence.map((item) => [item.refId, item]));
  const bindingMap = new Map<string, CredentialBinding>();
  const decisions: CredentialDecision[] = [];

  for (const decision of review.decisions) {
    const conclusion = conclusionById.get(decision.conclusionId);
    if (!conclusion) {
      throw new Error('复核指向本材料中不存在的结论：' + decision.conclusionId);
    }
    const refs = decision.evidence ?? [];
    if (decision.outcome === 'confirm') {
      if (conclusion.status !== 'verifiable' || !conclusion.evidence || conclusion.evidence.length === 0) {
        throw new Error('结论 ' + decision.conclusionId + ' 在本范围为 blocked，不能提交确认结论；可提交 cannot-verify');
      }
      if (refs.length === 0) {
        throw new Error('确认结论 ' + decision.conclusionId + ' 必须附上本材料中的证据位置编号');
      }
    }
    for (const refId of refs) {
      const ref = evidenceById.get(refId);
      if (!ref) throw new Error('复核引用了本材料中不存在的证据编号：' + refId);
      if (!conclusion.evidence?.includes(refId)) {
        throw new Error('证据 ' + refId + ' 不属于结论 ' + decision.conclusionId + ' 在本范围的可用引用');
      }
      const existing = bindingMap.get(refId);
      if (existing) {
        if (!existing.conclusionIds.includes(decision.conclusionId)) {
          existing.conclusionIds.push(decision.conclusionId);
        }
      } else {
        bindingMap.set(refId, { refId, fingerprint: ref.fingerprint, conclusionIds: [decision.conclusionId] });
      }
    }
    decisions.push({ conclusionId: decision.conclusionId, outcome: decision.outcome });
  }

  const credential: ReviewCredential = {
    format: CREDENTIAL_FORMAT,
    credentialId: 'CRD-' + randomUUID(),
    scopeId: pkg.scope.scopeId,
    derivedPackageId: pkg.packageId,
    derivedDigest: packageDigest,
    reviewer: review.reviewer,
    reviewDigest: digestObject(review.decisions),
    decisions,
    bindings: [...bindingMap.values()],
    issuedAt: now.toISOString()
  };
  credential.sig = hmac(secret, stableStringify({ ...credential, sig: undefined }));
  return credential;
}

export type ReuseVerdict = 'applicable' | 'partial' | 'not-applicable' | 'invalid';

export interface BindingApplicability {
  issuerRefId: string;
  fingerprint: string;
  conclusionIds: string[];
  status: 'applicable' | 'not-applicable';
  targetRefId?: string;
  reason?: string;
}

export interface ConclusionApplicability {
  conclusionId: string;
  outcome: string;
  targetStatus: 'verifiable' | 'blocked' | 'absent';
  note: string;
}

export interface CredentialCheckReport {
  format: 'scoped-credential-check-1';
  verdict: ReuseVerdict;
  signatureValid: boolean;
  credentialScope: string;
  targetScope: string;
  scopeMatch: boolean;
  boundPackageMatch: boolean;
  targetPackageIntegrity: boolean;
  counts: { bindingsTotal: number; applicable: number; notApplicable: number };
  bindings: BindingApplicability[];
  conclusions: ConclusionApplicability[];
  message: string;
}

/**
 * 把一个范围签发的复核凭据拿到另一个范围的材料上重用时，
 * 逐条判断凭据绑定的证据指纹在目标范围是否仍然可见、适用。
 */
export function checkCredentialReuse(
  rawCredential: unknown,
  targetPkg: DerivedPackage,
  secret: string,
  targetRecord?: DistributionRecord
): CredentialCheckReport {
  if (!isRecord(rawCredential) || rawCredential.format !== CREDENTIAL_FORMAT) {
    throw new Error('凭据格式不正确：需要 ' + CREDENTIAL_FORMAT);
  }
  const credential = rawCredential as unknown as ReviewCredential;
  const expectedSig = hmac(secret, stableStringify({ ...credential, sig: undefined }));
  const signatureValid = typeof credential.sig === 'string' && safeEqualHex(credential.sig, expectedSig);

  const integrity = verifyPackageDigest(targetPkg);
  const targetScope = targetPkg.scope.scopeId;
  const scopeMatch = credential.scopeId === targetScope;
  const boundPackageMatch = credential.derivedDigest === targetPkg.packageDigest;

  const targetByFingerprint = new Map(targetPkg.evidence.map((ref) => [ref.fingerprint, ref]));
  const targetConclusion = new Map(targetPkg.conclusions.map((item) => [item.conclusionId, item]));

  const bindings: BindingApplicability[] = (Array.isArray(credential.bindings) ? credential.bindings : []).map((binding) => {
    const targetRef = targetByFingerprint.get(binding.fingerprint);
    if (targetRef) {
      return {
        issuerRefId: binding.refId, fingerprint: binding.fingerprint,
        conclusionIds: [...binding.conclusionIds],
        status: 'applicable', targetRefId: targetRef.refId
      };
    }
    let reason = '该证据在目标范围的派生材料中不存在（被投影移除或未获揭示）';
    const indexed = targetRecord?.fingerprintIndex[binding.fingerprint];
    if (indexed && !indexed.emitted) {
      reason = '同一规范证据存在，但在目标范围因策略被遮蔽或投影，未作为可用引用发出';
    }
    return {
      issuerRefId: binding.refId, fingerprint: binding.fingerprint,
      conclusionIds: [...binding.conclusionIds],
      status: 'not-applicable', reason
    };
  });

  const conclusions: ConclusionApplicability[] = (Array.isArray(credential.decisions) ? credential.decisions : [])
    .map((decision) => {
      const target = targetConclusion.get(decision.conclusionId);
      if (!target) {
        return {
          conclusionId: decision.conclusionId, outcome: decision.outcome,
          targetStatus: 'absent' as const,
          note: '结论所属件别不在目标接收范围，或结论未进入目标材料'
        };
      }
      if (target.status === 'blocked') {
        return {
          conclusionId: decision.conclusionId, outcome: decision.outcome,
          targetStatus: 'blocked' as const,
          note: '该结论在目标范围因唯一依据被隐藏而处于 blocked，不能沿用确认结论'
        };
      }
      return {
        conclusionId: decision.conclusionId, outcome: decision.outcome,
        targetStatus: 'verifiable' as const,
        note: '结论在目标范围仍有可用引用'
      };
    });

  const applicable = bindings.filter((binding) => binding.status === 'applicable').length;
  const total = bindings.length;
  let verdict: ReuseVerdict;
  let message: string;
  if (!signatureValid) {
    verdict = 'invalid';
    message = '凭据签名校验失败：凭据可能被篡改或密钥不匹配，不能作为跨范围复核依据。';
  } else if (total === 0) {
    verdict = 'applicable';
    message = '凭据未绑定具体证据引用；签名有效，但没有可跨范围核对的证据。';
  } else if (applicable === total) {
    verdict = 'applicable';
    message = scopeMatch && boundPackageMatch
      ? '凭据与当前材料同范围同版本，全部证据引用适用。'
      : '凭据虽签发给其他范围，但所绑定的全部证据指纹在目标范围仍可见、可核对。';
  } else if (applicable === 0) {
    verdict = 'not-applicable';
    message = '凭据绑定的证据在目标范围均不适用：跨范围重用被拒绝，需按目标范围材料重新提交复核。';
  } else {
    verdict = 'partial';
    message = '凭据仅部分证据在目标范围适用；不适用的绑定不得在新范围内作为核对依据。';
  }

  return {
    format: 'scoped-credential-check-1',
    verdict, signatureValid,
    credentialScope: credential.scopeId ?? '',
    targetScope, scopeMatch, boundPackageMatch,
    targetPackageIntegrity: integrity.ok,
    counts: { bindingsTotal: total, applicable, notApplicable: total - applicable },
    bindings, conclusions, message
  };
}
