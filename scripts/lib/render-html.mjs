/**
 * 生成 docs/index.html（GitHub Pages 落地页）。
 *
 * 这一页只负责「一眼看完所有站」，深度内容分流到 docs/sites/<id>/、/compare/、/status/、/changelog/，
 * 外壳（head / 导航 / 页脚 / JSON-LD）统一走 lib/layout.mjs，别在这儿再写一套。
 */
import { staleHours } from './newapi.mjs';
import { creditPlan, usd, breakdown, usdTotals, othersNote } from './credits.mjs';
import { signupRoute, acceptsNew } from './signup.mjs';
import { esc, fmt, pageShell, faqLd } from './layout.mjs';
import { icon } from './changelog.mjs';
import { coverage } from './history.mjs';
import { archivedAt, archivedReason } from './archived.mjs';
import { pack } from './i18n.mjs';
import { communityBanner } from './community.mjs';
import { publishedProtocols, summaryTags, verificationSummary, feedbackUrl } from './site-summary.mjs';

function claudeSnippet(site, snap) {
  const model = snap?.defaults?.claude ?? '在站内模型列表中选择';
  return [
    `export ANTHROPIC_BASE_URL=${site.endpoints.anthropic}`,
    `export ANTHROPIC_AUTH_TOKEN=你的 API Key`,
    `export ANTHROPIC_MODEL=${model}`,
    `claude`,
  ].join('\n');
}

