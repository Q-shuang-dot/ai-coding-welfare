import { apiKeyName, codexConfig, copyBlock, osTabs } from './setup.mjs';
/**
 * 站点详情页 docs/sites/<id>/index.html。
 *
 * 为什么值得单独一页：搜索里高意图的词是「站名 + 邀请码 / 怎么配 / 额度 / 401」，
 * 这些词落在一个大杂烩首页上排不动，一站一页才吃得到长尾；
 * 内容全部来自 sites.json + live.json + history.json，不新增维护成本。
 */
import { creditPlan, usd, breakdown } from './credits.mjs';
import { unitStyle } from './i18n.mjs';
import { signupRoute } from './signup.mjs';
import { staleHours } from './newapi.mjs';
import { esc, fmt, pageShell, breadcrumb, faqLd } from './layout.mjs';
import { uptime } from './history.mjs';
import { archivedAt, archivedReason } from './archived.mjs';
import { registrationTerms, signupState } from './arcabox.mjs';
import { summaryTags, verificationSummary, feedbackUrl } from './site-summary.mjs';

const yes = (v) => (v === true ? '✅' : v === false ? '❌' : '—');

function factRows(site, snap) {
  const p = creditPlan(site, snap);
  const route = signupRoute(snap);
  const shut = route.state === 'closed';
  return [
    p.unit === 'free'
      ? ['首日可得', '免费']
      : p.firstDay != null
        ? ['首日可得', `<b${shut ? ' class="struck"' : ''}>${usd(p.firstDay, p.approx, p.unit)}</b>${shut ? '<small> 站点停注中，新号拿不到</small>' : ''}`]
        : null,
    p.sources > 1 && breakdown(p) ? ['额度构成', esc(breakdown(p))] : null,
    p.daily != null
      ? ['之后每天', p.resets ? `重置额度池 ${usd(p.daily, p.approx, p.unit)}（不累积）` : `签到 ${usd(p.daily, p.approx, p.unit)}`]
      : null,
    p.inviter ? ['邀请他人可得', `$${p.inviter}`] : null,
    snap?.systemName ? ['站点名称', esc(snap.systemName)] : null,
    snap?.version ? ['面板版本', `<code>${esc(snap.version)}</code>`] : null,
    snap?.services?.length ? ['已开放服务', esc(snap.services.join(' / '))] : null,
    snap?.checkinEnabled != null ? ['每日签到', yes(snap.checkinEnabled)] : null,
    snap?.registerOpen != null ? ['开放注册', `${yes(snap.registerOpen)}${route.short ? `（${esc(route.short)}）` : ''}`] : null,
    snap?.loginMethods?.length ? ['登录方式', esc(snap.loginMethods.join(' / '))] : null,
    snap?.githubMinAccountAgeDays ? ['账号门槛', `GitHub 满 ${snap.githubMinAccountAgeDays} 天`] : null,
    snap?.latencyMs != null ? ['接口延迟', `${snap.latencyMs} ms`] : null,
    ...(snap?.signupRequirements?.length ? [['注册要求', esc(registrationTerms(snap))]] : []),
    snap?.checkedAt ? ['数据快照', esc(fmt(snap?.staleFrom ?? snap?.checkedAt))] : null,
  ].filter(Boolean);
}

