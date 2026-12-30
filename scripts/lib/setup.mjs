import { esc } from './layout.mjs';

export const apiKeyName = (site) => site.id.toUpperCase().replace(/[^A-Z0-9_]/g, '_') + '_API_KEY';

/** Template only: authenticated provider and model compatibility still need checking. */
export function codexConfig(site, model, name = site.name) {
  const quote = (value) => JSON.stringify(String(value));
  return [
    'model = ' + quote(model), 'model_provider = ' + quote(site.id), '',
    '[model_providers.' + quote(site.id) + ']', 'name = ' + quote(name),
    'base_url = ' + quote(site.endpoints.openai), 'env_key = ' + quote(apiKeyName(site)),
    'wire_api = "responses"',
  ].join('\n');
}

export const copyBlock = (text) => '<pre><code>' + esc(text) + '</code></pre><button class="copy" type="button">复制配置</button>';

export function osTabs(id, variants) {
  const tabs = variants.map(([os], i) => '<button type="button" role="tab" id="' + id + '-tab-' + i + '" aria-controls="' + id + '-panel-' + i + '" aria-selected="' + (i === 0) + '">' + esc(os) + '</button>');
  const panels = variants.map(([os, text], i) => '<div role="tabpanel" id="' + id + '-panel-' + i + '" aria-labelledby="' + id + '-tab-' + i + '"><p class="hint">' + esc(os) + '</p>' + copyBlock(text) + '</div>');
  return '<div data-os-tabs><div role="tablist" aria-label="操作系统" hidden>' + tabs.join('') + '</div>' + panels.join('') + '</div>';
}
