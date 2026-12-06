// KRIP 3D motion: opening animation, tilt on cards, 3D carousels, scroll reveal, the product's flight into the cart
// and the order celebration. Everything here is decoration: the shop works the same without it, and it is switched
// off when the device asks for reduced motion (and in automated browsers, unless the page is opened with ?motion=1).
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const forced = /[?&]motion=1\b/.test(location.search);
  const on = () => !reduce.matches && (!navigator.webdriver || forced);
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  if (on()) document.documentElement.classList.add('motion');

  // ---------- Opening animation (once per visit) ----------
  window.kripIntro = new Promise(resolve => {
    const el = $('#intro');
    let seen = false;
    try { seen = sessionStorage.getItem('krip.intro') === '1'; } catch { /* private mode */ }
    if (!el || !on() || (seen && !/[?&]intro=1\b/.test(location.search))) { el?.remove(); resolve(); return; }
    try { sessionStorage.setItem('krip.intro', '1'); } catch { /* private mode */ }
    el.hidden = false;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.classList.add('out');
      setTimeout(() => { el.remove(); resolve(); }, 300);
    };
    el.addEventListener('click', finish);
    addEventListener('keydown', finish, { once: true });
    setTimeout(finish, 700); // 0.7 s on screen + 0.3 s fade = 1 second
  });

  // ---------- Tilt toward the pointer (mouse and trackpad) ----------
  let tiltEl = null;
  let frame = 0;
  let px = 0;
  let py = 0;
  const untilt = el => { el.style.removeProperty('--rx'); el.style.removeProperty('--ry'); };
  document.addEventListener('pointermove', e => {
    if (!on() || !fine.matches) return;
    const el = e.target.closest?.('[data-tilt]') || null;
    if (tiltEl && tiltEl !== el) untilt(tiltEl);
    tiltEl = el;
    if (!el) return;
    px = e.clientX;
    py = e.clientY;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!tiltEl) return;
      const r = tiltEl.getBoundingClientRect();
      const x = (px - r.left) / r.width - 0.5;
      const y = (py - r.top) / r.height - 0.5;
      const max = tiltEl.classList.contains('feat') || tiltEl.classList.contains('theme-card') ? 16 : 10;
      tiltEl.style.setProperty('--ry', `${(x * max).toFixed(2)}deg`);
      tiltEl.style.setProperty('--rx', `${(-y * max).toFixed(2)}deg`);
    });
  }, { passive: true });
  document.addEventListener('pointerleave', () => { if (tiltEl) untilt(tiltEl); tiltEl = null; });

  // ---------- 3D carousel: tiles turn as they slide past the middle (touch screens) ----------
  function coverflow(rail) {
    if (!rail || !on() || fine.matches) return;
    const c = rail.getBoundingClientRect();
    if (!c.width) return;
    const mid = c.left + c.width / 2;
    for (const t of rail.children) {
      const r = t.getBoundingClientRect();
      const d = (r.left + r.width / 2 - mid) / c.width; // about -0.6 … 0.6
      t.style.setProperty('--ry', `${(-d * 26).toFixed(2)}deg`);
    }
  }
  document.addEventListener('scroll', e => {
    const t = e.target;
    if (t.classList?.contains('feat-rail') || t.classList?.contains('theme-rail')) requestAnimationFrame(() => coverflow(t));
  }, { capture: true, passive: true });

  // ---------- Reveal sections as they scroll into view ----------
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      en.target.classList.add('in');
      io.unobserve(en.target);
    }
  }, { rootMargin: '0px 0px -6% 0px', threshold: 0.06 }) : null;

  function scan() {
    const fresh = $$('[data-reveal]:not(.in)');
    if (!io || !on()) { fresh.forEach(el => el.classList.add('in')); return; }
    fresh.forEach(el => io.observe(el));
    $$('.feat-rail, .theme-rail').forEach(coverflow);
  }
  document.addEventListener('krip:rendered', scan);
  addEventListener('resize', () => $$('.feat-rail, .theme-rail').forEach(coverflow));

  // ---------- ADD: the button flips into the counter and the picture flies into the cart ----------
  const shown = el => !!el && !el.hidden && el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;
  const bump = el => { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); };

  document.addEventListener('krip:add', e => {
    const { id, first, from } = e.detail || {};
    if (!on()) return;
    if (first) {
      $$(`[data-ctl="${CSS.escape(id)}"] .stepper`).forEach(s => { s.classList.remove('flip'); void s.offsetWidth; s.classList.add('flip'); });
    }
    const target = [$('#cartBar'), $('#cartBtn')].find(shown);
    if (!from || !target || !from.rect.width) return;
    const size = 58;
    const t = target.getBoundingClientRect();
    const x0 = from.rect.left + from.rect.width / 2 - size / 2;
    const y0 = from.rect.top + from.rect.height / 2 - size / 2;
    const x1 = t.left + Math.min(t.width / 2, 36) - size / 2;
    const y1 = t.top + t.height / 2 - size / 2;
    const peak = Math.min(y0, y1) - Math.max(80, Math.abs(x1 - x0) * 0.25);

    const outer = document.createElement('div');
    outer.className = 'fly-x';
    const inner = document.createElement('div');
    inner.className = 'fly';
    if (from.src) {
      const img = document.createElement('img');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.src = from.src;
      inner.appendChild(img);
    }
    outer.appendChild(inner);
    document.body.appendChild(outer);
    const ms = 720;
    // Two layers make a true arc: one moves sideways at an even pace, the other rises then drops.
    outer.animate([{ transform: `translateX(${x0}px)` }, { transform: `translateX(${x1}px)` }],
      { duration: ms, easing: 'cubic-bezier(.35,0,.65,1)', fill: 'forwards' });
    const fly = inner.animate([
      { transform: `translateY(${y0}px) scale(1) rotateY(0deg)`, easing: 'cubic-bezier(.2,.7,.4,1)' },
      { transform: `translateY(${peak}px) scale(.85) rotateY(170deg) rotateZ(-10deg)`, offset: 0.45, easing: 'cubic-bezier(.6,0,.85,.45)' },
      { transform: `translateY(${y1}px) scale(.32) rotateY(360deg)`, opacity: 0.55 },
    ], { duration: ms, fill: 'forwards' });
    fly.onfinish = () => { outer.remove(); bump(target); };
  });

  // ---------- Free-delivery bar swings up ----------
  document.addEventListener('krip:dealbar', () => {
    if (!on()) return;
    const b = $('#dealBar');
    b.classList.remove('enter');
    void b.offsetWidth;
    b.classList.add('enter');
  });

  // ---------- Order placed: a 3D tick and confetti ----------
  document.addEventListener('krip:ordered', () => {
    if (!on()) return;
    const colors = ['#0a7f3f', '#19b35d', '#ffffff', '#9be3b4', '#05502a', '#d9f7e4'];
    const wrap = document.createElement('div');
    wrap.className = 'celebrate';
    let html = '<div class="celebrate-badge"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg></div>';
    for (let i = 0; i < 40; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = 110 + Math.random() * 240;
      html += `<i class="confetti" style="--x:${(Math.cos(a) * d).toFixed(0)}px;--y:${(Math.sin(a) * d - 70).toFixed(0)}px;` +
        `--r:${(Math.random() * 720 - 360).toFixed(0)}deg;background:${colors[i % colors.length]};animation-delay:${(Math.random() * 0.15).toFixed(2)}s"></i>`;
    }
    wrap.innerHTML = html;
    document.body.appendChild(wrap);
    setTimeout(() => wrap.remove(), 1800);
  });
})();
