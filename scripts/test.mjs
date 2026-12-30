#!/usr/bin/env node
/**
 * 零依赖单测：node scripts/test.mjs
 * 盯的是线上真实踩过的坑——CI 机房 IP 被 Cloudflare 拦时，页面不能退化成「异常 + 无数据」。
 */
import assert from 'node:assert';
import { mergeSnapshot, meaningful } from './lib/merge.mjs';
import { pickPreferred, staleHours, STALE_WARN_HOURS, blankSnapshot, looksFiltered, probeUrl, isHttpsUrl, fetchJson } from './lib/newapi.mjs';
import { creditPlan, usd, breakdown, perDay, auditCredits, usdTotals, othersNote } from './lib/credits.mjs';
import { PANELS, probeSite } from './lib/panels.mjs';
import { diffSite, diffSnapshots, majorOnly, priceLabel } from './lib/diff.mjs';
import { appendSample, compact, uptime, byDay, coverage, pruneHistory, EMPTY_HISTORY } from './lib/history.mjs';
import { groupByDay, renderAtom, summarize, icon } from './lib/changelog.mjs';
import { renderSitePage } from './lib/render-site-page.mjs';
import { renderComparePage, renderStatusPage, renderChangelogPage, estimateTurns } from './lib/render-aux-pages.mjs';
import { renderModelsPage } from './lib/render-models-page.mjs';
import { renderHtml } from './lib/render-html.mjs';
import { sitesApi, statusApi } from './lib/api.mjs';
import { renderReadme } from './lib/render-readme.mjs';
import { signupRoute, acceptsNew } from './lib/signup.mjs';
import { activeSites, archivedSites, archivedAt, archivedReason } from './lib/archived.mjs';
import { telegramText } from './lib/telegram.mjs';
import { publishedProtocols, summaryTags, verificationSummary, feedbackUrl } from './lib/site-summary.mjs';
import { apiKeyName, codexConfig } from './lib/setup.mjs';
import { testPublishing } from './test-publish.mjs';
import { readFileSync } from 'node:fs';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    console.error(`  ✘ ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
}

const HOUR = 3_600_000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

const OLD_GOOD = {
  id: 'agentrouter',
  checkedAt: iso(6 * HOUR),
  apiOk: true,
  pricingOk: true,
  latencyMs: 378,
  error: null,
  systemName: 'Agent Router',
  version: 'init-20260820-c6931bb5',
  registerOpen: true,
  checkinEnabled: null,
  loginMethods: ['GitHub', 'LinuxDO'],
  quotaPerUnit: 500000,
  inviteeBonusUsd: 50,
  inviterBonusUsd: 150,
  announcements: [{ id: 1, date: '2026-08-20', text: '公告' }],
  models: [{ name: 'claude-opus-4-8' }, { name: 'claude-opus-5' }, { name: 'gpt-5.6-sol' }],
  modelsSource: 'public-api',
  signup: { status: 200, ok: true, ms: 300 },
  mirrors: [{ homeUrl: 'https://ps.air-outer.com', online: true }],
  defaults: { claude: 'claude-opus-5', openai: 'gpt-5.6-sol' },
  online: true,
};

/** 模拟 Cloudflare 挑战：HTTP 200 但不是 JSON，于是所有内容字段都是空的 */
const FRESH_BLOCKED = {
  id: 'agentrouter',
  checkedAt: iso(0),
  apiOk: false,
  pricingOk: false,
  latencyMs: 1219,
  error: 'invalid json',
  systemName: null,
  version: null,
  registerOpen: null,
  checkinEnabled: null,
  loginMethods: [],
  quotaPerUnit: null,
  inviteeBonusUsd: null,
  inviterBonusUsd: null,
  announcements: [],
  models: [],
  modelsSource: 'login-required',
  defaults: { claude: null, openai: null },
  signup: { status: 200, ok: true, ms: 412 },
  mirrors: [{ homeUrl: 'https://ps.air-outer.com', online: false }],
};

console.log('mergeSnapshot：接口被拦时保住已知数据');
{
  const m = mergeSnapshot(FRESH_BLOCKED, OLD_GOOD);
  test('站名 / 版本 / 邀请额度 沿用旧值，不会变成 null', () => {
    assert.equal(m.systemName, 'Agent Router');
    assert.equal(m.version, 'init-20260820-c6931bb5');
    assert.equal(m.inviteeBonusUsd, 50);
    assert.equal(m.inviterBonusUsd, 150);
    assert.deepEqual(m.loginMethods, ['GitHub', 'LinuxDO']);
  });
  test('模型清单沿用旧值并标注 cached', () => {
    assert.equal(m.models.length, 3);
    assert.equal(m.modelsSource, 'cached');
  });
  test('默认模型按合并后的清单重算（版本最新的赢）', () => {
    assert.equal(m.defaults.claude, 'claude-opus-5');
    assert.equal(m.defaults.openai, 'gpt-5.6-sol');
  });
  test('注册页 200 → 仍算在线，不显示「异常」', () => {
    assert.equal(m.online, true);
  });
  test('探测元信息用本次的真实结果', () => {
    assert.equal(m.apiOk, false);
    assert.equal(m.error, 'invalid json');
    assert.equal(m.latencyMs, 1219);
    assert.equal(m.checkedAt, FRESH_BLOCKED.checkedAt);
    assert.equal(m.mirrors[0].online, false);
  });
  test('标记 dataStale + staleFrom 指向旧快照时间', () => {
    assert.equal(m.dataStale, true);
    assert.equal(m.staleFrom, OLD_GOOD.checkedAt);
    assert.ok(m.staleFields.includes('systemName') && m.staleFields.includes('models'));
  });
  test('6 小时内的快照不在页面上报警', () => {
    assert.equal(staleHours(m), null);
  });
  test(`超过 ${STALE_WARN_HOURS} 小时才报警，并给出小时数`, () => {
    const long = mergeSnapshot(FRESH_BLOCKED, { ...OLD_GOOD, checkedAt: iso(72 * HOUR) });
    assert.equal(staleHours(long), 72);
  });
}

console.log('mergeSnapshot：其它路径');
test('抓取成功时新值覆盖旧值，且不标 stale', () => {
  const fresh = { ...OLD_GOOD, checkedAt: iso(0), systemName: 'Agent Router 2', inviteeBonusUsd: 30, models: [{ name: 'claude-opus-5' }] };
  const m = mergeSnapshot(fresh, OLD_GOOD);
  assert.equal(m.systemName, 'Agent Router 2');
  assert.equal(m.inviteeBonusUsd, 30);
  assert.equal(m.models.length, 1);
  assert.equal(m.modelsSource, 'public-api');
  assert.equal(m.dataStale, false);
  assert.equal(m.staleFrom, null);
});
test('status 通了但 pricing 被拦：模型沿用旧值，站名用新值', () => {
  const fresh = { ...FRESH_BLOCKED, apiOk: true, error: null, systemName: 'Agent Router', inviteeBonusUsd: 50 };
  const m = mergeSnapshot(fresh, OLD_GOOD);
  assert.equal(m.online, true);
  assert.equal(m.models.length, 3);
  assert.equal(m.modelsSource, 'cached');
  assert.equal(m.dataStale, true);
});
test('首次抓取（没有旧快照）不会因为 old 缺失而炸', () => {
  const m = mergeSnapshot(FRESH_BLOCKED, undefined);
  assert.equal(m.systemName, null);
  assert.equal(m.models.length, 0);
  assert.equal(m.dataStale, false);
  assert.equal(m.defaults.claude, null);
  assert.equal(m.online, true); // 注册页可访问
});
test('注册页也不通 → 如实标记异常', () => {
  const m = mergeSnapshot({ ...FRESH_BLOCKED, signup: { status: 0, ok: false, ms: 20000, error: 'timeout' } }, OLD_GOOD);
  assert.equal(m.online, false);
  assert.equal(m.probeBlocked, false);
});

console.log('mergeSnapshot：区分「被 WAF 拦」和「站点真挂了」');
/** CI 机房 IP 的典型样子：接口和注册页一起吃 403，本机访问同一个域名全是 200 */
const ALL_403 = { ...FRESH_BLOCKED, error: 'HTTP 403', signup: { status: 403, ok: false, ms: 210 } };

test('整站 403 且上次是在线的 → 仍算在线，标 probeBlocked', () => {
  const m = mergeSnapshot(ALL_403, OLD_GOOD);
  assert.equal(m.online, true);
  assert.equal(m.probeBlocked, true);
  assert.equal(m.systemName, 'Agent Router'); // 数据照旧沿用
  assert.equal(m.dataStale, true);
});
test('429 / 503 / 挑战页同样按被拦处理', () => {
  for (const [error, signup] of [
    ['HTTP 429', { status: 429, ok: false, ms: 90 }],
    ['HTTP 503', { status: 503, ok: false, ms: 90 }],
    ['invalid json', { status: 200, ok: false, ms: 90, error: 'invalid json' }],
  ]) {
    const m = mergeSnapshot({ ...ALL_403, error, signup }, OLD_GOOD);
    assert.equal(m.online, true, error);
    assert.equal(m.probeBlocked, true, error);
  }
});
test('超时 / 连不上 / 502 是真下线，不许拿「可能被拦」兜底', () => {
  for (const [error, signup] of [
    ['timeout', { status: 0, ok: false, ms: 20000, error: 'timeout' }],
    ['HTTP 502', { status: 502, ok: false, ms: 90 }],
    ['HTTP 404', { status: 404, ok: false, ms: 90 }],
  ]) {
    const m = mergeSnapshot({ ...ALL_403, error, signup }, OLD_GOOD);
    assert.equal(m.online, false, error);
    assert.equal(m.probeBlocked, false, error);
  }
});
test('接口被拦但注册页超时 → 混着算真下线', () => {
  const m = mergeSnapshot({ ...ALL_403, signup: { status: 0, ok: false, ms: 20000, error: 'timeout' } }, OLD_GOOD);
  assert.equal(m.online, false);
  assert.equal(m.probeBlocked, false);
});
test('旧快照超过 48 小时还是只有 403 → 不再兜底，如实标异常', () => {
  const m = mergeSnapshot(ALL_403, { ...OLD_GOOD, checkedAt: iso(72 * HOUR) });
  assert.equal(m.online, false);
  assert.equal(m.probeBlocked, false);
});
test('连续被拦：staleFrom 粘在最后一次成功的时间，不跟着 checkedAt 往后跑', () => {
  const once = mergeSnapshot(ALL_403, OLD_GOOD);
  const twice = mergeSnapshot({ ...ALL_403, checkedAt: iso(0) }, once);
  assert.equal(once.staleFrom, OLD_GOOD.checkedAt);
  assert.equal(twice.staleFrom, OLD_GOOD.checkedAt);
  assert.equal(twice.online, true);
});
test('连续被拦超过 48 小时（checkedAt 每次都在刷新）→ 依旧会翻成异常', () => {
  const blockedLong = { ...OLD_GOOD, checkedAt: iso(0), online: true, staleFrom: iso(60 * HOUR), dataStale: true };
  const m = mergeSnapshot(ALL_403, blockedLong);
  assert.equal(m.online, false);
  assert.equal(m.probeBlocked, false);
  assert.equal(staleHours(m), 60);
});
test('从没成功过的站点被 403 → 没有「上次在线」可沿用，标异常', () => {
  const m = mergeSnapshot(ALL_403, undefined);
  assert.equal(m.online, false);
  assert.equal(m.probeBlocked, false);
});
test('本次探通了就不该标 probeBlocked', () => {
  assert.equal(mergeSnapshot(FRESH_BLOCKED, OLD_GOOD).probeBlocked, false); // 注册页 200
  assert.equal(mergeSnapshot({ ...OLD_GOOD, checkedAt: iso(0) }, OLD_GOOD).probeBlocked, false);
});
test('looksFiltered 只认「服务器答话了但把我们拦了」', () => {
  for (const r of [{ status: 403 }, { status: 429 }, { status: 451 }, { status: 503 }, { status: 200, error: 'invalid json' }]) {
    assert.equal(looksFiltered(r), true, JSON.stringify(r));
  }
  for (const r of [null, { ok: true, status: 200 }, { status: 0, error: 'timeout' }, { status: 502 }, { status: 404 }]) {
    assert.equal(looksFiltered(r), false, JSON.stringify(r));
  }
});

console.log('额度口径 creditPlan');
const AR = { id: 'agentrouter', name: 'AgentRouter', credits: { signup: 100, invite: 50, dailyCheckin: 25, approx: false } };
const JD = { id: 'justdowork', name: 'JustDoWork', credits: { signup: 70, invite: null, dailyCheckin: 22, approx: true } };
const RC = { id: 'rawchat', name: 'RawChat 公益站', credits: { signup: null, invite: null, dailyCheckin: null, dailyQuota: 50 } };

test('AgentRouter：100 注册 + 50 邀请 + 25 签到 = 首日 175', () => {
  const p = creditPlan(AR, OLD_GOOD);
  assert.equal(p.base, 150);
  assert.equal(p.firstDay, 175);
  assert.equal(usd(p.firstDay, p.approx), '$175');
  assert.equal(breakdown(p), '注册 $100 + 本页邀请 $50 + 首签 $25');
});
test('AgentRouter：登记的邀请额度与接口实测 $50 一致', () => {
  const p = creditPlan(AR, OLD_GOOD);
  assert.equal(p.apiInvite, 50);
  assert.equal(p.invite, p.apiInvite);
  assert.deepEqual(auditCredits([AR], { sites: [OLD_GOOD] }), []);
});
test('JustDoWork：70 + 约 22 = 首日约 92，带 ≈ 前缀', () => {
  const p = creditPlan(JD, { id: 'justdowork' });
  assert.equal(p.firstDay, 92);
  assert.equal(usd(p.firstDay, p.approx), '≈$92');
  assert.equal(breakdown(p), '注册 $70 + 首签 ≈$22');
});
test('接口把邀请额度改了 → auditCredits 告警，提醒更新登记值', () => {
  const w = auditCredits([AR], { sites: [{ ...OLD_GOOD, inviteeBonusUsd: 30 }] });
  assert.equal(w.length, 1);
  assert.match(w[0], /登记邀请额度 \$50.*返回 \$30/);
});
test('AgentRouter：签到额度是累积的，措辞是「首签」而不是「重置」', () => {
  const p = creditPlan(AR, OLD_GOOD);
  assert.equal(p.resets, false);
  assert.equal(perDay(p), '$25/天');
});
test('RawChat：每日重置额度池 $50 → 首日 $50，且说明不累积', () => {
  const p = creditPlan(RC, null);
  assert.equal(p.firstDay, 50);
  assert.equal(p.daily, 50);
  assert.equal(p.resets, true);
  assert.equal(p.base, null);
  assert.equal(perDay(p), '$50/天（重置）');
  assert.equal(breakdown(p), '每日额度池 $50（每天重置，不累积）');
});
test('dailyCheckin 与 dailyQuota 同时填 → 按签到算并告警', () => {
  const both = { id: 'both', name: 'Both', credits: { signup: 10, dailyCheckin: 5, dailyQuota: 50 } };
  const p = creditPlan(both, null);
  assert.equal(p.daily, 5);
  assert.equal(p.resets, false);
  assert.match(auditCredits([both], { sites: [] }).join(''), /口径不同/);
});
test('没填 credits 的站点不炸，只告警', () => {
  const p = creditPlan({ id: 'x', name: 'X' }, null);
  assert.equal(p.firstDay, null);
  assert.equal(usd(p.firstDay), null);
  assert.equal(breakdown(p), null);
  assert.equal(perDay(p), null);
  assert.equal(auditCredits([{ id: 'x', name: 'X' }], { sites: [] }).length, 1);
});

console.log('计价单位：积分站不能被当成美元站');
const MX = { id: 'matrix', name: 'Matrix', credits: { signup: null, invite: 600, realNameBonus: 2000, dailyCheckin: null, approx: false, unit: 'point' } };

test('Matrix：600 积分按积分显示，绝不擅自加 $', () => {
  const p = creditPlan(MX, null);
  assert.equal(p.unit, 'point');
  assert.equal(p.firstDay, 2600);
  assert.equal(usd(p.firstDay, p.approx, p.unit), '2600 积分');
  assert.equal(breakdown(p), '本页邀请 600 积分 + 实名认证 2000 积分');
  assert.equal(perDay(p), null); // 没有签到、也没有每日额度池
});
test('sources 数出首日额度由几笔钱凑成，只有一笔时页面不重复说构成', () => {
  assert.equal(creditPlan(AR, OLD_GOOD).sources, 3);
  assert.equal(creditPlan(JD, null).sources, 2);
  assert.equal(creditPlan(RC, null).sources, 1);
  assert.equal(creditPlan(MX, null).sources, 2);
  assert.equal(creditPlan({ id: 'x', name: 'X' }, null).sources, 0);
});
test('跨站合计只算美元站，积分站单独说一句', () => {
  const plans = [creditPlan(AR, OLD_GOOD), creditPlan(JD, null), creditPlan(RC, null), creditPlan(MX, null)];
  const t = usdTotals(plans);
  assert.equal(t.count, 3);
  assert.equal(t.best, 175);
  assert.equal(t.total, 175 + 92 + 50);
  assert.equal(t.resetting, true);
  assert.equal(t.others.length, 1);
  assert.equal(othersNote(t.others), 'Matrix 另发 2600 积分');
  assert.equal(othersNote([]), null);
});
test('积分站不拿接口的美元邀请额度对账，避免误报', () => {
  assert.deepEqual(auditCredits([MX], { sites: [{ id: 'matrix', inviteeBonusUsd: 30 }] }), []);
});
test('未登记的单位原样后缀显示，并告警提醒补 UNITS', () => {
  const odd = { id: 'odd', name: 'Odd', credits: { signup: 5, unit: 'ticket' } };
  assert.equal(usd(5, false, 'ticket'), '5 ticket');
  assert.match(auditCredits([odd], { sites: [] }).join(''), /不在已知单位/);
});
test('Momo Token 以 M 为单位显示，不并进美元合计', () => {
  const momo = { id: 'heymomo', name: 'Hey Momo', credits: { signup: 50, invite: 50, approx: true, unit: 'm-token' } };
  const p = creditPlan(momo, null);
  assert.equal(p.firstDay, 100);
  assert.equal(usd(p.firstDay, p.approx, p.unit), '≈100M Momo Token');
  assert.equal(usd(100, false, p.unit, 'en'), '100M Momo Tokens');
  const totals = usdTotals([p]);
  assert.equal(totals.count, 0);
  assert.equal(othersNote(totals.others), 'Hey Momo 另发 ≈100M Momo Token');
});
/** 熊猫API 的「额度」是自定义货币（🍚、quota_display_type = CUSTOM），和美元没有公开换算 */
const PANDA = { id: 'api520', name: '熊猫API', credits: { signup: 100, invite: 100, dailyCheckin: null, approx: false, unit: 'credit' } };

test('自定义货币「额度」按额度显示，不并进美元合计', () => {
  const p = creditPlan(PANDA, null);
  assert.equal(p.firstDay, 200);
  assert.equal(usd(p.firstDay, p.approx, p.unit), '200 额度');
  assert.equal(usd(280, false, 'credit', 'en'), '280 credit');
  assert.equal(breakdown(p), '注册 100 额度 + 本页邀请 100 额度');
  assert.deepEqual(auditCredits([PANDA], { sites: [] }), []); // 已登记的单位不该告警
  assert.deepEqual(usdTotals([creditPlan(AR, OLD_GOOD), p]).others.map((x) => x.firstDay), [200]);
});

/** DoCode 的「刀」是站内计价单位：面板 price=0.02（1 元 = 50 刀），和 ¥7.3 ≈ $1 的站差两个数量级 */
const DC = { id: 'docode', name: 'DoCode', credits: { signup: 50, invite: 250, dailyCheckin: null, approx: false, unit: 'site-usd' } };

test('站内刀按「站内刀」显示，不加 $、不并进美元合计', () => {
  const p = creditPlan(DC, null);
  assert.equal(p.firstDay, 300);
  assert.equal(usd(p.firstDay, p.approx, p.unit), '300 站内刀');
  assert.equal(breakdown(p), '注册 50 站内刀 + 本页邀请 250 站内刀');
  const t = usdTotals([creditPlan(AR, OLD_GOOD), creditPlan(DC, null)]);
  assert.equal(t.count, 1);
  assert.equal(t.total, 175); // 300 站内刀不许加进来
  assert.equal(othersNote(t.others), 'DoCode 另发 300 站内刀');
  assert.deepEqual(auditCredits([DC], { sites: [] }), []); // 已登记的单位不该告警
});
test('新收录事件按站点自己的单位写额度，不硬拼 $', () => {
  const [ev] = diffSnapshots({ sites: [] }, { generatedAt: iso(0), sites: [{ id: 'docode' }] }, [DC]);
  assert.equal(ev.text, '新收录 DoCode：注册送 50 站内刀，邀请再加 250 站内刀');
});
test('移除收录时用上一版快照自报的站名，别把 slug 写进日志', () => {
  const prev = { generatedAt: iso(0), sites: [{ id: 'chuan', systemName: '启源星', online: true }] };
  const [ev] = diffSnapshots(prev, { generatedAt: iso(1), sites: [] }, []);
  assert.equal(ev.type, 'site_removed');
  assert.equal(ev.siteName, '启源星');
  assert.equal(ev.text, '移除收录 启源星');
});

console.log('vibe-code 面板（Codex 公益站，接口不是 New API）');
/** 2026-08-21 从 new.sharedchat.cc 实测抓到的返回体 */
const VC_SITE = { id: 'rawchat', panel: 'vibecode', statusApi: 'https://new.sharedchat.cc/frontend-api/getConfig' };
const VC_CONFIG = {
  code: 1,
  msg: 'success',
  data: { siteName: 'RawChat公益站', siteType: 'codex', isAuth: false, isAuthClaude: false, isAuthCodex: true, isAuthGemini: false },
};
const VC_LOGIN = {
  code: 1,
  msg: 'success',
  data: {
    notice: '  每日 0 点重置额度  ',
    isEnableRegister: true,
    isEnableMailRegister: true,
    isEnableGitHubLogin: false,
    isEnableLinuxDoLogin: false,
    siteName: 'RawChat公益站',
    backendVersion: '1.0.0.0',
  },
};
const vcFetch = (map) => async (url) => map[String(url)] ?? { ok: false, error: 'unreachable' };
const VC_OK = vcFetch({
  'https://new.sharedchat.cc/frontend-api/getConfig': { ok: true, status: 200, ms: 587, json: VC_CONFIG },
  'https://new.sharedchat.cc/frontend-api/getLoginConfig': { ok: true, status: 200, ms: 431, json: VC_LOGIN },
});
const VC_CLOSED = { ok: true, status: 200, ms: 300, json: { code: 0, msg: '该接口未接入公益站独立网关，旧转发链路已关闭', data: null } };

// 探测本身是异步的，先在顶层 await 出结果，断言保持同步，测试运行器就不用管 Promise
const vcGood = await probeSite(VC_SITE, VC_OK);
const vcClosed = await probeSite(VC_SITE, vcFetch({
  'https://new.sharedchat.cc/frontend-api/getConfig': VC_CLOSED,
  'https://new.sharedchat.cc/frontend-api/getLoginConfig': VC_CLOSED,
}));
const vcUnreachable = await probeSite(VC_SITE, vcFetch({}));

test('站名 / 版本 / 注册开关 / 登录方式 / 已开放服务 都取到了', () => {
  assert.equal(vcGood.apiOk, true);
  assert.equal(vcGood.error, null);
  assert.equal(vcGood.systemName, 'RawChat公益站');
  assert.equal(vcGood.version, '1.0.0.0');
  assert.equal(vcGood.registerOpen, true);
  assert.deepEqual(vcGood.loginMethods, ['邮箱']);
  assert.deepEqual(vcGood.services, ['Codex']);
  assert.equal(vcGood.latencyMs, 587);
});
test('站内公告取自 notice，模型清单为空且标注需登录', () => {
  assert.deepEqual(vcGood.announcements, [{ id: null, date: null, text: '每日 0 点重置额度' }]);
  assert.deepEqual(vcGood.models, []);
  assert.equal(vcGood.modelsSource, 'login-required');
});
test('快照字段集合与 New API 面板完全一致（否则 merge 会漏字段）', () => {
  assert.deepEqual(Object.keys(vcGood).sort(), Object.keys(blankSnapshot(VC_SITE, {})).sort());
});
test('HTTP 200 但 code=0（接口未开放）→ 不当数据用，如实报错', () => {
  assert.equal(vcClosed.apiOk, false);
  assert.match(vcClosed.error, /旧转发链路已关闭/);
  assert.equal(vcClosed.systemName, null);
  assert.deepEqual(vcClosed.services, []);
});
test('vibe-code 接口被拦时，也走同一套字段级合并保住旧数据', () => {
  const m = mergeSnapshot({ ...vcUnreachable, signup: { status: 200, ok: true, ms: 210 } }, vcGood);
  assert.equal(m.online, true);
  assert.equal(m.systemName, 'RawChat公益站');
  assert.deepEqual(m.services, ['Codex']);
  assert.equal(m.dataStale, true);
});
test('panel 缺省是 newapi，未知 panel 直接报错而不是静默出空页', () => {
  assert.equal(PANELS.newapi.name, 'probeNewApi');
  assert.equal(PANELS.vibecode.name, 'probeVibeCode');
  assert.equal(PANELS.matrix.name, 'probeMatrix');
  assert.throws(() => probeSite({ id: 'z', panel: 'nope' }), /未知的面板类型/);
});

console.log('matrix 面板（公开接口只有一个健康检查，其余一律不猜）');
/** 2026-08-26 从 matrix.mzsjai.com/api/health 实测抓到的返回体 */
const MX_SITE = { id: 'matrix', panel: 'matrix', statusApi: 'https://matrix.mzsjai.com/api/health' };
const MX_HEALTH = { status: 'ok', timestamp: '2026-08-26T11:19:00.504Z' };
const mxFetch = (res) => async (url) => (String(url) === MX_SITE.statusApi ? res : { ok: false, error: 'unreachable' });

const mxGood = await probeSite(MX_SITE, mxFetch({ ok: true, status: 200, ms: 264, json: MX_HEALTH }));
const mxDegraded = await probeSite(MX_SITE, mxFetch({ ok: true, status: 200, ms: 311, json: { status: 'degraded' } }));
const mxNoField = await probeSite(MX_SITE, mxFetch({ ok: true, status: 200, ms: 120, json: { hello: 1 } }));
const mxDown = await probeSite(MX_SITE, mxFetch({ ok: false, status: 0, ms: 20_000, error: 'timeout' }));

test('health 返回 status=ok → apiOk，延迟如实记录', () => {
  assert.equal(mxGood.apiOk, true);
  assert.equal(mxGood.error, null);
  assert.equal(mxGood.latencyMs, 264);
});
test('接口给不出的字段一律留空，不从 sites.json 倒灌假装是探测结果', () => {
  assert.equal(mxGood.systemName, null);
  assert.equal(mxGood.version, null);
  assert.equal(mxGood.registerOpen, null);
  assert.equal(mxGood.checkinEnabled, null);
  assert.equal(mxGood.inviteeBonusUsd, null);
  assert.deepEqual(mxGood.loginMethods, []);
  assert.deepEqual(mxGood.models, []);
  assert.equal(mxGood.modelsSource, 'login-required');
  assert.equal(mxGood.pricingOk, false);
});
test('后端自报 degraded / 缺 status 字段 → 不当在线用，原因写进 error', () => {
  assert.equal(mxDegraded.apiOk, false);
  assert.match(mxDegraded.error, /degraded/);
  assert.equal(mxNoField.apiOk, false);
  assert.match(mxNoField.error, /没有 status 字段/);
});
test('连不上就是连不上，错误原样带出来', () => {
  assert.equal(mxDown.apiOk, false);
  assert.equal(mxDown.error, 'timeout');
  assert.equal(mxDown.latencyMs, 20_000);
});
test('matrix 快照字段集合与 New API 面板完全一致（否则 merge 会漏字段）', () => {
  assert.deepEqual(Object.keys(mxGood).sort(), Object.keys(blankSnapshot(MX_SITE, {})).sort());
});
test('health 挂了但注册页 200 → 页面仍算在线，不误报异常', () => {
  const m = mergeSnapshot({ ...mxDown, signup: { status: 200, ok: true, ms: 180 } }, mxGood);
  assert.equal(m.online, true);
  assert.equal(m.apiOk, false);
  assert.equal(m.error, 'timeout');
});

/**
 * relay 面板探针假数据：这里不需要真实域名，rlFetch 只认 RL_SITE.statusApi；
 * 用例覆盖 401/200/500/超时/403 五种分支。
 */
const RL_SITE = { id: 'relay-fixture', panel: 'relay', statusApi: 'https://relay-fixture.test/api/status' };
const rlFetch = (res) => async (url) => (String(url) === RL_SITE.statusApi ? res : { status: 0, ok: false, error: 'unreachable' });

const rlKeyRequired = await probeSite(RL_SITE, rlFetch({ status: 401, ok: false, ms: 233, attempts: 1 }));
const rlOpen = await probeSite(RL_SITE, rlFetch({ status: 200, ok: true, ms: 180, attempts: 1 }));
const rl500 = await probeSite(RL_SITE, rlFetch({ status: 500, ok: false, ms: 90, attempts: 1 }));
const rlDown = await probeSite(RL_SITE, rlFetch({ status: 0, ok: false, ms: 20_000, error: 'timeout', attempts: 3 }));
const rlBlocked = await probeSite(RL_SITE, rlFetch({ status: 403, ok: false, ms: 140, attempts: 1 }));

test('401 是中转口的预期答案，算活着而不是算失败', () => {
  assert.equal(rlKeyRequired.apiOk, true);
  assert.equal(rlKeyRequired.error, null);
  assert.equal(rlKeyRequired.latencyMs, 233);
  assert.equal(rlOpen.apiOk, true);
});
test('relay 探到的东西只有「活着 + 延迟」，其余字段一律留空', () => {
  assert.equal(rlKeyRequired.systemName, null);
  assert.equal(rlKeyRequired.version, null);
  assert.equal(rlKeyRequired.registerOpen, null);
  assert.equal(rlKeyRequired.checkinEnabled, null);
  assert.equal(rlKeyRequired.inviteeBonusUsd, null);
  assert.deepEqual(rlKeyRequired.models, []);
  assert.equal(rlKeyRequired.modelsSource, 'login-required');
  assert.equal(rlKeyRequired.pricingOk, false);
});
test('500 / 超时如实报错，403 留给 merge 判「被 WAF 拦」而不是在这里吞掉', () => {
  assert.equal(rl500.apiOk, false);
  assert.equal(rl500.error, 'HTTP 500');
  assert.equal(rlDown.apiOk, false);
  assert.equal(rlDown.error, 'timeout');
  assert.equal(rlBlocked.apiOk, false);
  assert.equal(rlBlocked.error, 'HTTP 403');
  assert.equal(looksFiltered({ ok: false, status: 403 }), true);
});
test('relay 快照字段集合与 New API 面板完全一致（否则 merge 会漏字段）', () => {
  assert.deepEqual(Object.keys(rlKeyRequired).sort(), Object.keys(blankSnapshot(RL_SITE, {})).sort());
});
test('panel 注册表里有 relay，缺省仍是 newapi', () => {
  assert.equal(PANELS.relay.name, 'probeRelay');
});

console.log('tabitoken：按次计费的 New API 站（model_price，不是倍率）');
/**
 * 2026-08-30 从 tabitoken.com 实测抓到的返回体（status 只留探测会读的字段）。
 * 这个站是「按次计费」的典型：quota_type=1 + model_price，model_ratio 与 completion_ratio 全是 0，
 * 倍率照抄接口就等于在页面上写「免费」，所以这里把 fixedPrice 钉死。
 */
const TB_SITE = {
  id: 'tabitoken',
  name: 'TaBiAI',
  panel: 'newapi',
  statusApi: 'https://tabitoken.com/api/status',
  pricingApi: 'https://tabitoken.com/api/pricing',
  credits: { signup: 100, invite: 20, dailyCheckin: null, approx: false },
};
const TB_STATUS = {
  success: true,
  data: {
    system_name: 'TaBiAI',
    version: 'init-20260817-f880a343',
    register_enabled: true,
    password_register_enabled: false,
    password_login_enabled: true,
    github_oauth: true,
    linuxdo_oauth: false,
    discord_oauth: false,
    telegram_oauth: false,
    wechat_login: false,
    oidc_enabled: false,
    passkey_login: false,
    checkin_enabled: true,
    quota_per_unit: 500000,
    turnstile_check: true,
    price: 7.3,
    announcements: [],
  },
};
const tbModel = (name, price) => ({
  model_name: name,
  quota_type: 1,
  model_ratio: 0,
  model_price: price,
  completion_ratio: 0,
  enable_groups: ['vip', 'default'],
  supported_endpoint_types: ['anthropic', 'openai'],
});
const TB_PRICING = {
  success: true,
  data: [
    tbModel('claude-opus-5-thinking', 0.8),
    tbModel('claude-opus-5', 0.8),
    tbModel('claude-opus-4-8', 0.5),
    tbModel('claude-opus-4-8-thinking', 0.5),
  ],
};
const tb = await probeSite(
  TB_SITE,
  vcFetch({
    'https://tabitoken.com/api/status': { ok: true, status: 200, ms: 431, json: TB_STATUS },
    'https://tabitoken.com/api/pricing': { ok: true, status: 200, ms: 288, json: TB_PRICING },
  }),
);

test('站名 / 版本 / 签到开关 / 登录方式 都按接口原样取到', () => {
  assert.equal(tb.apiOk, true);
  assert.equal(tb.pricingOk, true);
  assert.equal(tb.systemName, 'TaBiAI');
  assert.equal(tb.version, 'init-20260817-f880a343');
  assert.equal(tb.registerOpen, true);
  assert.equal(tb.passwordRegister, false); // 只能 GitHub 授权注册
  assert.equal(tb.checkinEnabled, true);
  assert.deepEqual(tb.loginMethods, ['GitHub', '账号密码']);
  assert.equal(tb.quotaPerUnit, 500000);
  assert.equal(tb.latencyMs, 431);
});
test('接口没给 quota_for_invitee → 邀请额度留 null，不拿 sites.json 的 $20 冒充探测值', () => {
  assert.equal(tb.inviteeBonusUsd, null);
  assert.equal(tb.inviterBonusUsd, null);
  assert.equal(creditPlan(TB_SITE, tb).apiInvite, null);
  assert.deepEqual(auditCredits([TB_SITE], { sites: [tb] }), []); // 拿不到实测值就不该报「不一致」
});
test('注册 $100 + 本页邀请 $20 = 首日 $120，签到金额未公示所以不进合计', () => {
  const p = creditPlan(TB_SITE, tb);
  assert.equal(p.firstDay, 120);
  assert.equal(usd(p.firstDay, p.approx), '$120');
  assert.equal(breakdown(p), '注册 $100 + 本页邀请 $20');
  assert.equal(p.daily, null);
  assert.equal(perDay(p), null);
});
test('4 个模型都是按次计价：fixedPrice 有值，per-1M 单价一律 null', () => {
  assert.equal(tb.models.length, 4);
  const byName = new Map(tb.models.map((m) => [m.name, m]));
  assert.deepEqual([...byName.keys()], ['claude-opus-4-8', 'claude-opus-4-8-thinking', 'claude-opus-5', 'claude-opus-5-thinking']);
  for (const [name, price] of [
    ['claude-opus-5', 0.8],
    ['claude-opus-5-thinking', 0.8],
    ['claude-opus-4-8', 0.5],
    ['claude-opus-4-8-thinking', 0.5],
  ]) {
    const m = byName.get(name);
    assert.equal(m.fixedPrice, price, name);
    assert.equal(m.inputPerMTok, null, name); // ratio 0 换算出的 $0 是假的，必须留空
    assert.equal(m.outputPerMTok, null, name);
    assert.equal(m.ratio, 0, name);
    assert.deepEqual(m.protocols, ['anthropic', 'openai'], name);
    assert.deepEqual(m.groups, ['vip', 'default'], name);
  }
});
test('示例配置的默认模型取版本最新的 opus-5，两个协议都不许退回字母序第一个', () => {
  assert.equal(tb.defaults.claude, 'claude-opus-5');
  // 全站只有 claude-*，OpenAI 协议没有 gpt 系可挑；兜底若用 models[0] 会得到 claude-opus-4-8
  assert.equal(tb.defaults.openai, 'claude-opus-5');
});
test('tabitoken 快照字段集合与面板骨架完全一致', () => {
  assert.deepEqual(Object.keys(tb).sort(), Object.keys(blankSnapshot(TB_SITE, {})).sort());
});

// 只有 /api/pricing 吃了 403（机房 IP 的常见样子），status 照常通
const tbPricingBlocked = await probeSite(
  TB_SITE,
  vcFetch({
    'https://tabitoken.com/api/status': { ok: true, status: 200, ms: 402, json: TB_STATUS },
    'https://tabitoken.com/api/pricing': { ok: false, status: 403, ms: 190, error: 'HTTP 403' },
  }),
);
const TB_OLD = { ...tb, checkedAt: iso(6 * HOUR), online: true, signup: { status: 200, ok: true, ms: 240 } };
const tbMerged = mergeSnapshot({ ...tbPricingBlocked, signup: { status: 200, ok: true, ms: 260 } }, TB_OLD);

test('pricing 被拦时，按次价格沿用旧快照而不是变成空表', () => {
  assert.equal(tbMerged.models.length, 4);
  assert.equal(tbMerged.models[0].name, 'claude-opus-4-8');
  assert.equal(tbMerged.models[0].fixedPrice, 0.5);
  assert.equal(tbMerged.modelsSource, 'cached');
  assert.equal(tbMerged.online, true);
  assert.equal(tbMerged.dataStale, true);
  assert.equal(tbMerged.staleFrom, TB_OLD.checkedAt);
});
test('合并后重算默认模型，仍然是 opus-5（merge 的兜底也不许退回字母序）', () => {
  assert.equal(tbMerged.defaults.claude, 'claude-opus-5');
  assert.equal(tbMerged.defaults.openai, 'claude-opus-5');
});

console.log('工具函数');
test('meaningful 认得空值', () => {
  for (const v of [null, undefined, '', '   ', [], {}, { a: null }]) assert.equal(meaningful(v), false, JSON.stringify(v));
  for (const v of [0, false, 'x', [1], { a: 1 }]) assert.equal(meaningful(v), true, JSON.stringify(v));
});
test('pickPreferred 按数字段比大小，不是字典序', () => {
  const ms = [{ name: 'claude-opus-4-8' }, { name: 'claude-opus-5' }, { name: 'claude-sonnet-4-5' }];
  assert.equal(pickPreferred(ms, /^claude/i), 'claude-opus-5');
  assert.equal(pickPreferred([], /^claude/i), null);
});

// Node 14 兼容：probeUrl 调用链里会用到 AbortSignal / Headers
if (typeof globalThis.AbortSignal === 'undefined') {
  globalThis.AbortSignal = class AbortSignal {
    constructor() { this.aborted = false; }
    static timeout() { return { aborted: false }; }
  };
}
if (typeof globalThis.Headers === 'undefined') {
  globalThis.Headers = function Headers() { return {}; };
}
if (typeof globalThis.fetch === 'undefined') {
  globalThis.fetch = async () => ({ ok: true, status: 200, headers: new globalThis.Headers(), url: '' });
}
console.log('注册页探测（online 有一半靠它，不能被网络抖动带偏）');
// 前两次连接层面失败、第三次才通：本机与 CI 都见过，注册页不该因此判成 HTTP 0
let flakyCalls = 0;
const flakyProbe = await probeUrl('https://example.test/sign-up', {
  backoffMs: 0,
  fetchImpl: async () => {
    flakyCalls += 1;
    if (flakyCalls < 3) throw new Error('connect EADDRNOTAVAIL 198.18.0.5:443');
    return { status: 200, ok: true };
  },
});
// 服务器答话了就是答话了：403 是 looksFiltered 判「被拦而非下线」的依据，不许被重试抹掉
let blockedCalls = 0;
const blockedProbe = await probeUrl('https://example.test/sign-up', {
  backoffMs: 0,
  fetchImpl: async () => {
    blockedCalls += 1;
    return { status: 403, ok: false };
  },
});
let deadCalls = 0;
const deadProbe = await probeUrl('https://example.test/sign-up', {
  backoffMs: 0,
  fetchImpl: async () => {
    deadCalls += 1;
    throw new Error('getaddrinfo ENOTFOUND example.test');
  },
});
const emptyProbe = await probeUrl(null);

test('连接抖动会重试，第三次通了就算通', () => {
  assert.equal(flakyProbe.status, 200);
  assert.equal(flakyProbe.ok, true);
  assert.equal(flakyProbe.attempts, 3);
  assert.equal(flakyCalls, 3);
});
test('HTTP 403 原样返回且不重试，WAF 判定才不会被抹掉', () => {
  assert.equal(blockedProbe.status, 403);
  assert.equal(blockedProbe.ok, false);
  assert.equal(blockedCalls, 1);
  assert.equal(looksFiltered(blockedProbe), true);
});
test('真连不上才报 HTTP 0，且把重试次数用完', () => {
  assert.equal(deadProbe.status, 0);
  assert.equal(deadProbe.ok, false);
  assert.match(deadProbe.error, /ENOTFOUND/);
  assert.equal(deadCalls, 3);
});
test('没有 URL 就不探测', () => {
  // test() 是同步的，异步断言得在外面 await 好再进来
  assert.equal(emptyProbe, null);
});

// ──────────────────────────────────────────────────────────────────────
// 变动日志 / 历史 / 多页渲染
// ──────────────────────────────────────────────────────────────────────

/** 一份最小可用的快照，只带 diff 会看的字段 */
const snap = (over = {}) => ({
  id: 'agentrouter',
  online: true,
  probeBlocked: false,
  registerOpen: true,
  checkinEnabled: true,
  inviteeBonusUsd: 50,
  inviterBonusUsd: 50,
  models: [{ name: 'claude-opus-5', ratio: 1, inputPerMTok: 2, outputPerMTok: 10, protocols: ['Anthropic'] }],
  announcements: [],
  latencyMs: 300,
  checkedAt: iso(0),
  ...over,
});
const SITES_FIXTURE = [{ id: 'agentrouter', name: 'AgentRouter', credits: { signup: 100, invite: 50, dailyCheckin: 25 } }];
const D = (prev, next) => diffSite({ prev, next, site: SITES_FIXTURE[0], at: iso(0) });
const types = (events) => events.map((e) => e.type);

console.log('diff：只报会影响「值不值得注册」的变动');

test('每 6 小时都在动的字段不产生事件（延迟 / 探测时间 / 版本）', () => {
  assert.deepEqual(types(D(snap(), snap({ latencyMs: 999, checkedAt: iso(0), version: 'x' }))), []);
});
test('本次探测被 WAF 拦下时不报掉线：online 是沿用值，不是观测值', () => {
  assert.deepEqual(types(D(snap({ online: true }), snap({ online: false, probeBlocked: true }))), []);
});
test('上次被拦、这次探通了 → 如实报掉线，否则日志里会只有恢复没有掉线', () => {
  const prev = snap({ online: true, probeBlocked: true });
  const next = snap({ online: false, probeBlocked: false });
  assert.deepEqual(types(D(prev, next)), ['offline']);
});
test('掉线与恢复成对出现', () => {
  assert.deepEqual(types(D(snap({ online: false }), snap({ online: true }))), ['online']);
});
test('邀请注册额度变化算 major，邀请他人的奖励只算 minor', () => {
  const e1 = D(snap(), snap({ inviteeBonusUsd: 20 }));
  const e2 = D(snap(), snap({ inviterBonusUsd: 20 }));
  assert.equal(e1[0].type, 'invite_change');
  assert.equal(e1[0].severity, 'major');
  assert.equal(e2[0].type, 'inviter_change');
  assert.equal(e2[0].severity, 'minor');
});
test('接口没给邀请额度（null）不报「$50 → $null」这种假变动', () => {
  assert.deepEqual(types(D(snap(), snap({ inviteeBonusUsd: null }))), []);
});

test('模型上下线与价格变化都要认，按次计费的价格用「/ 次」口径', () => {
  const added = D(snap(), snap({ models: [...snap().models, { name: 'glm-5.3', ratio: 1 }] }));
  const gone = D(snap(), snap({ models: [] }));
  const priced = D(snap(), snap({ models: [{ name: 'claude-opus-5', inputPerMTok: 8, outputPerMTok: 40 }] }));
  assert.deepEqual(types(added), ['models_added']);
  assert.deepEqual(types(gone), ['models_removed']);
  assert.deepEqual(types(priced), ['price_change']);
  assert.match(priced[0].text, /\$2 入 \/ \$10 出（每 1M） → \$8 入 \/ \$40 出（每 1M）/);
  assert.equal(priceLabel({ fixedPrice: 0.3 }), '$0.3 / 次');
});
test('模型一次上十几个时标题不爆：超过 4 个折成「等 N 个」', () => {
  const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => ({ name, ratio: 1 }));
  const e = D(snap({ models: [] }), snap({ models: many }));
  assert.match(e[0].text, /等 6 个/);
});
test('老公告不重复报，新公告截断到 140 字', () => {
  const old = { id: 1, text: '旧公告' };
  const long = { id: 2, text: '啊'.repeat(300) };
  assert.deepEqual(types(D(snap({ announcements: [old] }), snap({ announcements: [old] }))), []);
  const e = D(snap({ announcements: [old] }), snap({ announcements: [old, long] }));
  assert.deepEqual(types(e), ['announcement']);
  assert.ok(e[0].text.length <= 140 + 'AgentRouter 发了公告：'.length);
});
test('新站按 sites.json 的额度口径记一条收录事件，移除站点也记一条', () => {
  const added = diffSnapshots({ sites: [] }, { generatedAt: iso(0), sites: [snap()] }, SITES_FIXTURE);
  assert.deepEqual(types(added), ['site_added']);
  assert.equal(added[0].text, '新收录 AgentRouter：注册送 $100，邀请再加 $50，每日签到 $25');
  const removed = diffSnapshots({ sites: [snap()] }, { generatedAt: iso(0), sites: [] }, SITES_FIXTURE);
  assert.deepEqual(types(removed), ['site_removed']);
});
test('majorOnly 只放行值得发 Release 的类型', () => {
  const mixed = [...D(snap(), snap({ inviterBonusUsd: 20 })), ...D(snap(), snap({ inviteeBonusUsd: 20 }))];
  assert.deepEqual(types(majorOnly(mixed)), ['invite_change']);
});

console.log('history：可用性时间序列');

const DAY = 24 * HOUR;
const liveAt = (msAgo, over = {}) => ({
  generatedAt: iso(msAgo),
  sites: [{ id: 'agentrouter', online: true, probeBlocked: false, models: [{ name: 'm' }], latencyMs: 300, ...over }],
});
/** 6 小时一个点，攒 n 个 */
const seed = (n, over = () => ({})) => {
  let h = EMPTY_HISTORY;
  for (let i = n - 1; i >= 0; i -= 1) h = appendSample(h, liveAt(i * 6 * HOUR, over(i))).history;
  return h;
};

test('样本只留判断可用性必需的字段，被拦要如实标注', () => {
  const s = compact(liveAt(0, { online: true, probeBlocked: true }));
  assert.deepEqual(Object.keys(s.sites.agentrouter).sort(), ['blocked', 'latency', 'models', 'up']);
  assert.equal(s.sites.agentrouter.blocked, true);
});
test('同一个 generatedAt 只留一条：CI 重跑不该在历史里留重复点', () => {
  // 时间戳只取一次：liveAt(0) 调两次会差 1ms，那测的就不是「同一个 generatedAt」了，
  // 恰好跨过毫秒边界时这条会随机挂（实测约 5% 的运行），CI 的自动刷新会跟着变红
  const sample = liveAt(0);
  const one = appendSample(EMPTY_HISTORY, sample);
  const again = appendSample(one.history, sample);
  assert.equal(one.added, true);
  assert.equal(again.added, false);
  assert.equal(again.history.samples.length, 1);
});
test('样本按时间升序存，且按上限截断', () => {
  const h = seed(5);
  const ats = h.samples.map((s) => s.at);
  assert.deepEqual(ats, [...ats].sort());
  assert.equal(appendSample(seed(3), liveAt(0), { limit: 2 }).history.samples.length, 2);
});
test('历史降采样：30 天内全留，30~90 天每天一条，90 天以上每周一条', () => {
  const now = new Date('2026-11-02T00:00:00Z').getTime();
  const samples = [];
  for (let i = 120 * 4 - 1; i >= 0; i -= 1) {
    samples.push({ at: new Date(now - i * 6 * HOUR).toISOString(), sites: {} });
  }
  const pruned = pruneHistory({ updatedAt: samples.at(-1).at, samples }, { now });
  const age = (s) => now - new Date(s.at).getTime();
  assert.equal(pruned.samples.filter((s) => age(s) < 30 * DAY).length, 120, '30 天内的点一个都不能少');
  const mid = pruned.samples.filter((s) => age(s) >= 30 * DAY && age(s) < 90 * DAY);
  const midDays = new Set(mid.map((s) => s.at.slice(0, 10)));
  assert.equal(mid.length, midDays.size, '30~90 天每天只留一条');
  assert.ok(midDays.size >= 59 && midDays.size <= 62, `30~90 天应覆盖约 60 天，实际 ${midDays.size}`);
  assert.ok(pruned.samples.filter((s) => age(s) >= 90 * DAY).length <= 8, '90 天以上按周压到个位数');
  assert.ok(pruned.samples.length < 200, `降采样后应远小于 480，实际 ${pruned.samples.length}`);
});
test('样本不足一天（< 4 个点）时不给可用性百分比，页面据此说「样本还不够」', () => {
  assert.equal(uptime(seed(3), 'agentrouter', 7).enough, false);
  assert.equal(uptime(seed(8), 'agentrouter', 7).enough, true);
  assert.equal(uptime(seed(8), 'agentrouter', 7).percent, 100);
});
test('被拦的样本单独计数，不从在线数里扣', () => {
  const h = seed(8, (i) => (i < 2 ? { probeBlocked: true } : {}));
  const u = uptime(h, 'agentrouter', 7);
  assert.equal(u.blocked, 2);
  assert.equal(u.up, 8);
});
test('没有样本的那天 total = 0，状态页画成空档而不是掉线', () => {
  const days = byDay(appendSample(EMPTY_HISTORY, liveAt(3 * DAY)).history, 'agentrouter', 7);
  assert.equal(days.length, 7);
  assert.equal(days.filter((d) => d.total === 0).length, 6);
  assert.equal(days.filter((d) => d.total > 0)[0].ratio, 1);
});
test('没这个站的历史时不报错，返回空口径', () => {
  const u = uptime(seed(8), 'not-exists', 7);
  assert.deepEqual([u.total, u.ratio, u.percent, u.enough], [0, null, null, false]);
  assert.deepEqual(coverage(EMPTY_HISTORY), { samples: 0, from: null, to: null, days: 0 });
});

console.log('changelog / Atom：订阅出口');

const META = {
  title: 'AI 福利站 · Claude Code / Codex 免费额度白嫖导航',
  tagline: '免费额度合集',
  keywords: ['claude code'],
  repoUrl: 'https://github.com/Q-shuang-dot/ai-coding-welfare',
  pagesUrl: 'https://q-shuang-dot.github.io/ai-coding-welfare/',
};
const EVENTS = [
  { at: '2026-08-30T08:56:00.000Z', siteId: 'rawchat', type: 'online', severity: 'major', text: 'RawChat 恢复在线' },
  { at: '2026-08-26T11:42:00.000Z', siteId: 'agentrouter', type: 'price_change', severity: 'major', text: '价格变了 <b>' },
];
const GROUPS = groupByDay(EVENTS);

test('按天分组：天倒序、天内也倒序', () => {
  assert.deepEqual(GROUPS.map((g) => g.date), ['2026-08-30', '2026-08-26']);
  assert.deepEqual(GROUPS[0].events.map((e) => e.siteId), ['rawchat']);
  assert.equal(GROUPS[0].updated, '2026-08-30T08:56:00.000Z');
});
test('Atom 一天一条 entry，不是一条事件一条推送（6 小时一次会淹掉订阅者）', () => {
  const xml = renderAtom({ meta: META, groups: GROUPS, updated: EVENTS[0].at });
  assert.equal(xml.match(/<entry>/g).length, 2);
  assert.match(xml, /<title>2026-08-30 · 1 项变动<\/title>/);
  assert.match(xml, /<id>tag:q-shuang-dot\.github\.io,2026-08-30:changelog<\/id>/);
});
test('Atom 正文里的 HTML 必须转义，否则 feed 是坏的 XML', () => {
  const xml = renderAtom({ meta: META, groups: GROUPS, updated: EVENTS[1].at });
  assert.ok(!/<b>/.test(xml));
  assert.match(xml, /&lt;b&gt;/);
});
test('空日志也能生成合法 feed', () => {
  const xml = renderAtom({ meta: META, groups: [], updated: null });
  assert.match(xml, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
  assert.ok(!/<entry>/.test(xml));
});
test('Release 标题一句话概括，多条时带「另有 N 项」', () => {
  assert.equal(summarize([EVENTS[0]]), 'RawChat 恢复在线');
  assert.match(summarize(EVENTS), /（另有 1 项变动）$/);
  assert.equal(summarize([]), '没有变动');
  assert.equal(icon('offline'), '🔴');
  assert.equal(icon('unknown_type'), '·');
});

console.log('落地页：按次 vs 按量折算、结构化数据、转义');

const SITE = {
  id: 'demo',
  name: 'Demo 站',
  subtitle: '注册送额度的示例站',
  signupUrl: 'https://demo.test/register?aff=abc',
  recommended: true,
  tags: ['GitHub 登录'],
  credits: { signup: 100, invite: 20 },
  endpoints: { anthropic: 'https://demo.test', openai: 'https://demo.test/v1' },
  highlights: ['额度大方'],
  caveats: ['规则随时变'],
};
const FIXED_SNAP = {
  id: 'demo',
  online: true,
  probeBlocked: false,
  checkedAt: iso(0),
  models: [
    { name: 'claude-opus-5', fixedPrice: 0.3, protocols: ['Anthropic'] },
    { name: 'claude-haiku', fixedPrice: 0.1, protocols: ['Anthropic'] },
  ],
  defaults: { claude: 'claude-opus-5', openai: 'gpt-5.6' },
};
const TOKEN_SNAP = {
  ...FIXED_SNAP,
  models: [{ name: 'claude-opus-5', ratio: 1, inputPerMTok: 2, outputPerMTok: 10, protocols: ['Anthropic'] }],
};
const LIVE = { generatedAt: iso(0), sites: [FIXED_SNAP] };
const HIST = seed(8);
/** 把页面里的所有 JSON-LD 抠出来解析：坏掉的结构化数据在浏览器里是静默失效的 */
const jsonLd = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

test('按次计费用站内单价折算，按量计费按 15k 入 / 2k 出折算，两者落到同一个单位', () => {
  const fixed = estimateTurns(SITE, FIXED_SNAP);
  const token = estimateTurns(SITE, TOKEN_SNAP);
  // 首日 $120：按次挑最便宜的 $0.1 → 1200 次；按量 (2×15000 + 10×2000)/1M = $0.05 → 2400 次
  assert.deepEqual([fixed.billing, fixed.per, fixed.turns], ['按次', 0.1, 1200]);
  assert.deepEqual([token.billing, token.per, token.turns], ['按量', 0.05, 2400]);
});
test('积分站没有公开换算，不参与折算（宁可留空也不编数字）', () => {
  assert.equal(estimateTurns({ ...SITE, credits: { invite: 600, unit: 'point' } }, TOKEN_SNAP), null);
  assert.equal(estimateTurns(SITE, { ...FIXED_SNAP, models: [] }), null);
});

test('每一页的 JSON-LD 都必须是合法 JSON，且带面包屑', () => {
  const pages = [
    renderSitePage({ meta: META, site: SITE, snap: FIXED_SNAP, live: LIVE, css: '', history: HIST, siblings: [] }),
    renderComparePage({ meta: META, sites: [SITE], live: LIVE, css: '' }),
    renderStatusPage({ meta: META, sites: [SITE], live: LIVE, css: '', history: HIST }),
    renderChangelogPage({ meta: META, groups: GROUPS, live: LIVE, css: '' }),
    renderHtml({ meta: META, sites: [SITE], live: LIVE, css: '', groups: GROUPS, history: HIST }),
  ];
  for (const html of pages) {
    const blobs = jsonLd(html);
    assert.ok(blobs.length, 'JSON-LD 缺失');
    assert.match(html, /<link rel="canonical"/);
    assert.match(html, /rel="alternate" type="application\/atom\+xml"/);
  }
  const types = jsonLd(pages[0])[0].map((x) => x['@type']);
  assert.deepEqual(types, ['BreadcrumbList', 'FAQPage']);
});
test('站点页带这个站自己的最近变动（最多 5 条）和手工字段核对日期', () => {
  const events = Array.from({ length: 7 }, (_, i) => ({
    at: `2026-10-0${i + 1}T00:00:00.000Z`,
    siteId: 'demo',
    type: 'x',
    text: `变动${i + 1}`,
  }));
  const html = renderSitePage({
    meta: META,
    site: { ...SITE, reviewedAt: '2026-11-02' },
    snap: FIXED_SNAP,
    live: LIVE,
    css: '',
    history: HIST,
    events,
    siblings: [],
  });
  assert.match(html, /这个站最近发生了什么/);
  assert.equal((html.match(/变动\d/g) || []).length, 5, '只显示最近 5 条');
  assert.match(html, /手工字段最后核对 <b>2026-11-02<\/b>/);
});

test('公开 API：sites.json 带版本与详情页地址，status.json 给在线和模型数', () => {
  const a = sitesApi({ meta: META, sites: [SITE], live: LIVE });
  assert.equal(a.version, 1);
  assert.equal(a.count, 1);
  assert.equal(a.sites[0].id, 'demo');
  assert.ok(a.sites[0].page.endsWith('/sites/demo/'));
  const s = statusApi({ meta: META, sites: [SITE], live: LIVE, history: HIST });
  assert.equal(s.sites[0].online, true);
  assert.equal(s.sites[0].models, 2);
});

test('首页筛选按钮与卡片 data 属性齐全（站点少时不显示筛选）', () => {
  const many = [SITE, 1, 2, 3].map((x, i) => (i ? { ...SITE, id: `demo${i}`, name: `Demo${i}` } : SITE));
  const html = renderHtml({ meta: META, sites: many, live: LIVE, css: '', groups: GROUPS, history: HIST });
  assert.match(html, /data-filter="claude"/);
  assert.match(html, /data-filter="checkin"/);
  assert.match(html, /data-protocols="anthropic openai"/);
  assert.match(html, /data-search="[^"]*Demo 站/);
  assert.match(html, /id="site-rows"/);
});

test('数据里的 HTML / 引号不许原样进页面（sites.json 是手工维护的，迟早会有尖括号）', () => {
  const evil = { ...SITE, name: '<img src=x onerror=alert(1)>', subtitle: '带"引号"的副标题' };
  const html = renderSitePage({ meta: META, site: evil, snap: FIXED_SNAP, live: LIVE, css: '', history: HIST, siblings: [] });
  assert.ok(!/<img src=x/.test(html));
  assert.match(html, /&lt;img src=x/);
});
test('JSON-LD 里的 </script> 要被打断，否则脚本块提前闭合、整页结构化数据失效', () => {
  const evil = { ...SITE, subtitle: '收工 </script><script>alert(1)</script>' };
  const html = renderSitePage({ meta: META, site: evil, snap: FIXED_SNAP, live: LIVE, css: '', history: HIST, siblings: [] });
  const ld = html.slice(html.indexOf('application/ld+json'), html.indexOf('</script>', html.indexOf('application/ld+json')));
  assert.ok(!ld.includes('</script>'));
  assert.equal(jsonLd(html).length, 1);
});
test('站点详情页给得出可复制的两套配置，Anthropic 的 Base URL 不带 /v1', () => {
  const html = renderSitePage({ meta: META, site: SITE, snap: FIXED_SNAP, live: LIVE, css: '', history: HIST, siblings: [] });
  assert.match(html, /export ANTHROPIC_BASE_URL='https:\/\/demo\.test'\n/);
  assert.match(html, /ANTHROPIC_MODEL='claude-opus-5'/);
  // config.toml 是写在 HTML 里的，引号已经被转义成 &quot;，这里按渲染后的样子断言
  assert.match(html, /base_url = &quot;https:\/\/demo\.test\/v1&quot;/);
  assert.match(html, /wire_api = &quot;responses&quot;/);
  assert.match(html, /仅有 OpenAI 兼容地址不代表已验证 Codex 可用/);
  assert.match(html, /data-os-tabs/);
  assert.match(html, /复制 Base URL/);
});
test('没有 API 端点的助手页不冒充 Claude Code 配置页', () => {
  const site = {
    ...SITE,
    endpoints: undefined,
    setup: { client: 'Web / App (no API)', note: 'No public API.', steps: ['Open the web app.'] },
  };
  const html = renderSitePage({ meta: META, site, snap: FIXED_SNAP, live: LIVE, css: '', history: HIST, siblings: [] });
  assert.match(html, /直接看使用说明/);
  assert.doesNotMatch(html, /直接看接入配置/);
  assert.match(html, /<h2>使用方式<\/h2>/);
  assert.doesNotMatch(html, /<title>[^<]*Claude Code 配置/);
});
test('状态页把「没样本」和「掉线」画成两种格子', () => {
  const sparse = appendSample(EMPTY_HISTORY, liveAt(2 * DAY, { id: 'demo' })).history;
  const html = renderStatusPage({ meta: META, sites: [SITE], live: LIVE, css: '', history: sparse });
  assert.match(html, /class="bar nodata"/);
});
test('首页把 6 个站点写进 ItemList，每项指向自己的详情页', () => {
  const html = renderHtml({ meta: META, sites: [SITE], live: LIVE, css: '', groups: GROUPS, history: HIST });
  const list = jsonLd(html)[0].find((x) => x['@type'] === 'ItemList');
  assert.equal(list.numberOfItems, 1);
  assert.equal(list.itemListElement[0].url, `${META.pagesUrl}sites/demo/`);
  assert.match(html, /href="sites\/demo\/"/);
});

console.log('停注：站点还在跑但不收新用户，页面不许继续吆喝额度');

const SHUT_SNAP = { ...FIXED_SNAP, registerOpen: false, passwordRegister: false, loginMethods: ['GitHub'] };
const OAUTH_SNAP = { ...FIXED_SNAP, registerOpen: true, passwordRegister: false, loginMethods: ['GitHub', '账号密码'] };
const OPEN_SNAP = { ...FIXED_SNAP, registerOpen: true, passwordRegister: true, loginMethods: ['GitHub', '账号密码'] };

test('总闸关了是「暂停注册」，只关邮箱注册是「仅 GitHub 注册」，两者不能混为一谈', () => {
  assert.equal(signupRoute(SHUT_SNAP).state, 'closed');
  assert.equal(signupRoute(OAUTH_SNAP).state, 'oauth');
  assert.equal(signupRoute(OAUTH_SNAP).short, '仅 GitHub 注册');
  assert.equal(signupRoute(OPEN_SNAP).state, 'open');
  // 账号密码不是 OAuth 通道，不能出现在「仅 X 注册」里
  assert.deepEqual(signupRoute(OAUTH_SNAP).oauth, ['GitHub']);
});
test('接口没给 register_enabled（旧版面板）就什么都不声称', () => {
  const r = signupRoute(FIXED_SNAP);
  assert.deepEqual([r.state, r.short, r.note], ['unknown', null, null]);
  assert.equal(acceptsNew(FIXED_SNAP), true, '拿不到字段不等于停注');
  assert.equal(acceptsNew(SHUT_SNAP), false);
});
test('停注的站点不算进「全注册能拿多少」，否则是虚报', () => {
  const shutLive = { generatedAt: iso(0), sites: [{ ...SHUT_SNAP, id: 'demo' }] };
  const openLive = { generatedAt: iso(0), sites: [{ ...OPEN_SNAP, id: 'demo' }] };
  const shutHtml = renderHtml({ meta: META, sites: [SITE], live: shutLive, css: '', groups: [], history: HIST });
  const openHtml = renderHtml({ meta: META, sites: [SITE], live: openLive, css: '', groups: [], history: HIST });
  assert.match(openHtml, /首日最高 <b>\$120<\/b>/);
  assert.doesNotMatch(shutHtml, /首日最高/, '唯一的站停注了，就不该再有「首日最高」这个数');
  assert.match(shutHtml, /可注册 <b>0\/1<\/b>/);
  // 卡片留在页面上（老用户还用得着），但额度划掉、主按钮降级
  assert.match(shutHtml, /class="row[^"]*shut"/);
  assert.match(shutHtml, /<b class="struck">\$120<\/b>/);
  assert.doesNotMatch(shutHtml, /免费注册 Demo 站/);
});
test('停注的站不参与「最耐用」排序，README 里额度划掉、状态写停注', () => {
  const shutLive = { generatedAt: iso(0), sites: [{ ...SHUT_SNAP, id: 'demo' }] };
  const cmp = renderComparePage({ meta: META, sites: [SITE], live: shutLive, css: '' });
  assert.doesNotMatch(cmp, /最耐用 <b>/, '唯一候选停注了就没有「最划算」的答案');
  assert.match(cmp, /<tr class="shut">/);
  const md = renderReadme({ meta: META, sites: [SITE], live: shutLive, groups: [], history: HIST });
  assert.match(md, /🟡 停注/);
  assert.match(md, /<del>\$120<\/del>/);
  assert.match(md, /已停注 · 仍可打开/);
  assert.doesNotMatch(md, /全注册一遍/, '没有还收人的站时不该给合计');
});
test('紧凑卡片合并平台福利与入口，邀请码直接可见', () => {
  const live = { generatedAt: iso(0), sites: [{ id: 'demo', online: true, registerOpen: true }] };
  const coded = { ...SITE, inviteCode: 'zMRe', credits: { signup: 100, invite: 20, dailyCheckin: 10 } };
  const md = renderReadme({ meta: META, sites: [coded], live, groups: [], history: HIST });
  const table = md.match(/<table[^>]*>[\s\S]*?<\/table>/)[0];
  assert.match(table, /<strong>1\. Demo 站/);
  assert.equal((table.match(/<tr>/g) ?? []).length, 1);
  assert.equal((table.match(/<td /g) ?? []).length, 1);
  assert.match(table, /<\/sub><\/strong> · 首日福利/, '站名、状态和额度在同一段自然换行');
  assert.match(table, /<a href="#site-demo">领取与配置<\/a>/);
  assert.match(table, /<sub>🟢 在线<\/sub>/);
  assert.doesNotMatch(table, /Anthropic \+ OpenAI/);
  assert.match(table, /首日福利 <strong>\$130<\/strong> · <sub>日常 \$10\/天<\/sub>/);
  assert.match(table, /<strong><a href="https:\/\/demo\.test\/register[^"]*"[^>]*>注册领取 →<\/a><\/strong>/);
  assert.match(table, /邀请码: <code>zMRe<\/code>/);
  assert.match(md, /自己填 \/ 补录\*\*/);
});

test('优势保留完整条件，次要优势自然换行且 HTML 正确转义', () => {
  const live = { generatedAt: iso(0), sites: [{ id: 'demo', online: true }] };
  const noted = { ...SITE, remarks: '官方同步上新；模型纯血100%；邀请返利 3%；博主返利 5% + $50 试用；加群解锁 | 额外福利；<注意条件>' };
  const md = renderReadme({ meta: META, sites: [noted], live, groups: [], history: HIST });
  const overview = md.split('<details>')[0];
  for (const phrase of ['官方同步上新', '模型纯血', '<strong>100%</strong>', '<strong>3%</strong>', '<strong>5%</strong> + <strong>$50</strong> 试用', '加群解锁 | 额外福利', '&lt;注意条件&gt;']) {
    assert.ok(overview.includes(phrase), '速览遗漏了优势或条件：' + phrase);
  }
  assert.match(overview, /<p><strong>官方同步上新<\/strong>；模型纯血/);
  assert.doesNotMatch(overview, /<ul>/, '优势连贯展示，减少逐项列表高度');
  assert.doesNotMatch(overview, /<br>•/);
  assert.equal((overview.match(/<td /g) ?? []).length, 1);
  assert.match(md, /📝 官方同步上新；模型纯血100%/, '详情继续保留原文');
});

test('未提供备注或副标题时保留卡片占位，不重复展示无签到', () => {
  const live = { generatedAt: iso(0), sites: [{ id: 'demo', online: true, checkinEnabled: false }] };
  const md = renderReadme({ meta: META, sites: [{ ...SITE, remarks: null, subtitle: null }], live, groups: [], history: HIST });
  const table = md.match(/<table[^>]*>[\s\S]*?<\/table>/)[0];
  assert.match(table, /<p>—<\/p>/);
  assert.equal((table.match(/<td /g) ?? []).length, 1);
  assert.doesNotMatch(table, /无签到/);
});

test('README 单列薄卡片展示完整优势，保留投稿且站点详情默认折叠', () => {
  const live = { generatedAt: iso(0), sites: [{ id: 'demo', online: true }, { id: 'demo2', online: true }] };
  const first = { ...SITE, recommended: true, inviteCode: 'abc' };
  const second = { ...SITE, id: 'demo2', name: 'Demo Two', recommended: false, inviteCode: 'def' };
  const third = { ...SITE, id: 'demo3', name: 'Demo Three', recommended: false };
  const md = renderReadme({ meta: META, sites: [first, second, third], live, groups: [], history: HIST });
  const beforeTable = md.split('<table')[0];
  assert.doesNotMatch(beforeTable, /demo\.test\/register/, '首屏没有重复注册墙');
  assert.match(beforeTable, /> \[!TIP\]/);
  assert.ok(beforeTable.includes(`> **📣 欢迎投稿：[Issue 区](${META.repoUrl}/issues)就是免费推广位**`));
  assert.ok(beforeTable.includes(`[提交 Issue](${META.repoUrl}/issues/new/choose)`));
  assert.ok(beforeTable.includes('邀请链接可以一并贴上。Issue 对所有人公开，本身就是推广渠道；实测靠谱的会收录进正文。'));
  assert.ok(beforeTable.includes(`> **[📋 查看全部 Issue 记录 →](${META.repoUrl}/issues)**`));
  assert.match(beforeTable, /href="#platforms"/);
  assert.match(beforeTable, /href="#platform-details"/);
  assert.match(beforeTable, /href="#getting-started"/);
  assert.match(beforeTable, /href="#contributing"/);
  const cards = md.split('<details>')[0].match(/<table[^>]*>[\s\S]*?<\/table>/g);
  assert.equal(cards.length, 3, '每个平台独占一张薄卡片');
  for (const card of cards) {
    assert.equal((card.match(/<tr>/g) ?? []).length, 1);
    assert.equal((card.match(/<td /g) ?? []).length, 1);
    assert.doesNotMatch(card, /<br>|<h3>|<ul>/, '合并分区，内容自然换行');
    assert.equal((card.match(/<table/g) ?? []).length, 1, '卡片不能互相嵌套');
  }
  for (const [index, name] of ['Demo 站', 'Demo Two', 'Demo Three'].entries()) assert.ok(cards[index].includes(name), '保留平台顺序');
  assert.match(md, /<details><summary><b>🟢 Demo 站/);
  assert.match(md, /<details><summary><b>🟢 Demo Two/);
  assert.doesNotMatch(md, /<details open><summary><b>🟢/);
  assert.ok(md.indexOf('<a id="getting-started">') > md.indexOf('<a id="site-demo2">'));
  assert.ok(md.indexOf('<a id="contributing">') > md.indexOf('<a id="getting-started">'));
});

test('交流群：群号从 meta.community 来，不写死；README 放文末且不推入群', () => {
  const live = { generatedAt: iso(0), sites: [{ id: 'demo', online: true }] };
  const plain = renderReadme({ meta: META, sites: [SITE], live, groups: [], history: HIST });
  assert.doesNotMatch(plain, /QQ 群号/, '没配 community 就不该凭空冒出一个群');

  const meta = { ...META, community: { qqGroup: '12345678', name: '测试群', qrPath: 'assets/qq-group.jpg' } };
  const md = renderReadme({ meta, sites: [SITE], live, groups: [], history: HIST });
  assert.match(md, /QQ 群号：12345678（测试群）/);
  assert.doesNotMatch(md, /docs\/assets\/qq-group\.jpg|入群二维码/, '没有 joinUrl 时不再贴二维码');
  assert.ok(md.indexOf('QQ 群号：12345678') > md.lastIndexOf('免责声明'), '交流群应放在免责声明之后的文末');
  const html = renderHtml({ meta, sites: [SITE], live, css: '', history: HIST });
  assert.match(html, /community-banner/);
  assert.match(html, /12345678/);
});
test('停注变动进日志时带上接口口径，别让人以为是我们猜的', () => {
  const [ev] = D({ ...snap(), registerOpen: true }, { ...snap(), registerOpen: false });
  assert.equal(ev.type, 'register_closed');
  assert.match(ev.text, /register_enabled=false/);
  assert.match(ev.text, /老用户不受影响/);
  assert.equal(ev.severity, 'major', '停注必须能触发 Release / 推送');
});

console.log('README 双版本：英文版全翻模板、中文版零回归');

const EN_SITE = {
  ...SITE,
  id: 'demo2',
  name: 'Demo 站',
  en: {
    name: 'Demo Site',
    subtitle: 'A demo relay that hands out credit on signup',
    highlights: ['Generous credit'],
    caveats: ['Rules change without notice'],
    register: { requirements: ['Enter through this page\'s invite link'] },
    modelsNote: 'Model list is login-only.',
    community: ['Telegram: https://t.me/demo'],
  },
};
const NO_EN_SITE = { ...SITE, id: 'demo3', name: '无翻译站', en: undefined };
const EN_LIVE = { generatedAt: iso(0), sites: [{ ...FIXED_SNAP, id: 'demo2' }] };
const NO_EN_LIVE = { generatedAt: iso(0), sites: [{ ...FIXED_SNAP, id: 'demo3' }] };
const EN_META = { ...META, titleEn: 'AI Welfare Hub', taglineEn: 'Free credits, tracked', keywordsEn: ['free api'] };
const renderEn = (sites = [EN_SITE], live = EN_LIVE) =>
  renderReadme({ meta: EN_META, sites, live, groups: [], history: HIST, lang: 'en' });

test('英文首页在平台表格前保留原有投稿提示和 Issue 入口', () => {
  const beforeTable = renderEn().split('<a id="platforms"></a>')[0];
  assert.match(beforeTable, /> \[!TIP\]/);
  assert.ok(beforeTable.includes(`> **📣 Want to be listed? The [Issue tab](${EN_META.repoUrl}/issues) is free advertising**`));
  assert.ok(beforeTable.includes(`${EN_META.repoUrl}/issues/new/choose`));
  assert.ok(beforeTable.includes(`> **[📋 Browse every Issue →](${EN_META.repoUrl}/issues)**`));
});

test('英文版没有未知语言回退：lang 写错也不能炸，回落到中文', () => {
  const md = renderReadme({ meta: META, sites: [SITE], live: LIVE, groups: [], history: HIST, lang: 'xx' });
  assert.match(md, /福利站详情/, '未知语言回落到默认语言');
});

test('语言切换条在整页第一行，用 kbd 做成 tab 样式，当前语言不可点', () => {
  const md = renderEn();
  assert.match(md, /<h1 align="center">AI Welfare Hub<\/h1>/);
  assert.match(md, /Free credits, tracked/);
  // 第一行就是切换条：比标题还靠前，读者一眼就能看见
  assert.equal(
    md.split('\n')[0],
    '<p align="center"><a href="README.md"><kbd>　中文　</kbd></a>　<kbd>　English　</kbd></p>',
  );

  const zh = renderReadme({ meta: META, sites: [SITE], live: LIVE, groups: [], history: HIST });
  assert.equal(
    zh.split('\n')[0],
    '<p align="center"><kbd>　中文　</kbd>　<a href="README.en.md"><kbd>　English　</kbd></a></p>',
  );
  // 当前语言不能做成链接（点了原地不动，像坏链）
  assert.doesNotMatch(zh, /<a href="README\.md">/, '中文版里「中文」不该是链接');
  assert.doesNotMatch(md, /<a href="README\.en\.md">/, '英文版里「English」不该是链接');
});

test('英文版的章节标题、卡片标签、FAQ、免责声明全部是英文', () => {
  const md = renderEn();
  for (const en of ['## Platform overview', '**Why sign up**', '**Signup requirements**', '**⚠️ Read before use**', 'First-day credits:', 'Claim &amp; configure', '❓ FAQ', '⚠️ Disclaimer', '🤝 Suggest a new service']) {
    assert.ok(md.includes(en), `缺少英文段落：${en}`);
  }
  // 模板里的中文一个都不该漏到英文版里（站点名等数据不算，这里只看结构词）
  for (const zh of ['站点总览', '首日可得', '额度构成', '注册要求', '使用前必读', '免责声明', '仓库里有什么', '常见问题']) {
    assert.ok(!md.includes(zh), `英文版漏出中文模板：${zh}`);
  }
});

test('站点文案走 sites.json 的 en 覆盖块，站名与卖点都换英文', () => {
  const md = renderEn();
  assert.match(md, /🟢 Demo Site/);
  assert.match(md, /> A demo relay that hands out credit on signup/);
  assert.match(md, /- Generous credit/);
  assert.match(md, /- Rules change without notice/);
  assert.match(md, /- Enter through this page's invite link/);
  assert.doesNotMatch(md, /注册送额度的示例站/, '中文副标题不许出现在英文版');
  assert.doesNotMatch(md, /额度大方/, '中文卖点不许出现在英文版');
});

test('没写 en 覆盖的站点：段落整段跳过，不把中文明文塞进英文版', () => {
  const md = renderEn([NO_EN_SITE], NO_EN_LIVE);
  assert.match(md, /🟢 无翻译站/, '站名是品牌，没有英文写法就沿用原文');
  assert.doesNotMatch(md, /注册送额度的示例站/);
  assert.doesNotMatch(md, /额度大方/);
  assert.doesNotMatch(md, /规则随时变/);
  // 模型表来自接口、与语言无关，照常渲染
  assert.match(md, /claude-opus-5/);
  // 拿不到模型表时用英文通用兜底句，而不是站点自己的中文 modelsNote
  const noModels = { generatedAt: iso(0), sites: [{ ...FIXED_SNAP, id: 'demo3', models: [] }] };
  const md2 = renderEn([{ ...NO_EN_SITE, modelsNote: '模型清单需登录查看' }], noModels);
  assert.doesNotMatch(md2, /模型清单需登录查看/);
  assert.match(md2, /does not publish a model list/);
});

test('抓来的中文公告不进英文版，换成一句说明指路', () => {
  const withAnn = { ...EN_LIVE, sites: [{ ...FIXED_SNAP, id: 'demo2', announcements: [{ date: '2026-10-15', text: '站点发了公告' }] }] };
  const en = renderEn([EN_SITE], withAnn);
  assert.doesNotMatch(en, /站点发了公告/);
  assert.doesNotMatch(en, /Latest announcements/);
  const zh = renderReadme({ meta: META, sites: [EN_SITE], live: withAnn, groups: [], history: HIST });
  assert.match(zh, /站点发了公告/, '中文版照旧显示公告原文');
});

test('变动事件是抓来的中文公告，英文版只给订阅说明不贴事件', () => {
  const en = renderReadme({ meta: EN_META, sites: [EN_SITE], live: EN_LIVE, groups: GROUPS, history: HIST, lang: 'en' });
  assert.match(en, /🔔 Credit changes get announced here/);
  assert.doesNotMatch(en, /Latest:/, '不列具体事件');
  assert.match(en, /CHANGELOG\.md/, '给出中文变更日志的入口');
  const zh = renderReadme({ meta: META, sites: [EN_SITE], live: EN_LIVE, groups: GROUPS, history: HIST });
  assert.match(zh, /最近几条：/, '中文版照旧列事件');
});

test('面板自报的中文站名在英文版里跳过，省得读者看天书', () => {
  const live = { generatedAt: iso(0), sites: [{ ...FIXED_SNAP, id: 'demo2', systemName: '年华 API 中转站' }] };
  const en = renderEn([EN_SITE], live);
  assert.doesNotMatch(en, /年华/);
  const en2 = renderEn([EN_SITE], { generatedAt: iso(0), sites: [{ ...FIXED_SNAP, id: 'demo2', systemName: 'Agent Router' }] });
  assert.match(en2, /Panel name: \*\*Agent Router\*\*/, '拉丁字母的站名照常显示');
  const zh = renderReadme({ meta: META, sites: [EN_SITE], live, groups: [], history: HIST });
  assert.match(zh, /站点名称：\*\*年华 API 中转站\*\*/, '中文版照旧显示');
});

test('额度单位在英文版换英文说法，中文版保持原样', () => {
  assert.equal(usd(2600, false, 'point', 'en'), '2600 pts');
  assert.equal(usd(2600, false, 'point'), '2600 积分');
  assert.equal(usd(300, false, 'site-usd', 'en'), '300 site-USD');
  assert.equal(usd(300, false, 'site-usd'), '300 站内刀');
  assert.equal(usd(null, false, 'usd', 'en'), null);
});

test('「另发」那句英文版用英文站名和英文连接词', () => {
  const others = [{ name: 'Demo 站', firstDay: 2600, approx: false, unit: 'point' }];
  const byName = new Map([[EN_SITE.name, EN_SITE]]);
  const note = othersNote(others, 'en', (p) => byName.get(p.name)?.en?.name ?? p.name);
  assert.equal(note, 'Demo Site separately credits 2600 pts');
  assert.equal(othersNote(others, 'zh'), 'Demo 站 另发 2600 积分');
});

test('面板登录方式枚举在英文版翻成英文，未知值原样保留不编造', () => {
  const snap = { ...FIXED_SNAP, id: 'demo2', loginMethods: ['账号密码', 'GitHub', 'Passkey'] };
  const md = renderEn([EN_SITE], { generatedAt: iso(0), sites: [snap] });
  assert.match(md, /Login methods: Email \+ password \/ GitHub \/ Passkey/);
  const zh = renderReadme({ meta: META, sites: [EN_SITE], live: { generatedAt: iso(0), sites: [snap] }, groups: [], history: HIST });
  assert.match(zh, /登录方式：账号密码 \/ GitHub \/ Passkey/);
});

test('英文版同样使用单列薄卡片，领取入口和邀请码完整', () => {
  const open = { generatedAt: iso(0), sites: [{ ...FIXED_SNAP, id: 'demo2', registerOpen: true }] };
  const coded = { ...EN_SITE, inviteCode: 'abcd' };
  const md = renderEn([coded], open);
  const table = md.match(/<table[^>]*>[\s\S]*?<\/table>/)[0];
  assert.equal((table.match(/<tr>/g) ?? []).length, 1);
  assert.equal((table.match(/<td /g) ?? []).length, 1);
  assert.match(table, /<strong>1\. Demo Site/);
  assert.match(table, /Claim &amp; configure/);
  assert.match(table, /<code>abcd<\/code>/);
});

test('英文版停注站点照样划掉额度、按钮降级', () => {
  const shut = { generatedAt: iso(0), sites: [{ ...FIXED_SNAP, id: 'demo2', online: true, registerOpen: false, passwordRegister: false, loginMethods: ['GitHub'] }] };
  const md = renderEn([EN_SITE], shut);
  assert.match(md, /🟡 Closed/);
  assert.match(md, /<del>\$120<\/del>/);
  assert.match(md, /Closed · open anyway/);
});

console.log('安全：出网协议与 Telegram 转义（issue #3 的安全报告）');
let blockedFetchCalls = 0;
const httpJson = await fetchJson('http://example.test/api/status');
const fileProbe = await probeUrl('file:///etc/passwd', {
  fetchImpl: async () => {
    blockedFetchCalls += 1;
    return { status: 200, ok: true };
  },
});

test('sites.json 里的 URL 只允许 https，file: / http: / 垃圾串一律不出网', () => {
  assert.equal(isHttpsUrl('https://example.test/a'), true);
  assert.equal(isHttpsUrl('http://example.test/a'), false);
  assert.equal(isHttpsUrl('file:///etc/passwd'), false);
  assert.equal(isHttpsUrl('javascript:alert(1)'), false);
  assert.equal(isHttpsUrl('//example.test/a'), false);
  assert.equal(isHttpsUrl(''), false);
  assert.equal(isHttpsUrl(null), false);
});
test('非 https 在 fetchJson / probeUrl 里就被挡下，根本不发请求', () => {
  assert.equal(httpJson.ok, false);
  assert.match(httpJson.error, /https/);
  assert.equal(fileProbe.ok, false);
  assert.equal(blockedFetchCalls, 0, '被挡住的 URL 不该真的发出去');
});
test('Telegram 正文把双引号也转义掉，别让人从 href="…" 里逃出去', () => {
  const t = telegramText({
    meta: { title: 'T', pagesUrl: 'https://ok.test/', repoUrl: 'https://ok.test/r" onmouseover="x' },
    events: [],
  });
  assert.match(t, /&quot; onmouseover=&quot;x/, '引号必须变成实体');
  assert.ok(!t.includes('" onmouseover="'), '属性值里不许留活引号');
  assert.equal((t.match(/<a href="/g) ?? []).length, 2, '还是两个链接，没被撑出第三个属性');
});
test('Telegram 正文里的 < > & 照常转义，且不多转 &apos;（Telegram 不认这个实体）', () => {
  const t = telegramText({
    meta: { title: 'A & B', pagesUrl: 'https://ok.test/', repoUrl: 'https://ok.test/r' },
    events: [{ type: 'site_added', text: `<b>x</b> & it's` }],
    icon: () => '🆕',
  });
  assert.match(t, /A &amp; B/);
  assert.match(t, /&lt;b&gt;x&lt;\/b&gt; &amp; it's/);
  assert.ok(!t.includes('&apos;'));
});
test('超过 12 条折成「另有 N 项」，6 小时一次不该把频道刷满', () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ type: 'online', text: `e${i}` }));
  const t = telegramText({
    meta: { title: 'T', pagesUrl: 'https://ok.test/', repoUrl: 'https://ok.test/r' },
    events: many,
    icon: () => '🟢',
  });
  assert.match(t, /另有 3 项/);
  assert.equal((t.match(/^🟢 e\d+$/gm) ?? []).length, 12);
});

