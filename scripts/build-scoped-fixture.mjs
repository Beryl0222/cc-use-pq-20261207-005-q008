// 生成 pq-20261207-005-008 范围分发子系统的合成证据包、范围策略与收件人复核样例。
// 所有坐标都是 JavaScript 字符串下标（UTF-16 码元半开区间），与主工作台约定一致。
// 运行：node scripts/build-scoped-fixture.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'fixtures/scoped');
mkdirSync(outDir, { recursive: true });

function span(text, quote, label) {
  const start = text.indexOf(quote);
  if (start < 0) throw new Error(`找不到引用文字（${label}）：${quote}`);
  if (text.indexOf(quote, start + 1) !== -1) {
    throw new Error(`引用文字不唯一（${label}）：${quote}`);
  }
  const end = start + quote.length;
  if (text.slice(start, end) !== quote) throw new Error(`坐标切片校验失败（${label}）`);
  return { start, end, quote };
}

const intake = [
  '质检收样登记单（2026-12-07）',
  '登记员：赵启铭',
  '沈玉珍，联系电话13802617049，送检两件：沈玉珍的金镶玉戒指，主石和田玉，配石锆石，重量3.26克；周明远，联系电话13911772260，送检一件：周明远的铂金项链，主石翡翠，配石蓝色蓝宝石，重量7.80克。',
  '检测人员：林慧',
  '本批证书编号：NGTC-20261207-0058、NGTC-20261207-0059。'
].join('\n');

const listingShen = [
  '商家文案（店铺账号 shen_yuzhen，版本 l1）',
  '沈玉珍的金镶玉戒指：主石和田玉，配石锆石，重量约3.26克。',
  '联系方式：13802617049。'
].join('\n');

const cert58 = [
  '珠宝玉石鉴定证书',
  '证书编号：NGTC-20261207-0058',
  '鉴定结果：金镶玉戒指，主石为和田玉（软玉），质量3.26克；配石为锆石。',
  '检测人员：林慧；审核：赵启铭。'
].join('\n');

const cert59 = [
  '珠宝玉石鉴定证书',
  '证书编号：NGTC-20261207-0059',
  '鉴定结果：铂金项链，主石为翡翠，质量7.80克；配石为蓝色蓝宝石。',
  '检测人员：林慧；审核：赵启铭。'
].join('\n');

const recon = [
  '批次核对备注（2026-12-08，版本 recon-v1）',
  '经逐件比对：NGTC-20261207-0058 与登记中“沈玉珍的金镶玉戒指”为同一件，重量3.26克一致；NGTC-20261207-0059 与“周明远的铂金项链”为同一件，重量7.80克一致。'
].join('\n');

const sources = [
  { sourceId: 'intake', kind: 'intake-registry', version: 'intake-20261207-v2', title: '质检收样登记原文', text: intake },
  { sourceId: 'listing-shen', kind: 'merchant-listing', version: 'listing-l1', title: '沈玉珍店铺商品文案', text: listingShen, primaryItemId: 'ITEM-SHEN-RING' },
  { sourceId: 'cert-58', kind: 'certificate', version: 'cert-ngtc-c1', title: '证书 NGTC-20261207-0058 原文', text: cert58, primaryItemId: 'ITEM-SHEN-RING' },
  { sourceId: 'cert-59', kind: 'certificate', version: 'cert-ngtc-c1', title: '证书 NGTC-20261207-0059 原文', text: cert59, primaryItemId: 'ITEM-ZHOU-NECKLACE' },
  { sourceId: 'recon-note', kind: 'internal-reconciliation', version: 'recon-v1', title: '质检批次核对备注', text: recon }
];
const sourceText = new Map(sources.map((s) => [s.sourceId, s.text]));

function ref(sourceId, quote, label) {
  const found = span(sourceText.get(sourceId), quote, label);
  return { sourceId, start: found.start, end: found.end, quote };
}

