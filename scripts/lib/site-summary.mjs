/** Shared, source-labelled summaries for README and Pages. A probe never verifies a promotion. */
export const summaryCopy = (lang = 'zh') => lang === 'en' ? {
  search: 'Search & filter services →', feedback: 'Report an issue',
  gate: 'Recorded requirements', review: 'Manual review', noReview: 'Manual review date not recorded',
  blocked: 'Probe restricted', unknown: 'Not probed', reachable: 'Reachable', down: 'Probe failed',
  carried: 'Previous availability record', probe: 'Probe', reused: 'Some data carried over from',
  unknownData: 'Some data carried over; source date unknown', oldReview: 'review due',
  dashboard: 'Access via dashboard',
} : {
  search: '搜索 / 筛选平台 →', feedback: '反馈失效 / 纠错',
  gate: '登记门槛', review: '人工核对', noReview: '未登记人工核对日期',
  blocked: '探测受限', unknown: '尚未探测', reachable: '可达', down: '探测异常',
  carried: '沿用在线记录', probe: '探测', reused: '部分数据沿用自',
  unknownData: '部分数据沿用旧值，来源日期未知', oldReview: '待复核',
  dashboard: '后台查看接入',
};

export function publishedProtocols(site) {
  return ['anthropic', 'openai'].filter((key) => Boolean(site.endpoints?.[key]));
}

export function summaryTags(site, lang = 'zh') {
  const t = summaryCopy(lang);
  const protocols = publishedProtocols(site);
  return [
    ...(protocols.includes('anthropic') ? ['Claude Code'] : []),
    ...(protocols.includes('openai') ? [lang === 'en' ? 'OpenAI API' : 'OpenAI 协议'] : []),
    ...(!protocols.length ? [t.dashboard] : []),
    ...((lang === 'en' ? site.register?.summaryEn : site.register?.summary)
      ? [`${t.gate}: ${lang === 'en' ? site.register.summaryEn : site.register.summary}`] : []),
  ];
}

const validDate = (value) => typeof value === 'string' && value.trim() && Number.isFinite(Date.parse(value));
const date = (value, time = false) => validDate(value)
  ? new Date(value).toISOString().slice(0, time ? 16 : 10).replace('T', ' ') + (time ? ' UTC' : '') : null;

export function verificationSummary(site, snap, lang = 'zh', now = Date.now()) {
  const t = summaryCopy(lang);
  const checked = date(snap?.checkedAt, true);
  const state = snap?.probeBlocked ? t.blocked : !checked ? t.unknown
    : snap.apiOk || snap.pricingOk || snap.signup?.ok ? t.reachable
      : snap.online ? t.carried : t.down;
  const review = date(site.reviewedAt);
  const reviewOld = review && now - Date.parse(review) > 90 * 86_400_000;
  return [
    `${t.probe}: ${state}${checked ? ` · ${checked}` : ''}`,
    ...(snap?.dataStale ? [date(snap.staleFrom, true)
      ? `${t.reused} ${date(snap.staleFrom, true)}` : t.unknownData] : []),
    review ? `${t.review} ${review}${reviewOld ? ` (${t.oldReview})` : ''}` : t.noReview,
  ].join(' · ');
}

export function feedbackUrl(repoUrl, site) {
  const url = new URL(`${String(repoUrl).replace(/\/$/, '')}/issues/new`);
  url.searchParams.set('template', 'site-feedback.yml');
  url.searchParams.set('title', `[纠错] ${site.name}`);
  url.searchParams.set('site', `${site.name} (${site.id})`);
  return url.href;
}