console.log('归档站点：死站不删名，但也不许再吆喝额度');

const OLD_SITE = {
  id: 'old',
  name: '启源星',
  subtitle: '已停运的示例站',
  credits: { signup: 150, invite: null, dailyCheckin: null, approx: false, unit: 'point' },
  signupUrl: 'https://old.test/sign-up?aff=zD17',
  homeUrl: 'https://old.test',
  archived: { at: '2026-11-02', reason: '注册页与公开接口连续探测不到，确认停运' },
};

test('归档站不进主列表，历史区按归档日期倒序', () => {
  const newer = { ...OLD_SITE, id: 'newer', archived: { at: '2026-12-01', reason: '另一个' } };
  assert.deepEqual(activeSites([SITE, OLD_SITE]).map((s) => s.id), ['demo']);
  assert.deepEqual(archivedSites([OLD_SITE, newer]).map((s) => s.id), ['newer', 'old']);
  assert.equal(archivedAt(OLD_SITE), '2026-11-02');
  assert.equal(archivedReason({ id: 'x' }), '站点已不可用', '没写原因也得有一句兜底');
});

test('README：归档站从主表和额度合计里消失，只在历史区留名', () => {
  const live = { generatedAt: iso(0), sites: [{ id: 'demo', online: true, registerOpen: true }] };
  const md = renderReadme({ meta: META, sites: [SITE], live, groups: [], history: HIST, archived: [OLD_SITE] });
  assert.match(md, /## 📦 历史区 · 已停用站点/);
  assert.match(md, /启源星/);
  assert.match(md, /2026-11-02/);
  assert.equal((md.match(/启源星/g) ?? []).length, 1, '归档站只该在历史区出现一次');
  assert.doesNotMatch(md, /old\.test/, '归档站不再出现注册链接');
});

test('落地页有历史区，归档详情页 noindex 且不给注册入口', () => {
  const live = { generatedAt: iso(0), sites: [] };
  const html = renderHtml({ meta: META, sites: [SITE], live, css: '', archived: [OLD_SITE] });
  assert.match(html, /历史区 · 已停用站点/);
  assert.match(html, /确认停运/);
  const page = renderSitePage({ meta: META, site: OLD_SITE, live, css: '', history: HIST });
  assert.match(page, /<meta name="robots" content="noindex, follow">/);
  assert.match(page, /已移入历史区/);
  assert.doesNotMatch(page, /old\.test/, '归档页不许再挂过期的注册链接');
});

test('付费站带 💳 和图例，别把试用额度冒充白嫖', () => {
  const paid = { ...SITE, paid: true };
  const live = { generatedAt: iso(0), sites: [{ id: 'demo', online: true, registerOpen: true }] };
  const md = renderReadme({ meta: META, sites: [paid], live, groups: [], history: HIST });
  assert.match(md, /<strong>1\. Demo 站(?: 🔥)? 💳/, '卡片站名要带付费标记');
  assert.match(md, /💳 = 付费站/, '标记要有图例解释');
  const page = renderSitePage({ meta: META, site: paid, snap: FIXED_SNAP, live, css: '', history: HIST });
  assert.match(page, /这是付费站/, '详情页要把「用完要充值」说清楚');
});

test('接入标签与筛选只计有值的地址，不把空端点当兼容协议', () => {
  const site = { ...SITE, endpoints: { anthropic: null, openai: 'https://demo.test/v1' }, register: { summary: '仅 QQ 邮箱', summaryEn: 'QQ email only' } };
  assert.deepEqual(publishedProtocols(site), ['openai']);
  assert.deepEqual(summaryTags(site), ['OpenAI 协议', '登记门槛: 仅 QQ 邮箱']);
  assert.ok(summaryTags(site, 'en').includes('Recorded requirements: QQ email only'));
  const html = renderHtml({ meta: META, sites: [site], live: LIVE, css: '' });
  assert.match(html, /data-protocols="openai"/);
  assert.doesNotMatch(html, /data-protocols="anthropic/);
  assert.deepEqual(summaryTags({ endpoints: { anthropic: null, openai: null } }), ['后台查看接入']);
});

test('核验信息区分探测时间、复用数据时间与人工活动核对时间', () => {
  const now = Date.parse('2026-12-30T12:00:00Z');
  const site = { reviewedAt: '2026-12-25' };
  const snap = { checkedAt: '2026-12-30T10:00:00Z', apiOk: true, dataStale: true, staleFrom: '2026-12-20T08:00:00Z' };
  const text = verificationSummary(site, snap, 'zh', now);
  assert.match(text, /探测: 可达 · 2026-12-30 10:00 UTC/);
  assert.match(text, /部分数据沿用自 2026-12-20 08:00 UTC/);
  assert.match(text, /人工核对 2026-12-25/);
  assert.doesNotMatch(text, /活动已核验|赠金已到账/);
  assert.match(verificationSummary(site, { ...snap, probeBlocked: true, dataStale: false }, 'zh', now), /探测受限/);
  assert.match(verificationSummary(site, { ...snap, apiOk: false, signup: { ok: true }, dataStale: false }, 'en', now), /Reachable/);
  assert.match(verificationSummary({}, {}, 'zh', now), /尚未探测.*未登记人工核对日期/);
  assert.match(verificationSummary({}, { checkedAt: 'bad', dataStale: true, staleFrom: 'bad' }, 'zh', now), /来源日期未知/);
});

test('人工核对超过 90 天才提示复核，自动探测不会刷新人工日期', () => {
  const reviewedAt = '2026-09-30';
  const boundary = Date.parse(reviewedAt) + 90 * 86_400_000;
  assert.doesNotMatch(verificationSummary({ reviewedAt }, FIXED_SNAP, 'zh', boundary), /待复核/);
  assert.match(verificationSummary({ reviewedAt }, FIXED_SNAP, 'zh', boundary + 1), /待复核/);
  assert.match(verificationSummary({}, { ...FIXED_SNAP, apiOk: false }, 'zh', boundary), /沿用在线记录/);
});

test('纠错入口预填表单字段，README/列表/详情均可反馈', () => {
  const site = { ...SITE, name: '测试 & <站> #1', remarks: '独家优势关键词', inviteCode: 'KEEP123' };
  const url = new URL(feedbackUrl(META.repoUrl, site));
  assert.equal(url.searchParams.get('template'), 'site-feedback.yml');
  assert.equal(url.searchParams.get('site'), '测试 & <站> #1 (demo)');
  assert.equal(url.searchParams.get('title'), '[纠错] 测试 & <站> #1');
  const md = renderReadme({ meta: META, sites: [site], live: LIVE });
  assert.match(md.split('<table')[0], /#welfare/);
  const pages = [md, renderHtml({ meta: META, sites: [site], live: LIVE, css: '' }),
    renderSitePage({ meta: META, site, snap: FIXED_SNAP, live: LIVE, css: '', history: HIST })];
  for (const page of pages) assert.match(page, /template=site-feedback.yml&amp;title=/);
  assert.match(pages[1], /data-search="[^"]*独家优势关键词/);
  assert.match(pages[1], /邀请码 <code>KEEP123<\/code>/);
  const form = readFileSync(new URL('../.github/ISSUE_TEMPLATE/site-feedback.yml', import.meta.url), 'utf8');
  assert.match(form, /id: site/);
});

test('工作流仅对成功发布的一轮发通知和 Release，并清理工作区', () => {
  const workflow = readFileSync(new URL('../.github/workflows/refresh.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(workflow, /-X theirs|steps\.history|steps\.commit/);
  assert.equal((workflow.match(/if: steps\.publish\.outputs\.major != '0' && steps\.publish\.outputs\.pushed == '1'/g) ?? []).length, 2);
  assert.equal((workflow.match(/working-directory:/g) ?? []).length, 2);
  assert.ok(workflow.includes('--target "$PUBLISHED_COMMIT"'));
});

test('首页分流完整价目表，独立价格页保留按次计价和币种', () => {
  const home = renderHtml({ meta: META, sites: [SITE], live: LIVE, css: '' });
  const models = renderModelsPage({ meta: META, sites: [SITE], live: LIVE, css: '' });
  assert.doesNotMatch(home, /<section id="models">/);
  assert.match(home, /href="models\/"/);
  assert.match(models, /<section id="models">/);
  assert.match(models, /按次/);
  assert.match(models, /claude-opus-5/);
  const credits = renderModelsPage({ meta: META, sites: [{...SITE, credits:{unit:'point'}}], live: LIVE, css: '' });
  assert.match(credits, /积分/);
  assert.match(credits, /href="..\/compare\/"/);
});
test('对比保留完整优势、注册要求与停注限制，并转义输入', () => {
  const site = {...SITE, remarks:'完整优势 <img src=x> & 条件', inviteCode:'CODE42', register:{summary:'人工审核',requirements:['需要验证邮箱']}};
  const html = renderHtml({ meta: META, sites:[site], live:{...LIVE, sites:[{...FIXED_SNAP,registerOpen:false}]}, css:'' });
  assert.match(html, /data-compare-facts="[^"]*完整优势 &lt;img src=x&gt; &amp; 条件/);
  assert.match(html, /需要验证邮箱/);
  assert.match(html, /暂停注册，新用户不可领/);
  assert.match(html, /data-copy-text="CODE42"/);
  assert.doesNotMatch(html, /<img src=x>/);
});
test('README Codex 使用 Responses 模板，通用客户端仍用 Chat Completions', () => {
  for (const lang of ['zh', 'en']) {
    const md = renderReadme({meta:META,sites:[SITE],live:LIVE,lang});
    assert.match(md, /wire_api = "responses"/);
    assert.doesNotMatch(md, /wire_api = "chat"/);
    assert.match(md, /chat.completions.create/);
    assert.match(md, /Responses/);
  }
});

test('配置模板正确换行并转义 TOML 字符串，环境变量名可直接使用', () => {
  const site = {...SITE, id:'demo-api', name:'Demo "quoted"'};
  const config = codexConfig(site, 'model-name');
  assert.equal(apiKeyName(site), 'DEMO_API_API_KEY');
  assert.ok(config.split('\n').length > 6);
  assert.ok(config.includes('name = ' + JSON.stringify(site.name)));
  assert.ok(config.includes('[model_providers."demo-api"]'));
});
test('每日重置额度不当作每日签到，模型价格页进入站点地图', () => {
  const site = {...SITE, credits:{dailyQuota:50}};
  const home = renderHtml({meta:META, sites:[site], live:{...LIVE,sites:[{...FIXED_SNAP,checkinEnabled:false}]},css:''});
  assert.match(home, /data-checkin="0"/);
  assert.match(home, /每日重置，不累积/);
  const build = readFileSync(new URL('./build.mjs', import.meta.url),'utf8');
  assert.ok(build.includes('models/index.html'));
  assert.ok(build.includes('base}models/'));
});

testPublishing(test);

console.log(`\n${process.exitCode ? '✘ 有用例失败' : `✔ 全部通过（${passed} 项）`}`);