// 件别范围：商家范围投影时，需要整段移除的对方货件文字区间。
const items = [
  {
    itemId: 'ITEM-SHEN-RING',
    alias: '货件甲',
    canonicalLabel: '沈玉珍的金镶玉戒指',
    ownerIdentityIds: ['ID-SHEN', 'ID-ACCT-SHEN', 'ID-PHONE-SHEN', 'ID-CERT-58'],
    attributes: { partDescription: '金镶玉戒指', material: '和田玉（软玉）', weightText: '3.26克', weightMg: 3260 },
    ranges: [
      { sourceId: 'intake', quote: '沈玉珍，联系电话13802617049，送检两件：沈玉珍的金镶玉戒指，主石和田玉，配石锆石，重量3.26克；' },
      { sourceId: 'intake', quote: 'NGTC-20261207-0058、' },
      { sourceId: 'recon-note', quote: '经逐件比对：NGTC-20261207-0058 与登记中“沈玉珍的金镶玉戒指”为同一件，重量3.26克一致；' }
    ]
  },
  {
    itemId: 'ITEM-ZHOU-NECKLACE',
    alias: '货件乙',
    canonicalLabel: '周明远的铂金项链',
    ownerIdentityIds: ['ID-ZHOU', 'ID-PHONE-ZHOU', 'ID-CERT-59'],
    attributes: { partDescription: '铂金项链', material: '翡翠', weightText: '7.80克', weightMg: 7800 },
    ranges: [
      { sourceId: 'intake', quote: '；周明远，联系电话13911772260，送检一件：周明远的铂金项链，主石翡翠，配石蓝色蓝宝石，重量7.80克。' },
      { sourceId: 'intake', quote: '、NGTC-20261207-0059' },
      { sourceId: 'recon-note', quote: 'NGTC-20261207-0059 与“周明远的铂金项链”为同一件，重量7.80克一致。' }
    ]
  }
].map((item) => ({
  ...item,
  ranges: item.ranges.map((range) => ({ ...range, ...ref(range.sourceId, range.quote, `range ${item.itemId}`) }))
}));

const identities = [
  { identityId: 'ID-SHEN', class: 'merchant-name', values: ['沈玉珍'], itemId: 'ITEM-SHEN-RING' },
  { identityId: 'ID-ZHOU', class: 'merchant-name', values: ['周明远'], itemId: 'ITEM-ZHOU-NECKLACE' },
  { identityId: 'ID-LIN', class: 'inspector-name', values: ['林慧'] },
  { identityId: 'ID-ZHAO', class: 'inspector-name', values: ['赵启铭'] },
  { identityId: 'ID-PHONE-SHEN', class: 'phone', values: ['13802617049'], itemId: 'ITEM-SHEN-RING' },
  { identityId: 'ID-PHONE-ZHOU', class: 'phone', values: ['13911772260'], itemId: 'ITEM-ZHOU-NECKLACE' },
  { identityId: 'ID-CERT-58', class: 'certificate-no', values: ['NGTC-20261207-0058'], itemId: 'ITEM-SHEN-RING' },
  { identityId: 'ID-CERT-59', class: 'certificate-no', values: ['NGTC-20261207-0059'], itemId: 'ITEM-ZHOU-NECKLACE' },
  { identityId: 'ID-ACCT-SHEN', class: 'account', values: ['shen_yuzhen'], itemId: 'ITEM-SHEN-RING' }
];

const evidence = [
  { evidenceId: 'EV-INTAKE-SHEN-CLAUSE', sourceId: 'intake', role: 'item-description', itemId: 'ITEM-SHEN-RING',
    ...ref('intake', '沈玉珍的金镶玉戒指，主石和田玉，配石锆石，重量3.26克', 'EV-INTAKE-SHEN-CLAUSE') },
  { evidenceId: 'EV-INTAKE-ZHOU-CLAUSE', sourceId: 'intake', role: 'item-description', itemId: 'ITEM-ZHOU-NECKLACE',
    ...ref('intake', '周明远的铂金项链，主石翡翠，配石蓝色蓝宝石，重量7.80克', 'EV-INTAKE-ZHOU-CLAUSE') },
  { evidenceId: 'EV-LIST-SHEN-MAT', sourceId: 'listing-shen', role: 'material-measure', itemId: 'ITEM-SHEN-RING',
    ...ref('listing-shen', '主石和田玉，配石锆石，重量约3.26克', 'EV-LIST-SHEN-MAT') },
  { evidenceId: 'EV-CERT58-MAT', sourceId: 'cert-58', role: 'material-measure', itemId: 'ITEM-SHEN-RING',
    ...ref('cert-58', '主石为和田玉（软玉），质量3.26克；配石为锆石', 'EV-CERT58-MAT') },
  { evidenceId: 'EV-CERT59-MAT', sourceId: 'cert-59', role: 'material-measure', itemId: 'ITEM-ZHOU-NECKLACE',
    ...ref('cert-59', '主石为翡翠，质量7.80克；配石为蓝色蓝宝石', 'EV-CERT59-MAT') },
  { evidenceId: 'EV-RECON-58', sourceId: 'recon-note', role: 'identity-link', itemId: 'ITEM-SHEN-RING',
    ...ref('recon-note', 'NGTC-20261207-0058 与登记中“沈玉珍的金镶玉戒指”为同一件，重量3.26克一致', 'EV-RECON-58') },
  { evidenceId: 'EV-RECON-59', sourceId: 'recon-note', role: 'identity-link', itemId: 'ITEM-ZHOU-NECKLACE',
    ...ref('recon-note', 'NGTC-20261207-0059 与“周明远的铂金项链”为同一件，重量7.80克一致', 'EV-RECON-59') }
];