/** 有公开 Base URL 才给可复制的配置；Codex 号池那类站点只能写清楚去后台哪儿领 */
function accessBlock(site, snap) {
  if (site.endpoints?.anthropic) {
    return `<pre><code>${esc(claudeSnippet(site, snap))}</code></pre>
        <button class="copy" type="button">复制配置</button>`;
  }
  const steps = site.setup?.steps ?? [];
  const note = site.setup?.note ?? '注册登录后在站内后台查看接入方式。';
  return `<p class="desc">${esc(note)}</p>${
    steps.length ? `<ol class="hl">${steps.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>` : ''
  }`;
}

function siteCard(site, snap, repoUrl) {
  const up = Boolean(snap?.online);
  const p = creditPlan(site, snap);
  const route = signupRoute(snap);
  const shut = route.state === 'closed';
  const protocols = publishedProtocols(site);
  const checkin = p.daily != null || snap?.checkinEnabled === true;
  const unknownQuota = site.panel === 'arcabox' || snap?.quotaPublic === false;
  const search = [site.name, site.subtitle, site.remarks, site.register?.summary, ...(site.register?.requirements ?? []), ...summaryTags(site), ...(site.tags ?? []), ...(site.highlights ?? [])].join(' ');

  const credit = p.firstDay != null
    ? `首日 <b${shut ? ' class="struck"' : ''}>${usd(p.firstDay, p.approx, p.unit)}</b>${p.daily != null ? ` / 每天 ${usd(p.daily, p.approx, p.unit)}` : ''}`
    : unknownQuota
      ? '额度待核对'
    : snap?.checkinEnabled
      ? '每日签到'
      : snap?.checkinEnabled === false
        ? '无签到'
        : '额度未知';

  const meta = [
    ...summaryTags(site).map(esc),
    ...(unknownQuota ? ['额度未公开'] : []),
    route.short ? `注册：${esc(route.short)}` : null,
    snap?.latencyMs != null ? `${snap.latencyMs}ms` : null,
    snap?.models?.length ? `${snap.models.length} 模型` : null,
  ].filter(Boolean);

  return `
      <div class="row${site.recommended ? ' featured' : ''}${shut ? ' shut' : ''}" data-search="${esc(search)}" data-protocols="${esc(protocols.join(' '))}" data-paid="${site.paid ? '1' : '0'}" data-checkin="${checkin ? '1' : '0'}" data-online="${up ? '1' : '0'}">
        <div class="status">
          <span class="dot ${snap?.probeBlocked ? 'restricted' : up ? 'up' : 'down'}" title="${snap?.probeBlocked ? '探测受限' : up ? '在线' : '异常'}"></span>
          <span>${esc(site.name)}${site.recommended ? ' <span class="tag">首推</span>' : ''}${site.paid ? ' <span class="tag warn">付费</span>' : ''}${shut ? ' <span class="tag warn">停注</span>' : ''}</span>
        </div>
        <div class="meta">
          <div>${esc(site.remarks ?? site.subtitle)}</div>
          ${meta.length ? `<div class="tags">${meta.map((t) => `<span class="tag">${t}</span>`).join('')}</div>` : ''}
${route.note ? `          <div class="notice">${esc(route.note)}</div>` : ''}
          <div class="verification">${esc(verificationSummary(site, snap))}</div>
        </div>
        <div class="meta">${credit}</div>
        <div class="actions">
          <a class="btn ${shut ? 'btn-ghost' : 'btn-primary'}" href="${esc(site.signupUrl)}" target="_blank" rel="noopener">${
            shut ? `打开 ${esc(site.name)} →` : `${p.unit === 'free' || p.firstDay > 0 || !unknownQuota ? '免费注册' : '注册'} →`
          }</a>
          <a class="btn btn-ghost" href="sites/${esc(site.id)}/">详情 →</a>
${site.inviteCode ? `          <span class="invite-code">邀请码 <code>${esc(site.inviteCode)}</code></span>` : ''}
          <a class="feedback-link" href="${esc(feedbackUrl(repoUrl, site))}" target="_blank" rel="noopener">反馈失效 / 纠错</a>
        </div>
      </div>`;
}

function modelsTable(sites, byId) {
  const rows = [];
  let fixedAny = false;
  for (const s of sites) {
    // 站内单位不是美元的站，价格按它自己的单位显示（credits.unit），别套 $
    const unit = s.credits?.unit ?? 'usd';
    const price = (v) => usd(v, false, unit);
    for (const m of byId.get(s.id)?.models ?? []) {
      // 按次计费的模型没有倍率，接口里的 0 不能照抄（会被读成免费），价格挪到输入列
      const fixed = m.fixedPrice != null;
      if (fixed) fixedAny = true;
      rows.push(
        `<tr><td>${esc(s.name)}</td><td><code>${esc(m.name)}</code></td><td>${fixed ? '按次' : (m.ratio ?? '—')}</td>` +
          `<td>${fixed ? `<b>${price(m.fixedPrice)} / 次</b>` : m.inputPerMTok != null ? price(m.inputPerMTok) : '—'}</td>` +
          `<td>${fixed ? '—' : m.outputPerMTok != null ? price(m.outputPerMTok) : '—'}</td>` +
          `<td>${esc((m.protocols ?? []).join(' / '))}</td></tr>`,
      );
    }
  }
  if (!rows.length) return '';
  let hint = fixedAny
    ? '抓取自各站点公开的定价接口；标「按次」的模型按请求次数计费，与 tokens 无关，其余倍率 1 ≈ $2 / 1M tokens（非美元计价的站按站内单位显示），一切以站内实时公示为准。'
    : '抓取自各站点公开的定价接口；倍率 1 ≈ $2 / 1M tokens（非美元计价的站按站内单位显示），一切以站内实时公示为准。';
  const manualSites = sites.filter((s) => s.modelsSource === 'manual').map((s) => s.name);
  if (manualSites.length) hint += ` ${manualSites.join('、')}的模型与倍率按提供的信息人工登记，以机器人内公示为准。`;
  return `
    <section id="models">
      <h2>可用模型与价格</h2>
      <p class="hint">${hint}</p>
      <div class="table-wrap">
      <table>
        <thead><tr><th>站点</th><th>模型</th><th>倍率</th><th>输入 /1M</th><th>输出 /1M</th><th>协议</th></tr></thead>
        <tbody>${rows.join('')}</tbody>
      </table>
      </div>
    </section>`;
}

/** 首页只放最近几条变动做「这站还活着」的信号，完整列表在 /changelog/ */
function recentSection(groups, history, liveIds) {
  const events = groups.flatMap((g) => g.events).slice(0, 8);
  const cov = coverage(history);
  if (!events.length) return '';
  return `
    <section id="changes">
      <h2>最近变动</h2>
      <p class="hint">CI 每 6 小时比对一次各站快照${
        cov.samples ? `，已攒下 ${cov.samples} 个样本、覆盖约 ${cov.days} 天` : ''
      }。额度调整、掉线恢复、模型上下线都会自动记一条。</p>
      <ul class="events">${events
        .map(
          (e) =>
            `<li><span class="ev-ico">${icon(e.type)}</span><span>${esc(e.text)}</span>${
              e.siteId && liveIds.has(e.siteId) ? ` <a class="ev-site" href="sites/${esc(e.siteId)}/">详情</a>` : ''
            } <span class="muted">${esc(String(e.at ?? '').slice(0, 10))}</span></li>`,
        )
        .join('')}</ul>
    </section>`;
}

const FAQ = [
  ['注册完看不到额度？', '公益站额度多在登录时结算，退出后重新登录一次通常就到账；余额短暂显示 $0 属于展示问题，稍后刷新即可。'],
  ['Claude Code 报 401？', 'Anthropic 协议的 Base URL 不要带 /v1；再确认 Key 完整、模型名在站内可用清单里、客户端属于该站支持的类型。'],
  ['返回 400 content blocked？', '部分站点只放行中 / 英 / 法 / 德 / 俄，提示词混入其它语言会被上游拦截。'],
  ['会不会顶掉我的 Claude 订阅登录？', '会。环境变量优先级更高，想切回订阅登录就 unset ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_MODEL 后重开终端。'],
];

export function renderHtml({ meta, sites, live, css, groups = [], history, archived = [] }) {
  const t = pack('zh');
  const byId = new Map((live?.sites ?? []).map((s) => [s.id, s]));  const welfareSites = sites;
  const online = welfareSites.filter((s) => byId.get(s.id)?.online).length;
  // 停注的站点不进「新用户能拿多少」的口径，也不当首屏主按钮（详见 lib/signup.mjs）
  const openSites = welfareSites.filter((s) => acceptsNew(byId.get(s.id)));
  const closedSites = welfareSites.filter((s) => !acceptsNew(byId.get(s.id)));
  const plans = openSites.map((s) => creditPlan(s, byId.get(s.id)));
  // 合计只算美元站：积分与美元没有公开换算，混着加就是编数字（详见 lib/credits.mjs）
  const { best, total, others } = usdTotals(plans);
  const extra = othersNote(others);
  const first = openSites.find((s) => s.recommended) ?? openSites[0] ?? null;
  const desc = `${meta.tagline}。当前收录 ${welfareSites.length} 个福利站，${online} 个在线${
    closedSites.length ? `、${openSites.length} 个还收新用户` : ''
  }${best ? `，单站首日最高可得 $${best} 免费额度，还收新用户的美元站全注册约 $${total}` : ''}${
    extra ? `；${extra}` : ''
  }。`;

  const body = `  <header class="hero">
    <h1>${esc(meta.title)}</h1>
    <p class="sub">${esc(meta.tagline)}</p>
    <div class="pills">
      <span class="pill">收录 <b>${welfareSites.length}</b> 站</span>
      <span class="pill">在线 <b>${online}/${welfareSites.length}</b></span>
      ${closedSites.length ? `<span class="pill">可注册 <b>${openSites.length}/${welfareSites.length}</b></span>` : ''}
      ${best ? `<span class="pill">首日最高 <b>$${best}</b></span>` : ''}
      ${total > best ? `<span class="pill">美元站全注册约 <b>$${total}</b></span>` : ''}
      <span class="pill">数据更新 <b>${esc(fmt(live?.generatedAt))}</b></span>
    </div>
    <div class="cta-row">
      ${
        // 一个还收人的站都没有时，首屏主按钮不能继续喊「立即免费注册」——点进去也注册不了
        first
          ? `<a class="btn btn-primary" href="${esc(first.signupUrl)}" target="_blank" rel="noopener">立即免费注册 ${esc(first.name)} →</a>`
          : `<a class="btn btn-primary" href="#welfare">收录的站现在都停注了，看看各站状态 →</a>`
      }
      <a class="btn btn-ghost" href="${esc(meta.repoUrl)}" target="_blank" rel="noopener">GitHub 仓库 ⭐</a>
    </div>
    ${communityBanner(meta, t.community)}
  </header>
  <section id="welfare">
    <h2>福利站总览</h2>
    <p class="hint">可用性与公开接口数据定时探测；活动与门槛按人工核对日期查看。工具标签按已登记的公开接入地址展示，自动探测不等于赠金到账核验。</p>
    ${
      closedSites.length
        ? `<p class="hint">🟡 ${esc(
            closedSites.map((s) => s.name).join('、'),
          )} 的接口自报已关闭新用户注册，卡片上的额度已划掉、也没算进上面的合计——站点本身还在跑，老用户不受影响，重新开放会记进变动日志。</p>`
        : ''
    }
    ${extra ? `<p class="hint">${esc(extra)}——站内积分与美元没有公开换算关系，未计入上面的美元合计。</p>` : ''}
    ${
      welfareSites.length > 3
        ? `<div class="filters">
      <div class="chips" role="group" aria-label="按协议或类型筛选">
        <button type="button" class="filter-chip active" data-filter="all">全部 <span class="n">${welfareSites.length}</span></button>
        <button type="button" class="filter-chip" data-filter="claude">Claude Code</button>
        <button type="button" class="filter-chip" data-filter="openai">Codex / OpenAI</button>
        <button type="button" class="filter-chip" data-filter="free">免费</button>
        <button type="button" class="filter-chip" data-filter="paid">付费</button>
        <button type="button" class="filter-chip" data-filter="checkin">有签到</button>
      </div>
      <input type="search" class="site-search" placeholder="搜站名 / 优势 / 注册条件…" aria-label="搜索站点">
      <span class="filter-count" aria-live="polite">${welfareSites.length} 个站点</span>
    </div>
    <p class="hint filter-empty" hidden>没有符合条件的站点，换个筛选试试。</p>`
        : ''
    }
    <div class="rows" id="site-rows">
      <div class="row head"><div>站点</div><div>说明</div><div>额度 / 状态</div><div>操作</div></div>
      ${welfareSites.map((s) => siteCard(s, byId.get(s.id), meta.repoUrl)).join('')}
    </div>
  </section>
${modelsTable(welfareSites, byId)}
${recentSection(groups, history, new Set([...sites, ...archived].map((s) => s.id)))}
${archiveSection(archived)}
  <section id="faq">
    <h2>常见问题</h2>
    <p class="hint">踩坑集中在这四个。</p>
    ${FAQ.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('\n    ')}
  </section>
<script>
document.querySelectorAll('.copy').forEach(function (btn) {
  btn.addEventListener('click', function () {
    var pre = btn.previousElementSibling;
    navigator.clipboard.writeText(pre.innerText).then(function () {
      btn.textContent = '已复制 ✓';
      setTimeout(function () { btn.textContent = '复制配置'; }, 1800);
    });
  });
});

// 首页筛选：纯前端，不改数据、不加依赖；关掉 JS 时只是筛选按钮不生效，表格照样完整
(function () {
  var chips = Array.prototype.slice.call(document.querySelectorAll('.filter-chip'));
  var rows = Array.prototype.slice.call(document.querySelectorAll('#site-rows .row:not(.head)'));
  var search = document.querySelector('.site-search');
  var count = document.querySelector('.filter-count');
  var empty = document.querySelector('.filter-empty');
  if (!chips.length || !rows.length) return;
  var active = 'all';

  function match(row) {
    var protocols = row.getAttribute('data-protocols') || '';
    if (active === 'claude' && protocols.indexOf('anthropic') < 0) return false;
    if (active === 'openai' && protocols.indexOf('openai') < 0) return false;
    if (active === 'free' && row.getAttribute('data-paid') === '1') return false;
    if (active === 'paid' && row.getAttribute('data-paid') !== '1') return false;
    if (active === 'checkin' && row.getAttribute('data-checkin') !== '1') return false;
    var q = (search && search.value ? search.value : '').trim().toLowerCase();
    return !q || (row.getAttribute('data-search') || '').toLowerCase().indexOf(q) >= 0;
  }

  function apply() {
    var shown = 0;
    rows.forEach(function (row) {
      var ok = match(row);
      row.classList.toggle('hide', !ok);
      if (ok) shown += 1;
    });
    if (count) count.textContent = shown + ' / ' + rows.length + ' 个站点';
    if (empty) empty.hidden = shown > 0;
  }

  chips.forEach(function (chip) {
    chip.addEventListener('click', function () {
      active = chip.getAttribute('data-filter');
      chips.forEach(function (c) { c.classList.toggle('active', c === chip); });
      apply();
    });
  });
  if (search) search.addEventListener('input', apply);
  apply();
})();
</script>`;

  // ItemList 让搜索引擎和 AI 抓取时知道这页是「福利站的清单」，每项指向各自的详情页
  const itemList = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: meta.title,
    numberOfItems: welfareSites.length,
    itemListElement: welfareSites.map((s, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: s.name,
      description: s.subtitle,
      url: `${meta.pagesUrl}sites/${s.id}/`,
    })),
  };

  return pageShell({
    meta,
    css,
    live,
    base: '',
    current: '',
    title: `${meta.title} — ${meta.tagline}`,
    desc,
    canonical: meta.pagesUrl,
    jsonLd: [itemList, faqLd(FAQ)],
    body,
  });
}

/**
 * 「历史区」：死站不删名。
 *
 * 落地页是别人第一次看到这个仓库的地方，也是最容易被问「怎么没有 XX 站」的地方；
 * 留一栏归档记录，既解释了消失，也证明这个列表是被人维护的、不是爬来的。
 */
function archiveSection(archived) {
  if (!archived.length) return '';
  return `  <section id="archive">
    <h2>📦 历史区 · 已停用站点</h2>
    <p class="hint">这些站已确认不可用，只留名与归档原因：不再推荐注册、不展示额度、也不再定时探测。历史变动见 <a href="changelog/">变动日志</a>。</p>
    <ul class="hl">${archived
      .map(
        (s) =>
          `<li><b>${esc(s.name)}</b>${archivedAt(s) ? `（<code>${esc(archivedAt(s))}</code> 归档）` : ''} — ${esc(
            archivedReason(s),
          )}</li>`,
      )
      .join('')}</ul>
  </section>\n`;
}
