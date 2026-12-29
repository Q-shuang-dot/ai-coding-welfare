/** ArcaBox 的当前注册说明。只读公开设置，活动金额与模型不写进自动探测数据。 */
import { probeSub2Api } from './sub2api.mjs';

export const ARCABOX_STATUS = 'https://arcabox.org/api/v1/settings/public';

export async function probeArcaBox(site, get) {
  const snap = await probeSub2Api(site, get);
  if (!snap.apiOk) return snap;
  // 通用脚手架已经单独探过 signupUrl；这里复读一次公开设置，不改它的登录或创建账号。
  const res = await get(site.statusApi);
  const d = res?.json?.data;
  if (!res?.ok || !d || !Array.isArray(d.registration_email_suffix_whitelist)) return snap;
  return Object.assign(snap, {
    signupRequirements: [{
      whitelist: d.registration_email_suffix_whitelist.filter((s) => typeof s === 'string'),
      emailVerify: d.email_verify_enabled === true,
    }],
  });
}

/** 只按明确配置的注册方式展示额度入口；额度未知不等于零。 */
export const signupState = (snap) => ({
  state: snap?.registerOpen === false ? 'closed' : snap?.registerOpen === true ? 'open' : 'unknown',
  short: snap?.registerOpen === false ? '已暂停新用户注册' : null,
  note: null,
  methods: snap?.loginMethods ?? [],
});

export const registrationTerms = (snap, lang = 'zh') => {
  const rows = snap?.signupRequirements;
  if (!Array.isArray(rows) || !rows.length) {
    return lang === 'zh'
      ? '注册条件以提交时页面上的提示为准。'
      : 'Check the registration form for current eligibility requirements before submitting.';
  }
  const { whitelist = [], emailVerify } = rows[0];
  if (lang === 'zh') {
    const domains = whitelist.length ? `公开配置列出的邮箱后缀为 ${whitelist.join('、')}` : '公开配置未限定邮箱后缀';
    return emailVerify
      ? `注册需邮箱验证；${domains}（不代表 GitHub 等第三方注册采用相同限制）。`
      : `公开配置未启用邮箱验证；${domains}。`;
  }
  const domains = whitelist.length ? `Configured email suffixes: ${whitelist.join(', ')}` : 'No email suffix restriction is configured publicly';
  return `${emailVerify ? 'Signup requires email verification. ' : 'Public settings do not enable email verification. '}${domains}.${snap.loginMethods?.includes('GitHub') ? ' Third-party signup can have different requirements; check the form.' : ''}`;
};