const conclusions = [
  {
    conclusionId: 'C-SHEN-MAT', itemId: 'ITEM-SHEN-RING', kind: 'material-weight',
    statement: '沈玉珍的金镶玉戒指主石为和田玉（软玉），重量3.26克，收样登记、商家文案与证书三处一致。',
    verdict: 'supported',
    supports: [
      { evidenceId: 'EV-INTAKE-SHEN-CLAUSE', basis: 'substantive' },
      { evidenceId: 'EV-LIST-SHEN-MAT', basis: 'substantive' },
      { evidenceId: 'EV-CERT58-MAT', basis: 'substantive' }
    ]
  },
  {
    conclusionId: 'C-ZHOU-MAT', itemId: 'ITEM-ZHOU-NECKLACE', kind: 'material-weight',
    statement: '周明远的铂金项链主石为翡翠，重量7.80克，收样登记与证书一致。',
    verdict: 'supported',
    supports: [
      { evidenceId: 'EV-INTAKE-ZHOU-CLAUSE', basis: 'substantive' },
      { evidenceId: 'EV-CERT59-MAT', basis: 'substantive' }
    ]
  },
  {
    conclusionId: 'C-SHEN-CERT-MATCH', itemId: 'ITEM-SHEN-RING', kind: 'identity-correspondence',
    statement: '证书 NGTC-20261207-0058 与沈玉珍送检的金镶玉戒指为同一件，且主石材质均为和田玉。',
    verdict: 'supported',
    supports: [
      { evidenceId: 'EV-RECON-58', basis: 'identification' },
      { evidenceId: 'EV-LIST-SHEN-MAT', basis: 'substantive' },
      { evidenceId: 'EV-CERT58-MAT', basis: 'substantive' }
    ]
  },
  {
    conclusionId: 'C-ZHOU-CERT-MATCH', itemId: 'ITEM-ZHOU-NECKLACE', kind: 'identity-correspondence',
    statement: '证书 NGTC-20261207-0059 与周明远送检的铂金项链为同一件，且主石材质均为翡翠。',
    verdict: 'supported',
    supports: [
      { evidenceId: 'EV-RECON-59', basis: 'identification' },
      { evidenceId: 'EV-INTAKE-ZHOU-CLAUSE', basis: 'substantive' },
      { evidenceId: 'EV-CERT59-MAT', basis: 'substantive' }
    ]
  },
  {
    conclusionId: 'C-LINK-58', itemId: 'ITEM-SHEN-RING', kind: 'identity-link-only',
    statement: '核对确认：NGTC-20261207-0058 就是沈玉珍名下那枚金镶玉戒指的证书。',
    verdict: 'supported',
    supports: [
      { evidenceId: 'EV-RECON-58', basis: 'identification' }
    ]
  },
  {
    conclusionId: 'C-LINK-59', itemId: 'ITEM-ZHOU-NECKLACE', kind: 'identity-link-only',
    statement: '核对确认：NGTC-20261207-0059 就是周明远名下那条铂金项链的证书。',
    verdict: 'supported',
    supports: [
      { evidenceId: 'EV-RECON-59', basis: 'identification' }
    ]
  }
];

const evidencePackage = {
  format: 'scoped-evidence-package-1',
  packageId: 'EVPQ-20261207-005-008',
  revision: '2026-12-08',
  caseId: 'PQ-20261207-005-008',
  title: '质检室范围分发证据包（合成样本：同段两件以姓名区分）',
  coordinateUnit: 'utf16-code-unit-half-open',
  sources,
  identities,
  items,
  evidence,
  conclusions,
  relations: [
    {
      relationId: 'REL-INTAKE-PAIR',
      type: 'same-paragraph-item-distinction',
      sourceId: 'intake',
      itemIds: ['ITEM-SHEN-RING', 'ITEM-ZHOU-NECKLACE'],
      discriminatorIdentityIds: ['ID-SHEN', 'ID-ZHOU'],
      note: '同一段收样登记中，两个商家姓名分别作为两件货的区分依据，各自绑定部件描述与重量。'
    },
    {
      relationId: 'REL-RECON-PAIR',
      type: 'same-paragraph-item-distinction',
      sourceId: 'recon-note',
      itemIds: ['ITEM-SHEN-RING', 'ITEM-ZHOU-NECKLACE'],
      discriminatorIdentityIds: ['ID-CERT-58', 'ID-SHEN', 'ID-CERT-59', 'ID-ZHOU'],
      note: '同一段核对备注中，证书编号与姓名共同把两句比对分别绑定到两件货。'
    }
  ]
};