function modelsTable(site, snap) {
  if (!snap?.models?.length) return '';
  if (snap.models.every((m) => m.fixedPrice == null && m.inputPerMTok == null && m.ratio == null)) return '';
  const unit = site.credits?.unit ?? 'usd';
  // 非美元单位的站（熊猫API 的 🍚 额度）按它自己的单位标价，别套一个 $ 上去
  const price = (v) => usd(v, false, unit);
  const label = unitStyle(unit).suffix.trim();
  const fixedAny = snap.models.some((m) => m.fixedPrice != null);
  const rows = snap.models.map((m) => {
    const fixed = m.fixedPrice != null;
    return `<tr><td><code>${esc(m.name)}</code></td><td>${fixed ? '按次' : (m.ratio ?? '—')}</td><td>${
      fixed ? `<b>${price(m.fixedPrice)} / 次</b>` : m.inputPerMTok != null ? price(m.inputPerMTok) : '—'
    }</td><td>${fixed ? '—' : m.outputPerMTok != null ? price(m.outputPerMTok) : '—'}</td><td>${esc(
      (m.protocols ?? []).join(' / '),
    )}</td></tr>`;
  });
  const manualModels = site.modelsSource === 'manual';
  const hint =
    manualModels
      ? '模型与倍率为人工登记，可能变动；价格与当前可用性以机器人内公示为准。'
      : unit === 'usd'
        ? fixedAny
          ? '标「按次」的模型按请求次数计费，与 tokens 无关；其余倍率 1 ≈ $2 / 1M tokens。'
          : '倍率 1 ≈ $2 / 1M tokens。'
        : `标「按次」的模型按请求次数计费，与 tokens 无关；其余按倍率换算，站内以「${label}」结算、还要再乘分组倍率。`;
  const source = manualModels ? '' : '抓取自站点公开定价接口，一切以站内实时公示为准。';
  return `<section><h2>当前可用模型与价格</h2><p class="hint">${hint}${source}</p>
    <div class="table-wrap"><table><thead><tr><th>模型</th><th>倍率</th><th>输入 /1M</th><th>输出 /1M</th><th>协议</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table></div></section>`;
}

function configBlocks(site, snap) {
  const anth = site.endpoints?.anthropic;
  const oai = site.endpoints?.openai;
  const hasApi = Boolean(anth || oai);
  const cm = snap?.defaults?.claude ?? '<登录后台查看可用模型名>';
  const om = snap?.defaults?.openai ?? '<登录后台查看可用模型名>';
  const out = [];

  const shell = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";
  const powershell = (value) => "'" + String(value).replace(/'/g, "''") + "'";
  if (anth) {
    const vars = { ANTHROPIC_BASE_URL: anth, ANTHROPIC_AUTH_TOKEN: '你在站点后台创建的 Key', ANTHROPIC_MODEL: cm };
    const unix = Object.entries(vars).map(([key, value]) => 'export ' + key + '=' + shell(value)).join('\n') + '\nclaude';
    const windows = Object.entries(vars).map(([key, value]) => '$env:' + key + ' = ' + powershell(value)).join('\n') + '\nclaude';
    out.push('<h3>Claude Code（Anthropic 兼容，Base URL 不带 <code>/v1</code>）</h3><p class="hint">Base URL：<code>' + esc(anth) + '</code><button class="copy inline-copy" type="button" data-copy-text="' + esc(anth) + '">复制 Anthropic Base URL</button>。先安装 Claude Code：<code>npm install -g @anthropic-ai/claude-code@latest</code>；以下配置在当前终端生效。</p>' + osTabs('claude', [['Windows PowerShell', windows], ['macOS', unix], ['Linux', unix]]));
  }
  if (oai) {
    const envKey = apiKeyName(site);
    const toml = codexConfig(site, om);
    out.push('<h3>Codex CLI · Responses 配置模板</h3><p class="notice">当前 Codex 使用 Responses API。此模板要求站点、Key 与模型支持 Responses；仅有 OpenAI 兼容地址不代表已验证 Codex 可用。</p><p class="hint">将以下内容合并到用户目录的 <code>.codex/config.toml</code>（Windows：<code>%USERPROFILE%\\.codex\\config.toml</code>；macOS / Linux：<code>~/.codex/config.toml</code>），再设置 API Key：</p>' + copyBlock(toml) + osTabs('codex', [
      ['Windows PowerShell', '$env:' + envKey + " = '你在站点后台创建的 Key'\ncodex"],
      ['macOS', 'export ' + envKey + "='你在站点后台创建的 Key'\ncodex"],
      ['Linux', 'export ' + envKey + "='你在站点后台创建的 Key'\ncodex"],
    ]) + '<h3>通用客户端（Cherry Studio / Cursor / OpenAI SDK）</h3><p class="hint">Base URL：<code>' + esc(oai) + '</code><button class="copy inline-copy" type="button" data-copy-text="' + esc(oai) + '">复制 Base URL</button>；API Key 使用站点后台创建的 Key。</p>');
  }
  if (!anth && !oai) {
    const s = site.setup ?? {};
    out.push(
      `<p class="hint">${esc(s.note ?? '注册登录后在站内后台查看接入方式。')}</p>`,
      s.steps?.length ? `<ol class="hl">${s.steps.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>` : '',
      s.dashboardUrl ? `<p><a class="btn btn-ghost" href="${esc(s.dashboardUrl)}" target="_blank" rel="noopener">${hasApi ? '打开控制台' : '打开入口'}</a></p>` : '',
    );
  }
  return `<section id="config"><h2>${hasApi ? '接入配置' : '使用方式'}</h2>${out.join('\n')}</section>`;
}

function uptimeBlock(site, history) {
  const u = uptime(history, site.id, 7);
  if (!u.total) return '';
  const body = u.enough
    ? `最近 7 天自动探测 ${u.total} 次，在线 ${u.up} 次（<b>${u.percent}%</b>）${
        u.blocked ? `，其中 ${u.blocked} 次探测被站点 WAF 拦下，按上一次成功状态计` : ''
      }。`
    : `样本还不够（仅 ${u.total} 次探测），可用性百分比先不给，等历史攒够再说。`;
  return `<section><h2>最近 7 天可用性</h2><p class="hint">${body}</p>
    <p><a class="navlink" href="../../status/">看全部站点的可用性 →</a></p></section>`;
}

/** 这个站自己的调价 / 掉线 / 模型上下线记录：数据早就在 changelog 里，只是以前只挂在全站日志页 */
function eventsBlock(site, events) {
  const list = (events ?? [])
    .filter((e) => e.siteId === site.id)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 5);
  if (!list.length) return '';
  return `<section><h2>这个站最近发生了什么</h2>
    <ul class="hl">${list
      .map((e) => `<li><span class="hint">${esc(String(e.at ?? '').slice(0, 10))}</span> ${esc(e.text)}</li>`)
      .join('')}</ul>
    <p><a class="navlink" href="../../changelog/">查看全部变动 →</a></p></section>`;
}

