/** 方舟 Ai (ArcaBox) 的公开设置；它不用 /api/status 与 /api/pricing。 */
import { blankSnapshot, probeUrl } from './newapi.mjs';

export async function probeSub2Api(site, get = probeUrl) {
  const res = await get(site.statusApi);
  const d = res?.ok && res.json && typeof res.json === 'object' ? res.json.data : null;
  const valid = Boolean(d && typeof d === 'object' && typeof d.registration_enabled === 'boolean');
  const err = res?.error ?? (valid ? null : res?.ok ? 'invalid public settings' : `HTTP ${res?.status ?? 0}`);
  const snap = blankSnapshot(site, { apiOk: valid, pricingOk: false, latencyMs: res?.ms ?? null, error: err });
  if (!valid) return snap;
  const methods = [];
  if (d.registration_enabled) methods.push('账号密码');
  if (d.github_oauth_enabled) methods.push('GitHub');
  if (d.google_oauth_enabled) methods.push('Google');
  if (d.linuxdo_oauth_enabled) methods.push('LinuxDO');
  if (d.dingtalk_oauth_enabled) methods.push('钉钉');
  if (d.oidc_oauth_enabled) methods.push('OIDC');
  if (d.wechat_oauth_enabled || d.wechat_oauth_open_enabled || d.wechat_oauth_mp_enabled || d.wechat_oauth_mobile_enabled) methods.push('微信');
  return Object.assign(snap, {
    systemName: typeof d.site_name === 'string' ? d.site_name : null,
    version: typeof d.version === 'string' ? d.version : null,
    registerOpen: d.registration_enabled,
    passwordRegister: d.registration_enabled,
    // Sub2API 的设置里没有可用的公开签到开关，不从前端是否有页面推断。
    loginMethods: methods,
    quotaPublic: false,
    paymentEnabled: d.payment_enabled === true,
    subscriptionEnabled: d.subscription_enabled === true,
    checkinPublic: false,
  });
}
