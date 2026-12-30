import { esc, pageShell } from './layout.mjs';
import { usd } from './credits.mjs';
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

export function renderModelsPage({meta,sites,live,css}) {
 const byId=new Map((live?.sites??[]).map(s=>[s.id,s]));
 return pageShell({meta,live,css,base:'../',current:'models/',title:'模型与价格 — '+meta.title,desc:'各平台公开模型与价格，按各站原始单位展示。',canonical:meta.pagesUrl+'models/',body:'<header class="hero"><h1>模型与价格</h1><p class="sub">实际可用性与结算以各站公示为准。</p></header>'+ (modelsTable(sites,byId)||'<p>暂无公开模型数据。</p>')});
}