function list(title, items, cls = 'hl') {
  if (!items?.length) return '';
  return `<section><h2>${esc(title)}</h2><ul class="${cls}">${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>`;
}

/**
 * 归档页：站点已经死了，但旧链接还会被搜到、被群里转发。
 * 与其 404，不如留一页说明「收录过、后来怎么了」，同时 noindex 掉，
 * 免得搜索引擎继续把过期注册链接当成可用资源推荐。
 */
function archivedPage({ meta, site, live, css }) {
  const when = archivedAt(site);
  const reason = archivedReason(site);
  const body = `  <header class="hero">
    <p class="crumb"><a href="../../">${esc(meta.title)}</a> › ${esc(site.name)}</p>
    <h1>${esc(site.name)}</h1>
    <p class="sub">已移入历史区，不再推荐注册</p>
    <div class="pills">
      <span class="pill"><span class="dot down"></span> 已停用</span>
      ${when ? `<span class="pill">归档日期 <b>${esc(when)}</b></span>` : ''}
    </div>
  </header>

  <section><h2>归档原因</h2>
    <p>${esc(reason)}</p>
    <p class="hint">这一页只作记录：不再展示过期的注册链接、额度与接入配置。同类站点见 <a href="../../">总览</a>，历史变动见 <a href="../../changelog/">变动日志</a>。</p>
  </section>`;

  return pageShell({
    meta,
    css,
    live,
    base: '../../',
    noindex: true,
    title: `${site.name} 已停用 — ${meta.title}`,
    desc: `${site.name} 已移入历史区，不再推荐注册。${reason}`,
    canonical: `${meta.pagesUrl}sites/${site.id}/`,
    body,
  });
}

