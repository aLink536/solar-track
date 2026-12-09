// <settings-dialog> — Settings button + modal for EcoFlow and Octopus keys,
// saved in localStorage (this browser only).
//   <settings-dialog></settings-dialog>
(() => {
  const { ui, esc } = Solar;

  const REGIONS = [
    ['https://api-e.ecoflow.com', 'Europe / UK'],
    ['https://api-a.ecoflow.com', 'Americas'],
    ['https://api.ecoflow.com', 'Global / other'],
  ];
  // Open-Meteo azimuth convention: 0 = south, negative = east, positive = west.
  const DIRECTIONS = [
    ['0', 'South'],
    ['-45', 'South-east'],
    ['45', 'South-west'],
    ['-90', 'East'],
    ['90', 'West'],
    ['-135', 'North-east'],
    ['135', 'North-west'],
    ['180', 'North'],
  ];
  const TEXT_FIELDS = ['efUserId', 'bleSn', 'accessKey', 'secretKey', 'sn', 'appId', 'appSecret', 'octopusKey', 'octopusAccount', 'lat', 'lon'];
  const NUMBER_FIELDS = { pollSeconds: [10, 30], unitRateP: [0, 25], tilt: [0, 30], azimuth: [-180, 0], panelWp: [1, 1000], inverterW: [1, 800] }; // [min, default]

  const select = (label, name, options) => `
    <label class="block">
      <span class="text-sm text-slate-300">${esc(label)}</span>
      <select name="${name}" class="${ui.input}">
        ${options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}
      </select>
    </label>`;

  // ---------- Reusable snippets ----------
  const field = (label, name, { type = 'text', help = '', attrs = '' } = {}) => `
    <label class="block">
      <span class="text-sm text-slate-300">${esc(label)}</span>
      <input name="${name}" type="${type}" class="${ui.input}" autocomplete="off" spellcheck="false" ${attrs} />
      ${help ? `<span class="${ui.hint} block">${esc(help)}</span>` : ''}
    </label>`;

  // Collapsible group of fields.
  const section = (title, body, { open = false } = {}) => `
    <details class="rounded-xl bg-slate-950/50 p-4 ring-1 ring-white/5" ${open ? 'open' : ''}>
      <summary class="cursor-pointer text-sm font-medium text-slate-200">${esc(title)}</summary>
      <div class="mt-3 space-y-4">${body}</div>
    </details>`;

  // "Test" button with status text and a response box. Wired up by name in TESTS below.
  const testBlock = (name, label) => `
    <div class="flex items-center gap-3">
      <button type="button" data-test="${name}" class="${ui.button('ghost')} shrink-0">${esc(label)}</button>
      <span data-ref="${name}-status" class="text-xs"></span>
    </div>
    <pre data-ref="${name}-out" class="hidden max-h-48 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-300 ring-1 ring-white/5"></pre>`;

  // Each test receives the values currently typed in the form, saved or not.
  const TESTS = {
    ecoflowWebBLE: (cfg) => Solar.ecoflowWebBLE.test(cfg),
    ecoflowHistory: (cfg) => Solar.ecoflowHistory.test(cfg),
    octopus: (cfg) => Solar.octopus.test(cfg),
    weather: (cfg) => Solar.weather.test(cfg),
  };

  customElements.define(
    'settings-dialog',
    class extends HTMLElement {
      connectedCallback() {
        if (this._rendered) return;
        this._rendered = true;
        this.innerHTML = `
          <button type="button" data-ref="open" class="${ui.button('ghost')}">⚙︎ Settings</button>
          <dialog data-ref="dialog" class="m-auto max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-slate-900 p-0 text-slate-100 ring-1 ring-white/10 backdrop:bg-black/60">
            <form method="dialog" class="space-y-4 p-6">
              <div>
                <h2 class="text-lg font-semibold">Settings</h2>
                <p class="${ui.hint}">Keys are saved only in this browser.</p>
              </div>

              ${select('Solar data source', 'solarSource', [['auto', 'Auto (Bluetooth, API or demo)'], ['webble', 'Bluetooth: direct to inverter'], ['cloud', 'EcoFlow Cloud API'], ['demo', 'Demo']])}
              ${section(
                'Bluetooth: direct to inverter',
                `<p class="${ui.hint}">Reads the STREAM microinverter or PowerStream over Bluetooth from this browser: no cloud needed. Needs Chrome or Edge, with this page served from localhost or HTTPS, and the inverter bound to your EcoFlow account. Close the EcoFlow app first: the inverter accepts one Bluetooth login at a time.</p>
                ${field('EcoFlow user ID', 'efUserId', { attrs: 'inputmode="numeric"', help: 'The numeric ID of the account the inverter is bound to. See README → Finding your user ID.' })}
                ${field('Inverter serial number', 'bleSn', { help: 'Starts with BK01, BK02 (STREAM) or HW51 (PowerStream). Blank = the serial in EcoFlow: live solar.' })}
                ${testBlock('ecoflowWebBLE', 'Connect & read')}`,
              )}
              ${section(
                'EcoFlow: live solar',
                `
                <p class="${ui.hint}">Create keys at developer.ecoflow.com.</p>
                ${field('Access key', 'accessKey')}
                ${field('Secret key', 'secretKey', { type: 'password' })}
                ${field('Inverter serial number', 'sn', { help: 'EcoFlow app → device → settings' })}
                ${select('Region', 'host', REGIONS)}
                ${field('Check every (seconds)', 'pollSeconds', { type: 'number', attrs: 'min="10" step="5"' })}`,
                { open: true },
              )}

              ${section(
                'EcoFlow: history API (V3), optional',
                `
                <p class="${ui.hint}">Fetches up to 2 years of daily totals. Leave blank to try your access/secret keys above.</p>
                ${field('App ID', 'appId')}
                ${field('App secret', 'appSecret', { type: 'password' })}
                ${testBlock('ecoflowHistory', 'Test history API')}`,
              )}

              ${section(
                'Octopus Energy: grid usage',
                `
                <p class="${ui.hint}">Octopus account → Personal details → API access. Meter and tariff are found automatically.</p>
                ${field('API key', 'octopusKey', { type: 'password', help: 'Starts with sk_live_' })}
                ${field('Account number', 'octopusAccount', { help: 'e.g. A-1234ABCD' })}
                ${field('Fallback unit rate (p/kWh)', 'unitRateP', {
                  type: 'number',
                  attrs: 'min="0" step="0.01"',
                  help: 'Used for savings when the tariff rate is unavailable (e.g. Economy 7)',
                })}
                ${testBlock('octopus', 'Test Octopus')}`,
              )}

              ${section(
                'Weather & panels',
                `
                <p class="${ui.hint}">For the solar forecast and expected output. Location is rounded to ~1 km and sent only to Open-Meteo (free, no key needed).</p>
                <div class="grid grid-cols-2 gap-3">
                  ${field('Latitude', 'lat', { attrs: 'inputmode="decimal" placeholder="51.50"' })}
                  ${field('Longitude', 'lon', { attrs: 'inputmode="decimal" placeholder="-0.12"' })}
                </div>
                <div class="flex items-center gap-3">
                  <button type="button" data-ref="locate" class="${ui.button('ghost')} shrink-0">Use my location</button>
                  <span data-ref="locate-status" class="text-xs text-slate-400"></span>
                </div>
                <div class="grid grid-cols-2 gap-3">
                  ${field('Panel tilt (°)', 'tilt', { type: 'number', attrs: 'min="0" max="90"', help: '0 = flat, 90 = vertical (balcony rail)' })}
                  ${select('Panels face', 'azimuth', DIRECTIONS)}
                  ${field('Panel total (W)', 'panelWp', { type: 'number', attrs: 'min="1"', help: '2 × 500 W = 1000' })}
                  ${field('Inverter limit (W)', 'inverterW', { type: 'number', attrs: 'min="1"' })}
                </div>
                ${testBlock('weather', 'Test forecast')}`,
              )}

              <div class="flex items-center justify-between gap-2 pt-2">
                <button type="button" data-ref="clear" class="${ui.button('danger')}">Clear today's readings</button>
                <!-- Save comes first in the DOM so Enter saves; row-reverse puts it on the right -->
                <div class="flex flex-row-reverse gap-2">
                  <button value="save" class="${ui.button('primary')}">Save</button>
                  <button value="cancel" formnovalidate class="${ui.button('ghost')}">Cancel</button>
                </div>
              </div>
            </form>
          </dialog>`;

        const dialog = this.querySelector('[data-ref="dialog"]');
        const form = dialog.querySelector('form');
        const $ = (ref) => this.querySelector(`[data-ref="${ref}"]`);

        const formValues = () => {
          const values = Object.fromEntries(new FormData(form));
          for (const k of TEXT_FIELDS) values[k] = (values[k] || '').trim();
          for (const [k, [min, fallback]] of Object.entries(NUMBER_FIELDS)) {
            const n = Number(values[k]);
            values[k] = values[k] === '' || !isFinite(n) ? fallback : Math.max(min, n);
          }
          return values;
        };

        // Browser location prompt (may be blocked on pages opened from disk: type it in instead).
        $('locate').addEventListener('click', () => {
          const status = $('locate-status');
          if (!navigator.geolocation) return (status.textContent = 'Not supported in this browser');
          status.textContent = 'Locating…';
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              form.elements.lat.value = pos.coords.latitude.toFixed(2);
              form.elements.lon.value = pos.coords.longitude.toFixed(2);
              status.textContent = 'Done: press Save to keep it';
            },
            (err) => (status.textContent = `Couldn't get location (${err.message || 'denied'}): enter it manually`),
            { timeout: 10000 },
          );
        });

        $('open').addEventListener('click', () => {
          const cfg = Solar.settings.load();
          for (const [k, v] of Object.entries(cfg)) if (form.elements[k]) form.elements[k].value = v;
          dialog.showModal();
        });

        for (const btn of this.querySelectorAll('[data-test]')) {
          btn.addEventListener('click', async () => {
            const name = btn.dataset.test;
            const status = $(`${name}-status`);
            const out = $(`${name}-out`);
            btn.disabled = true;
            status.className = 'text-xs text-slate-400';
            status.textContent = 'Testing…';
            const result = await TESTS[name]({ ...Solar.settings.load(), ...formValues() });
            btn.disabled = false;
            status.className = `text-xs ${result.ok ? 'text-emerald-300' : 'text-rose-300'}`;
            status.textContent = result.message;
            out.textContent = result.body ? JSON.stringify(result.body, null, 2) : '';
            out.classList.toggle('hidden', !result.body);
          });
        }

        $('clear').addEventListener('click', () => {
          if (confirm("Clear today's readings from this browser?")) {
            document.dispatchEvent(new CustomEvent('solar:clear-history'));
          }
        });

        dialog.addEventListener('close', () => {
          if (dialog.returnValue === 'save') Solar.settings.save(formValues());
        });
      }
    },
  );
})();
