'use strict';
// The page a new Vercel deployment shows until its settings are complete: a checklist of what is done and what is
// missing, with where to click. It shows only whether each setting is present, never its value.
const { findRedis, hasOtherRedis } = require('./config');

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const code = s => `<code>${esc(s)}</code>`;

function steps(env) {
  const redis = findRedis(env);
  const live = (env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production') && env.KRIP_TEST_MODE !== '1';
  const shiprocket = env.COURIER_PROVIDER === 'shiprocket' && env.SHIPROCKET_EMAIL && env.SHIPROCKET_PASSWORD;
  const hosts = ['SHOP_HOST', 'ADMIN_HOST', 'VENDOR_HOST'];
  const passwords = ['KRIP_OWNER_PASSWORD', 'KRIP_SHOP_PASSWORD'];
  return [
    {
      title: 'Connect the database',
      state: redis ? 'done' : 'todo',
      done: `Connected (${code(redis?.from || '')}).`,
      todo: `${hasOtherRedis(env) ? 'A Redis connection string is set, but not the Upstash REST details. ' : ''}
        In Vercel open your project → <b>Storage</b> → <b>Create Database</b> → <b>Upstash for Redis</b> →
        region <b>Mumbai (ap-south-1)</b> → <b>Connect</b> it to this project. This adds ${code('KV_REST_API_URL')} and
        ${code('KV_REST_API_TOKEN')} by itself.`,
    },
    {
      title: 'Test mode, or live delivery',
      state: !live || shiprocket ? 'done' : 'todo',
      done: live ? 'Live: Shiprocket Quick is set up.' : 'Test mode: test payments and a test rider.',
      todo: `To try the shop first: <b>Settings → Environment Variables</b> → add ${code('KRIP_TEST_MODE')} = ${code('1')}.
        For live deliveries instead: ${code('COURIER_PROVIDER')} = ${code('shiprocket')}, ${code('SHIPROCKET_EMAIL')}
        and ${code('SHIPROCKET_PASSWORD')} (a Shiprocket API user).`,
    },
    {
      title: 'Three web addresses',
      state: hosts.every(k => env[k]) ? 'done' : 'later',
      done: 'Shop, admin portal and vendor portal each have an address.',
      todo: `Needed for the admin and vendor portals. <b>Settings → Domains</b>: add three addresses (for example
        ${code('madhuram.vercel.app')}, ${code('madhuram-admin.vercel.app')}, ${code('madhuram-vendor.vercel.app')}),
        then add them as ${hosts.map(code).join(', ')} under Environment Variables. Still missing:
        ${hosts.filter(k => !env[k]).map(code).join(', ')}.`,
    },
    {
      title: 'First passwords',
      state: passwords.every(k => env[k]) ? 'done' : 'later',
      done: 'The first admin and vendor passwords are set.',
      todo: `Add ${code('KRIP_OWNER_PASSWORD')} (admin portal, user ${code('owner')}) and ${code('KRIP_SHOP_PASSWORD')}
        (vendor portal, user ${code('shop')}), 8 or more characters each. Without them, random passwords are printed
        once in Vercel's logs.`,
    },
  ];
}

function setupPage(env, problems = '') {
  const list = steps(env);
  const icon = { done: '✓', todo: '!', later: '•' };
  const label = { done: 'Done', todo: 'Needed', later: 'Recommended' };
  const items = list.map((s, i) => `
    <li class="${s.state}">
      <span class="mark" aria-hidden="true">${icon[s.state]}</span>
      <div><h2>${i + 1}. ${esc(s.title)} <small>${label[s.state]}</small></h2><p>${s.state === 'done' ? s.done : s.todo}</p></div>
    </li>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Finish setting up the shop</title>
<style>
  body { margin: 0; font: 15px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #15191d; background: #f3f6f5; }
  header { background: linear-gradient(180deg, #066a35, #098540); color: #fff; padding: 28px 20px; }
  header h1 { margin: 0 auto; max-width: 760px; font-size: 24px; }
  header p { margin: 6px auto 0; max-width: 760px; color: #fff; opacity: .92; }
  main { max-width: 760px; margin: 0 auto; padding: 20px; }
  ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
  li { display: flex; gap: 14px; background: #fff; border-radius: 14px; padding: 16px; border: 1px solid #e5e9ec; }
  li.todo { border-color: #f1c4c0; }
  .mark { flex: none; width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; font-weight: 800; color: #fff; background: #0a7f3f; }
  .todo .mark { background: #b42318; }
  .later .mark { background: #a16207; }
  h2 { margin: 2px 0 4px; font-size: 16px; }
  h2 small { font-size: 12px; font-weight: 700; color: #646d76; margin-left: 6px; }
  p { margin: 0; color: #3c434a; }
  code { background: #eef3f0; padding: 1px 5px; border-radius: 5px; font-size: 13px; }
  .redeploy { margin-top: 16px; padding: 16px; border-radius: 14px; background: #e6f5ec; border: 1px solid #cfe9da; }
  details { margin-top: 16px; color: #646d76; font-size: 13px; }
  pre { white-space: pre-wrap; background: #fff; padding: 12px; border-radius: 10px; border: 1px solid #e5e9ec; }
</style></head>
<body>
<header><h1>Almost there: finish setting up the shop</h1>
<p>Madhuram Super Market is deployed on Vercel. Complete the red steps below, then redeploy.</p></header>
<main>
  <ol>${items}</ol>
  <p class="redeploy"><b>Then redeploy.</b> Vercel uses new settings only in a new deployment: open <b>Deployments</b>,
  click <b>⋯</b> next to the newest one and choose <b>Redeploy</b>. This page turns into the shop when everything needed is done.</p>
  ${problems ? `<details><summary>Technical details</summary><pre>${esc(problems)}</pre></details>` : ''}
</main>
</body></html>`;
}

module.exports = { setupPage, setupSteps: steps };
