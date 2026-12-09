// Core: shared namespace, formatting helpers, reusable UI snippets and the
// base class every dashboard component extends.
window.Solar = window.Solar || {};

(() => {
  const S = window.Solar;

  // ---------- Helpers ----------
  S.fmt = (n, decimals = 0) => (n == null || !isFinite(n) ? '–' : Number(n).toFixed(decimals));

  S.esc = (str = '') =>
    String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // Fill "{field}" or "{field:decimals}" placeholders from a data object.
  S.template = (str, data) =>
    String(str).replace(/\{(\w+)(?::(\d))?\}/g, (_, key, d) => S.fmt(data[key], d ? Number(d) : 0));

  // ---------- Reusable HTML snippets (Tailwind classes live here, once) ----------
  const esc = S.esc;
  S.ui = {
    card: 'block rounded-2xl bg-slate-900 p-5 ring-1 ring-white/5',
    label: 'text-sm text-slate-400',
    hint: 'mt-1 text-xs text-slate-500',
    unit: (u) => (u ? `<span class="text-lg font-normal text-slate-400"> ${S.esc(u)}</span>` : ''),
    dot: (color) => `<span class="inline-block h-2.5 w-2.5 rounded-full" style="background:${S.esc(color)}"></span>`,
    pill: (tone) =>
      ({
        emerald: 'rounded-full bg-emerald-500/15 px-3 py-1 text-emerald-300 ring-1 ring-emerald-500/30',
        amber: 'rounded-full bg-amber-500/15 px-3 py-1 text-amber-300 ring-1 ring-amber-500/30',
        rose: 'rounded-full bg-rose-500/15 px-3 py-1 text-rose-300 ring-1 ring-rose-500/30',
      })[tone],
    button: (variant = 'ghost') =>
      ({
        ghost: 'rounded-lg bg-slate-800 px-3 py-1.5 text-sm text-slate-200 ring-1 ring-white/10 hover:bg-slate-700',
        primary: 'rounded-lg bg-emerald-500 px-3 py-1.5 text-sm font-medium text-slate-950 hover:bg-emerald-400',
        danger: 'text-sm text-rose-300 hover:text-rose-200',
      })[variant],
    input: 'mt-1 w-full rounded-lg bg-slate-800 px-3 py-2 text-sm ring-1 ring-white/10 focus:outline-none focus:ring-emerald-400',

    // Segmented toggle: [['30d', '30 days'], ...]. Pair with ui.setSegmented().
    segmented: (options) => `
      <div data-ref="segmented" class="flex rounded-lg bg-slate-800 p-0.5 ring-1 ring-white/10">
        ${options.map(([value, label]) => `<button type="button" data-value="${esc(value)}" class="rounded-md px-2.5 py-1 text-xs">${esc(label)}</button>`).join('')}
      </div>`,
    setSegmented(root, value) {
      for (const btn of root.querySelectorAll('[data-ref="segmented"] [data-value]')) {
        const active = btn.dataset.value === value;
        btn.classList.toggle('bg-slate-600', active);
        btn.classList.toggle('text-white', active);
        btn.classList.toggle('text-slate-400', !active);
      }
    },

    // Small total figure: value in [data-ref=ref], optional sub-line in [data-ref=ref-sub].
    total: (ref, label, unit = '') => `
      <div>
        <div class="text-xs text-slate-500">${esc(label)}</div>
        <div class="text-xl font-semibold"><span data-ref="${ref}">–</span>${unit ? `<span class="text-sm font-normal text-slate-400"> ${esc(unit)}</span>` : ''}</div>
        <div class="text-xs text-slate-500" data-ref="${ref}-sub"></div>
      </div>`,

    // Card heading with optional subtitle, and a slot for controls on the right.
    heading: (title, subtitle = '', controls = '') => `
      <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 class="font-medium">${esc(title)}</h2>
          ${subtitle ? `<p class="mt-1 text-xs text-slate-500">${esc(subtitle)}</p>` : ''}
        </div>
        <div class="flex flex-wrap items-center gap-2">${controls}</div>
      </div>`,

    // Status line colours for sync states.
    tone: (state) => ({ error: 'text-rose-300', ok: 'text-emerald-300', syncing: 'text-amber-300' })[state] || '',
  };

  S.money = (pence) => (pence == null || !isFinite(pence) ? '–' : `£${(pence / 100).toFixed(2)}`);

  // Shared Chart.js colours
  S.chartTheme = { tick: '#64748b', grid: '#1e293b', legend: '#cbd5e1' };

  // ---------- State bus ----------
  // app.js calls publish(); every SolarElement receives the state in update().
  S.state = null;
  S.publish = (state) => {
    S.state = state;
    document.dispatchEvent(new CustomEvent('solar:update', { detail: state }));
  };

  // ---------- Base component ----------
  // Light DOM (no shadow root) so the Tailwind CDN styles everything.
  S.SolarElement = class extends HTMLElement {
    connectedCallback() {
      if (!this._rendered) {
        this.render();
        this._rendered = true;
      }
      this._onUpdate = (e) => this.update(e.detail);
      document.addEventListener('solar:update', this._onUpdate);
      if (S.state) this.update(S.state);
    }
    disconnectedCallback() {
      document.removeEventListener('solar:update', this._onUpdate);
    }
    attr(name, fallback = '') {
      return this.getAttribute(name) ?? fallback;
    }
    ref(name) {
      return this.querySelector(`[data-ref="${name}"]`);
    }
    render() {}
    update() {}
  };
})();
