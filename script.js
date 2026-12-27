// ZyroNett Studio site script
document.documentElement.classList.remove('no-js');

// Mobile menu
const menuBtn = document.getElementById('menuBtn');
const mobileNav = document.getElementById('mobileNav');
const waBarWrap = document.getElementById('waBarWrap');
const waBarClose = document.getElementById('waBarClose');
let waDismissed = false;
try { waDismissed = sessionStorage.getItem('zn_wa_dismissed') === '1'; } catch {}

let pastHero = false, atCta = false;
const syncWaBar = () => {
  if (!waBarWrap) return;
  const menuOpen = mobileNav && mobileNav.classList.contains('open');
  waBarWrap.classList.toggle('show', !waDismissed && !menuOpen && pastHero && !atCta);
};

if (menuBtn && mobileNav) {
  const setOpen = (open) => {
    mobileNav.classList.toggle('open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    syncWaBar();
  };
  menuBtn.addEventListener('click', () => setOpen(!mobileNav.classList.contains('open')));
  mobileNav.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setOpen(false)));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') setOpen(false); });
  document.addEventListener('click', e => {
    if (mobileNav.classList.contains('open') && !mobileNav.contains(e.target) && !menuBtn.contains(e.target)) {
      setOpen(false);
    }
  });
}

// Reveal on scroll — also reveals sections at or above viewport bottom so anchor jumps never leave content hidden
const reveals = Array.from(document.querySelectorAll('.reveal'));
const revealVisibleAndAbove = () => {
  const triggerY = window.innerHeight + 80;
  reveals.forEach(el => {
    if (el.classList.contains('in')) return;
    const rect = el.getBoundingClientRect();
    if (rect.top <= triggerY) {
      el.classList.add('in');
    }
  });
};

if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver(entries => entries.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }), { threshold: 0.05, rootMargin: '0px 0px -20px 0px' });
  reveals.forEach(el => io.observe(el));
  requestAnimationFrame(revealVisibleAndAbove);
  window.addEventListener('scroll', revealVisibleAndAbove, { passive: true });
  window.addEventListener('hashchange', () => setTimeout(revealVisibleAndAbove, 120));
  window.addEventListener('resize', revealVisibleAndAbove, { passive: true });
} else {
  reveals.forEach(el => el.classList.add('in'));
}

// Project filters
const filters = document.querySelectorAll('.filter');
const cases = document.querySelectorAll('.case');
filters.forEach(btn => btn.addEventListener('click', () => {
  const f = btn.dataset.f;
  filters.forEach(b => { const on = b === btn; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', String(on)); });
  cases.forEach(c => {
    const show = f === 'all' || c.dataset.cat === f;
    c.hidden = !show;
    if (show) c.classList.add('in');
  });
  revealVisibleAndAbove();
}));

// Sticky WhatsApp bar on mobile: show after the hero, hide near the footer CTA, allow dismiss
const hero = document.querySelector('.hero');
const cta = document.querySelector('.cta-sec');
if (waBarWrap && hero) {
  new IntersectionObserver(([e]) => { pastHero = !e.isIntersecting; syncWaBar(); }).observe(hero);
  if (cta) new IntersectionObserver(([e]) => { atCta = e.isIntersecting; syncWaBar(); }).observe(cta);
  if (waBarClose) {
    waBarClose.addEventListener('click', () => {
      waDismissed = true;
      try { sessionStorage.setItem('zn_wa_dismissed', '1'); } catch {}
      syncWaBar();
    });
  }
}

// Year
const year = document.getElementById('year');
if (year) year.textContent = new Date().getFullYear();