export function renderSitePage({ meta, site, snap, live, css, history, events = [], siblings = [] }) {
  if (site.archived) return archivedPage({ meta, site, live, css });
  const p = creditPlan(site, snap);
  const up = Boolean(snap?.online);
  const route = signupRoute(snap);
  const shut = route.state === 'closed' && Boolean(snap);
  const payment = site.panel === 'arcabox' ? Boolean(snap && (snap.paymentEnabled === true || snap.subscriptionEnabled === true)) : site.paid === true;
  const unknownQuota = site.panel === 'arcabox' || snap?.quotaPublic === false;
  const reviewed = site.reviewedAt ? String(site.reviewedAt) : null;
  const reviewStale = reviewed ? Date.now() - new Date(reviewed).getTime() > 90 * 86_400_000 : false;
  const url = `${meta.pagesUrl}sites/${site.id}/`;
  const hasApi = Boolean(site.endpoints?.anthropic || site.endpoints?.openai);
  const title = unknownQuota
    ? `${site.name} 注册入口 / 使用说明 — ${meta.title}`
    : `${site.name} 免费额度 / 邀请链接${hasApi ? ' / Claude Code 配置' : ' / 使用说明'} — ${meta.title}`;
  const desc = `${site.name}：${site.subtitle}${
    shut ? '。⚠ 站点接口自报已暂停新用户注册' : p.unit === 'free' ? '。首日可得 免费' : p.firstDay != null ? `。首日可得 ${usd(p.firstDay, p.approx, p.unit)}${breakdown(p) ? `（${breakdown(p)}）` : ''}` : ''
  }。含实时在线状态${unknownQuota ? '、注册与接入说明、注意事项' : hasApi ? '、模型价格、Claude Code / Codex 接入配置' : '、注册与使用说明'}、踩坑清单，数据快照 ${fmt(snap?.checkedAt)}。`;

  // 站点自己写了的问答优先：能答「这家多少钱 / 支持 Claude Code 吗」这类长尾问题，
  // 通用那三条只在没写 faq 时兜底。
  const faq = Array.isArray(site.faq) ? site.faq : [
    ...(p.firstDay != null ? [
      [`${site.name} 注册完为什么看不到额度？`, '公益站额度多在登录时结算，退出登录再重新登录一次通常就到账；余额短暂显示 $0 属于前端展示问题，稍后刷新即可。'],
      ['从别的链接注册 ' + site.name + ' 有区别吗？', '有。' + (p.invite != null ? '邀请额度 ' + usd(p.invite, false, p.unit) + ' 是在注册那一刻结算的，走裸链拿不到，事后也补不上。' : '邀请额度在注册那一刻结算，走裸链拿不到，事后补不上。')],
    ] : site.panel === 'arcabox' ? [
      [`${site.name} 注册赠送和邀请返利是多少？`, '公开设置未提供注册赠送、邀请奖励或签到的具体数值，因此不填估算数字。注册后查看站内公告、活动或邀请页确认；注册链接里带了推广参数 aff。'],
      ['从别的注册链接进入有什么不同？', '本页注册链接带有 aff=X4XF2GT45H5K 推广参数。其他邀请链接的归属，以及返利和提现规则，以站内页面为准。'],
    ] : []),
    [`${site.name} 的 Claude Code 报 401 怎么办？`, 'Anthropic 协议的 Base URL 不要带 /v1；再确认 Key 复制完整、模型名在站内可用清单里、客户端属于该站支持的类型。'],
  ];

  const body = `  <header class="hero">
    <p class="crumb"><a href="../../">${esc(meta.title)}</a> › ${esc(site.name)}</p>
    <h1>${esc(site.name)}</h1>
    <p class="sub">${esc(site.subtitle)}</p>
    <p class="tags">${summaryTags(site).map((tag) => `<span class="tag">${esc(tag)}</span>`).join('')}</p>
    <p class="verification">${esc(verificationSummary(site, snap))}</p>
${site.inviteCode ? '<p class="invite-code">邀请码 <code>' + esc(site.inviteCode) + '</code><button class="copy inline-copy" type="button" data-copy-text="' + esc(site.inviteCode) + '">复制邀请码</button></p>' : ''}
    ${payment ? (site.panel === 'arcabox'
      ? '<p class="notice">💳 站点有订阅或付费入口；价格、额度和计费方式以登录后的站内公示为准。</p>'
      : '<p class="notice">💳 这是付费站：赠送 / 体验额度用完要自己充值，按站内单价计费。</p>') : ''}
    <div class="pills">
      <span class="pill"><span class="dot ${snap?.probeBlocked ? 'restricted' : up ? 'up' : 'down'}"></span> ${snap?.probeBlocked ? '探测受限' : up ? '在线' : '探测异常'}</span>
      ${shut ? '<span class="pill warn">暂停注册</span>' : ''}
      ${p.unit === 'free' ? `<span class="pill">首日可得 <b>免费</b></span>` : p.firstDay != null ? `<span class="pill">首日可得 <b>${usd(p.firstDay, p.approx, p.unit)}</b></span>` : ''}
      ${snap?.models?.length ? `<span class="pill">可查模型 <b>${snap.models.length}</b> 个</span>` : ''}
      <span class="pill">数据更新 <b>${esc(fmt(snap?.checkedAt))}</b></span>
    </div>
    <div class="cta-row">
      <a class="btn ${shut ? 'btn-ghost' : 'btn-primary'}" href="${esc(site.signupUrl)}" target="_blank" rel="noopener">${
        shut ? `打开 ${esc(site.name)}（已停注）→` : `${p.unit === 'free' || p.firstDay > 0 || !unknownQuota ? '免费注册' : ''} ${esc(site.name)} →`
      }</a>
      <a class="btn btn-ghost" href="#config">${hasApi ? '直接看接入配置' : '直接看使用说明'}</a>
      <a class="feedback-link" href="${esc(feedbackUrl(meta.repoUrl, site))}" target="_blank" rel="noopener">反馈失效 / 纠错</a>
    </div>
    ${route.note ? `<p class="notice">${esc(route.note)}${shut ? '　可以先看下面「同类站点」里还在收人的。' : ''}</p>` : ''}
    ${
      staleHours(snap)
        ? `<p class="hint">⚠ 部分字段已沿用 ${staleHours(snap)} 小时前的旧数据，来源为 ${esc(fmt(snap.staleFrom))}；其他字段可能已更新。</p>`
        : ''
    }
  </header>

  <section><h2>能拿多少额度</h2>
    <div class="rows"><div class="row head"><div>项目</div><div>数值</div></div>${
      factRows(site, snap).map(([k, v]) => `<div class="row"><div>${esc(k)}</div><div>${v}</div></div>`).join('')
    }</div>
    <p class="hint">来源：额度为站方公示 + 人工登记；公开接口有对应字段时才会和接口核对，未公示的额度不推算。模型与价格为公开接口实测；可用性为自动探测。${
      reviewed
        ? `手工字段最后核对 <b>${esc(reviewed)}</b>${reviewStale ? '，已超过 90 天，信息可能过期。' : '。'}`
        : ''
    }</p>
  </section>

  ${list('为什么值得注册', site.highlights)}
  ${modelsTable(site, snap)}
  ${list('注册要求', site.register?.requirements)}
  ${configBlocks(site, snap)}
  ${list('如何继续拿额度', site.earnMore)}
  ${list('⚠️ 使用前必读', site.caveats)}
  ${uptimeBlock(site, history)}
  ${
    (site.mirrors ?? []).length
      ? `<section><h2>镜像 / 备用入口</h2><ul class="hl">${site.mirrors
          .map((m) => `<li>${esc(m.label ?? '备用域名')}：<a href="${esc(m.signupUrl)}" target="_blank" rel="noopener">${esc(m.homeUrl)}</a></li>`)
          .join('')}</ul></section>`
      : ''
  }
  ${list('官方渠道', site.community)}

  ${eventsBlock(site, events)}

  <section><h2>常见问题</h2>
    ${faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('\n    ')}
  </section>

  <section><h2>其它福利站</h2>
    <p class="hint">额度用完了就换一家，各站额度互不影响。</p>
    <ul class="hl">${siblings
      .map((s) => `<li><a href="../${esc(s.id)}/">${esc(s.name)}</a> — ${esc(s.subtitle)}</li>`)
      .join('')}</ul>
  </section>
`;

  return pageShell({
    meta,
    css,
    live,
    base: '../../',
    title,
    desc,
    canonical: url,
    jsonLd: [
      breadcrumb(meta, [
        { name: meta.title, url: meta.pagesUrl },
        { name: site.name, url },
      ]),
      faqLd(faq),
    ],
    body,
  });
}
