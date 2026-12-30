import { createHash } from 'node:crypto';

/** Shared progressive enhancements. Content remains readable without JavaScript. */
function enhance() {
  const status = document.querySelector('#interaction-status');
  let statusTimer;
  const announce = (message) => {
    if (!status) return;
    clearTimeout(statusTimer);
    status.textContent = message;
    statusTimer = setTimeout(() => { status.textContent = ''; }, 6000);
  };
  document.querySelectorAll('.copy').forEach((button) => {
    button.addEventListener('click', async () => {
      const source = button.previousElementSibling;
      const value = button.dataset.copyText ?? source?.textContent ?? '';
      const label = button.dataset.copyLabel || button.textContent;
      button.dataset.copyLabel = label;
      try {
        await navigator.clipboard.writeText(value);
        button.textContent = '已复制 ✓';
        announce('已复制到剪贴板');
        setTimeout(() => { button.textContent = label; }, 1800);
      } catch {
        announce('复制失败，请选中文字手动复制。');
        if (source) {
          const range = document.createRange();
          range.selectNodeContents(source);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
    });
  });
  document.querySelectorAll('[data-os-tabs]').forEach((group) => {
    const tabs = [...group.querySelectorAll('[role=tab]')];
    function select(tab) {
      tabs.forEach((item) => {
        const active = item === tab;
        item.setAttribute('aria-selected', String(active));
        item.tabIndex = active ? 0 : -1;
        document.getElementById(item.getAttribute('aria-controls')).hidden = !active;
      });
    }
    group.querySelector('[role=tablist]').hidden = false;
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => select(tab));
      tab.addEventListener('keydown', (event) => {
        const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
          : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
        if (next !== null) { event.preventDefault(); select(tabs[next]); tabs[next].focus(); }
      });
    });
    select(tabs[0]);
  });

  const rows = [...document.querySelectorAll('#site-rows .row[data-site-id]')];
  if (!rows.length) return;
  const chips = [...document.querySelectorAll('[data-filter]')];
  const search = document.querySelector('.site-search');
  const count = document.querySelector('.filter-count');
  const empty = document.querySelector('.filter-empty');
  const allowed = ['claude', 'openai', 'free', 'paid', 'checkin'];
  let filters = new Set();
  const storageKey = 'welfare-directory-v2:' + location.pathname;
  function restore(useSession) {
    let params = new URLSearchParams(location.search);
    if (!params.has('filters') && !params.has('q') && useSession) {
      try { params = new URLSearchParams(sessionStorage.getItem(storageKey) || ''); } catch {}
    }
    filters = new Set((params.get('filters') || '').split(',').filter((item) => allowed.includes(item)));
    if (filters.has('paid')) filters.delete('free');
    if (search) search.value = params.get('q') || '';
  }
  function apply() {
    const query = (search?.value || '').trim().toLowerCase();
    let shown = 0;
    rows.forEach((row) => {
      const protocols = row.dataset.protocols.split(' ');
      const match = (!filters.has('claude') || protocols.includes('anthropic'))
        && (!filters.has('openai') || protocols.includes('openai'))
        && (!filters.has('free') || row.dataset.paid !== '1')
        && (!filters.has('paid') || row.dataset.paid === '1')
        && (!filters.has('checkin') || row.dataset.checkin === '1')
        && (!query || row.dataset.search.toLowerCase().includes(query));
      row.classList.toggle('hide', !match);
      if (match) shown++;
    });
    chips.forEach((chip) => {
      const active = chip.dataset.filter === 'all' ? !filters.size && !query : filters.has(chip.dataset.filter);
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
    if (count) count.textContent = shown + ' / ' + rows.length + ' 个站点';
    if (empty) empty.hidden = shown > 0;
    const url = new URL(location.href);
    url.searchParams.set('filters', [...filters].sort().join(','));
    if (search?.value) url.searchParams.set('q', search.value); else url.searchParams.delete('q');
    history.replaceState(null, '', url);
    try { sessionStorage.setItem(storageKey, url.search); } catch {}
  }
  chips.forEach((chip) => chip.addEventListener('click', () => {
    const key = chip.dataset.filter;
    if (key === 'all') { filters.clear(); if (search) search.value = ''; }
    else {
      if (key === 'free') filters.delete('paid');
      if (key === 'paid') filters.delete('free');
      if (filters.has(key)) filters.delete(key); else filters.add(key);
    }
    apply();
  }));
  search?.addEventListener('input', apply);
  window.addEventListener('popstate', () => { restore(false); apply(); });
  restore(true);
  apply();

  const selected = new Set();
  const bar = document.querySelector('#compare-bar');
  const dialog = document.querySelector('#platform-comparison');
  if (!bar || !dialog || typeof dialog.showModal !== 'function') return;
  const open = bar.querySelector('[data-compare-open]');
  const picks = [...document.querySelectorAll('[data-compare-pick]')];
  const fields = ['完整优势', '接入协议', '首日额度', '每日额度', '注册门槛', '注册状态', '邀请码', '核对记录'];
  function updateSelection() {
    picks.forEach((pick) => { pick.checked = selected.has(pick.value); });
    bar.hidden = !selected.size;
    bar.querySelector('[data-compare-count]').textContent = '已选 ' + selected.size + ' / 3';
    open.disabled = selected.size < 2;
    const list = bar.querySelector('[data-compare-list]');
    list.replaceChildren();
    selected.forEach((id) => {
      const row = rows.find((item) => item.dataset.siteId === id);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'compare-remove';
      button.textContent = row.dataset.siteName + ' ×';
      button.setAttribute('aria-label', '移除 ' + row.dataset.siteName);
      button.addEventListener('click', () => { selected.delete(id); updateSelection(); });
      list.append(button);
    });
  }
  picks.forEach((pick) => {
    pick.closest('.compare-pick').hidden = false;
    pick.addEventListener('change', () => {
      if (pick.checked && selected.size >= 3) {
        pick.checked = false; announce('最多对比 3 个平台，请先移除一个。'); return;
      }
      if (pick.checked) selected.add(pick.value); else selected.delete(pick.value);
      updateSelection();
    });
  });
  open.addEventListener('click', () => {
    const chosen = [...selected].map((id) => rows.find((row) => row.dataset.siteId === id));
    const table = dialog.querySelector('table');
    table.replaceChildren();
    const caption = document.createElement('caption');
    caption.textContent = '不同计价单位分别展示，不作混合排名。';
    table.append(caption);
    const head = table.createTHead().insertRow();
    ['对比项目', ...chosen.map((row) => row.dataset.siteName)].forEach((text) => {
      const cell = document.createElement('th'); cell.scope = 'col'; cell.textContent = text; head.append(cell);
    });
    const body = table.createTBody();
    fields.forEach((field, index) => {
      const tr = body.insertRow();
      const label = document.createElement('th'); label.scope = 'row'; label.textContent = field; tr.append(label);
      chosen.forEach((row) => { tr.insertCell().textContent = JSON.parse(row.dataset.compareFacts)[index]; });
    });
    const cards = dialog.querySelector('.comparison-cards');
    cards.replaceChildren();
    chosen.forEach((row) => {
      const card = document.createElement('article');
      const heading = document.createElement('h3');
      heading.textContent = row.dataset.siteName;
      const list = document.createElement('dl');
      const facts = JSON.parse(row.dataset.compareFacts);
      fields.forEach((field, index) => {
        const term = document.createElement('dt'); term.textContent = field;
        const detail = document.createElement('dd'); detail.textContent = facts[index];
        list.append(term, detail);
      });
      card.append(heading, list); cards.append(card);
    });
    dialog.showModal();
  });
  bar.querySelector('[data-compare-clear]').addEventListener('click', () => { selected.clear(); updateSelection(); });
  dialog.querySelector('[data-compare-close]').addEventListener('click', () => dialog.close());
}

export const browserSource = '(' + enhance.toString() + ')();\n';
export const browserAsset = 'assets/app.js?v=' + createHash('sha256').update(browserSource).digest('hex').slice(0, 12);
