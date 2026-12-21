// ZyroNett Studio site script
document.documentElement.classList.remove('no-js');

// Mobile menu
const menuBtn = document.getElementById('menuBtn');
const mobileNav = document.getElementById('mobileNav');
if (menuBtn && mobileNav) {
  const setOpen = (open) => {
    mobileNav.classList.toggle('open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  };
  menuBtn.addEventListener('click', () => setOpen(!mobileNav.classList.contains('open')));
  mobileNav.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setOpen(false)));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') setOpen(false); });
}

// Reveal on scroll
const reveals = document.querySelectorAll('.reveal');
if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver(entries => entries.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }), { threshold: 0.08, rootMargin: '0px 0px -40px 0px' });
  reveals.forEach(el => io.observe(el));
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
}));

// Sticky WhatsApp bar on mobile: show after the hero, hide near the footer CTA
const waBar = document.querySelector('.wa-bar');
const hero = document.querySelector('.hero');
const cta = document.querySelector('.cta-sec');
if (waBar && hero) {
  let pastHero = false, atCta = false;
  const upd = () => waBar.classList.toggle('show', pastHero && !atCta);
  new IntersectionObserver(([e]) => { pastHero = !e.isIntersecting; upd(); }).observe(hero);
  if (cta) new IntersectionObserver(([e]) => { atCta = e.isIntersecting; upd(); }).observe(cta);
}

// Year
const year = document.getElementById('year');
if (year) year.textContent = new Date().getFullYear();