const policyDoc = {
  format: 'scoped-scope-policy-1',
  revision: 'policy-v1',
  maskLabels: {
    'merchant-name': '【商家姓名】',
    'inspector-name': '【检测人员】',
    phone: '【电话号码】',
    'certificate-no': '【证书编号】',
    account: '【商家账号】'
  },
  scopes: [
    {
      scopeId: 'internal',
      title: '质检授权内部范围',
      audience: 'qc-authorized',
      itemAccess: 'all',
      revealClasses: ['merchant-name', 'inspector-name', 'phone', 'certificate-no', 'account'],
      aliasMerchantNames: false,
      traceAuthorized: true
    },
    {
      scopeId: 'cs',
      title: '客服核对范围',
      audience: 'customer-service',
      itemAccess: 'all',
      revealClasses: [],
      aliasMerchantNames: true,
      traceAuthorized: false
    },
    {
      scopeId: 'merchant-shen',
      title: '沈玉珍商家自查范围（仅货件甲）',
      audience: 'merchant-owner',
      itemAccess: ['ITEM-SHEN-RING'],
      revealClasses: [],
      aliasMerchantNames: true,
      traceAuthorized: false
    },
    {
      scopeId: 'merchant-zhou',
      title: '周明远商家自查范围（仅货件乙）',
      audience: 'merchant-owner',
      itemAccess: ['ITEM-ZHOU-NECKLACE'],
      revealClasses: [],
      aliasMerchantNames: true,
      traceAuthorized: false
    }
  ]
};

// 派生材料里的证据编号按证据数组全局顺序编号 E-01..E-07，跨范围保持稳定（被投影/遮蔽的编号留缺）。
const reviewCs = {
  format: 'scoped-review-request-1',
  reviewer: 'cs-agent-07',
  submittedAt: '2026-12-08T10:15:00+08:00',
  decisions: [
    { conclusionId: 'C-SHEN-MAT', outcome: 'confirm', reason: '派生位置 E-01/E-03/E-04 切片均与可见文字一致，材质与重量相互印证。', evidence: ['E-01', 'E-03', 'E-04'] },
    { conclusionId: 'C-ZHOU-MAT', outcome: 'confirm', reason: 'E-02 与 E-05 的部件、材质、重量位置可核对一致。', evidence: ['E-02', 'E-05'] },
    { conclusionId: 'C-SHEN-CERT-MATCH', outcome: 'confirm', reason: '身份对应依据在本范围已遮蔽，但 E-03/E-04 两份独立材质证据仍支持材质结论。', evidence: ['E-03', 'E-04'] },
    { conclusionId: 'C-ZHOU-CERT-MATCH', outcome: 'confirm', reason: '身份对应依据已遮蔽，E-02/E-05 独立证据可复核材质结论。', evidence: ['E-02', 'E-05'] }
  ]
};

const reviewMerchantShen = {
  format: 'scoped-review-request-1',
  reviewer: 'merchant-shen-self',
  submittedAt: '2026-12-08T11:02:00+08:00',
  decisions: [
    { conclusionId: 'C-SHEN-MAT', outcome: 'confirm', reason: '本人材料中货件甲的描述、文案与证书位置均可逐字核对。', evidence: ['E-01', 'E-03', 'E-04'] },
    { conclusionId: 'C-SHEN-CERT-MATCH', outcome: 'cannot-verify', reason: '证书编号与姓名对应关系在本人外发版本中被遮蔽，无法仅凭该材料确认对应关系；材质部分由 E-03/E-04 支持。', evidence: ['E-03', 'E-04'] }
  ]
};

writeFileSync(resolve(outDir, 'evidence-package.json'), JSON.stringify(evidencePackage, null, 2) + '\n', { mode: 0o644 });
writeFileSync(resolve(outDir, 'scope-policy.json'), JSON.stringify(policyDoc, null, 2) + '\n', { mode: 0o644 });
writeFileSync(resolve(outDir, 'review-cs.json'), JSON.stringify(reviewCs, null, 2) + '\n', { mode: 0o644 });
writeFileSync(resolve(outDir, 'review-merchant-shen.json'), JSON.stringify(reviewMerchantShen, null, 2) + '\n', { mode: 0o644 });
console.log('wrote scoped fixtures:', evidencePackage.packageId,
  `sources=${sources.length} identities=${identities.length} items=${items.length} evidence=${evidence.length} conclusions=${conclusions.length}`);
