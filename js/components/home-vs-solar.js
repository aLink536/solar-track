// <home-vs-solar> — Octopus grid import vs solar: home usage, solar share,
// savings, and a half-hourly view of a single day. Needs Chart.js and compare.js.
//   <home-vs-solar range="30d" height="16rem"></home-vs-solar>
//
// Click a day's bar (30-day view) to see its half-hours.
(() => {
  const { ui, esc, fmt, money, chartTheme } = Solar;

  const RANGES = [
    ['30d', '30 days'],
    ['12m', '12 months'],
  ];
  const C = { grid: '#64748b', solar: '#fcd34d', spill: '#fb923c', export: '#fcd34d55', temp: '#f472b6' };

  const dateLabel = (date, opts = { weekday: 'short', day: 'numeric', month: 'short' }) =>
    new Date(`${date}T12:00:00`).toLocaleDateString([], opts);
  const pct = (x) => `${fmt(x * 100)}%`;

  const barOptions = (extra = {}) => ({
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    scales: {
      x: { stacked: true, ticks: { color: chartTheme.tick, maxRotation: 0, autoSkipPadding: 8 }, grid: { display: false } },
      y: { stacked: true, beginAtZero: true, ticks: { color: chartTheme.tick }, grid: { color: chartTheme.grid } },
    },
    plugins: { legend: { labels: { color: chartTheme.legend, boxWidth: 12 } }, ...extra.plugins },
    ...extra.options,
  });

  customElements.define(
    'home-vs-solar',
    class extends Solar.SolarElement {
      render() {
        this.range = this.attr('range', '30d');
        this.selected = null; // date shown in the half-hourly chart
        this.classList.add(...ui.card.split(' '));
        this.innerHTML = `
          ${ui.heading(
            'Home vs solar',
            'Grid import from your Octopus smart meter plus solar from the inverter',
            `<span data-ref="badges" class="flex gap-2 text-xs"></span>
             ${ui.segmented(RANGES)}
             <button type="button" data-ref="sync" class="${ui.button('ghost')}" title="Fetch half-hourly usage from Octopus">↻ Sync</button>`,
          )}
          <div class="mb-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
            ${ui.total('home', 'Home usage', 'kWh')}
            ${ui.total('grid', 'From grid', 'kWh')}
            ${ui.total('solar', 'From solar', 'kWh')}
            ${ui.total('saved', 'Saved')}
          </div>
          <div style="height:${esc(this.attr('height', '16rem'))}"><canvas data-ref="daily"></canvas></div>

          <div class="mt-6 border-t border-white/5 pt-5">
            <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div class="flex items-center gap-2">
                <button type="button" data-ref="prev" class="${ui.button('ghost')} px-2" title="Previous day">‹</button>
                <h3 class="min-w-40 text-center text-sm font-medium">Half-hourly · <span data-ref="dayLabel">–</span></h3>
                <button type="button" data-ref="next" class="${ui.button('ghost')} px-2" title="Next day">›</button>
              </div>
              <p class="text-xs text-slate-500" data-ref="daySummary"></p>
            </div>
            <div style="height:12rem"><canvas data-ref="detail"></canvas></div>
            <p class="${ui.hint}" data-ref="dayNote"></p>
          </div>

          <div class="mt-4 space-y-1 text-xs text-slate-500">
            <p data-ref="status"></p>
            <p data-ref="note"></p>
          </div>`;

        // Daily / monthly stacked bars
        this.daily = new Chart(this.ref('daily'), {
          type: 'bar',
          data: {
            labels: [],
            datasets: [
              { label: 'From grid', backgroundColor: C.grid, borderRadius: 3, data: [] },
              { label: 'Solar used at home', backgroundColor: C.solar, borderRadius: 3, data: [] },
              // Colder days usually mean more heating/lighting: shown against its own axis.
              { type: 'line', label: 'Avg temperature', yAxisID: 'temp', stack: 'temp', borderColor: C.temp, borderWidth: 1.5, pointRadius: 0, tension: 0.3, data: [] },
            ],
          },
          options: barOptions({
            plugins: {
              tooltip: {
                callbacks: {
                  label: (c) => ` ${c.dataset.label}: ${fmt(c.parsed.y, 2)} kWh`,
                  footer: (items) => {
                    const r = this._buckets?.[items[0]?.dataIndex];
                    if (!r?.days) return '';
                    const lines = [`Solar share ${pct(r.share)} · saved ${money(r.savedP)}`];
                    if (r.spillSlots) lines.push(`${r.spillSlots} half-hours of likely spill`);
                    if (this.range === '30d') lines.push('Click for half-hourly view');
                    return lines;
                  },
                },
              },
            },
            options: {
              onClick: (_, elements) => {
                const key = this._keys?.[elements[0]?.index];
                if (this.range === '30d' && key && this._byDate.has(key)) {
                  this.selected = key;
                  this.paintDetail();
                }
              },
            },
          }),
        });

        this.daily.options.scales.temp = {
          position: 'right',
          ticks: { color: C.temp, callback: (v) => `${v}°` },
          grid: { display: false },
        };
        const label = this.daily.options.plugins.tooltip.callbacks.label;
        this.daily.options.plugins.tooltip.callbacks.label = (c) =>
          c.dataset.yAxisID === 'temp' ? ` ${c.dataset.label}: ${fmt(c.parsed.y, 1)} °C` : label(c);

        // Half-hourly stacked bars for one day
        this.detail = new Chart(this.ref('detail'), {
          type: 'bar',
          data: {
            labels: Array.from({ length: 48 }, (_, i) => Solar.slotLabel(i)),
            datasets: [
              { label: 'From grid', backgroundColor: C.grid, data: [] },
              { label: 'Solar used', backgroundColor: [], data: [] },
              { label: 'Exported', backgroundColor: C.export, data: [], hidden: true },
            ],
          },
          options: barOptions({
            plugins: {
              legend: {
                // Index 99 is the extra "spilled" key, not a real dataset: ignore clicks on it.
                onClick: (e, item, legend) => {
                  if (item.datasetIndex !== 99) Chart.defaults.plugins.legend.onClick.call(legend, e, item, legend);
                },
                labels: {
                  color: chartTheme.legend,
                  boxWidth: 12,
                  filter: (item, data) => item.datasetIndex === 99 || !data.datasets[item.datasetIndex]?.hidden,
                  generateLabels: (chart) => {
                    const items = Chart.defaults.plugins.legend.labels.generateLabels(chart);
                    const solar = items.find((i) => i.datasetIndex === 1);
                    if (solar) solar.fillStyle = C.solar;
                    if (this._detailRows?.some((r) => r.spill)) {
                      items.push({ text: 'Solar, likely partly spilled', fillStyle: C.spill, strokeStyle: C.spill, fontColor: chartTheme.legend, datasetIndex: 99 });
                    }
                    return items;
                  },
                },
              },
              tooltip: {
                filter: (item) => item.parsed.y > 0,
                callbacks: {
                  title: (items) => `${Solar.slotLabel(items[0].dataIndex)}–${Solar.slotLabel((items[0].dataIndex + 1) % 48)}`,
                  label: (c) => ` ${c.dataset.label}: ${fmt(c.parsed.y * 1000)} Wh`,
                  footer: (items) => {
                    const r = this._detailRows?.[items[0]?.dataIndex];
                    if (!r) return '';
                    const lines = [`Rate ${fmt(r.rateP, 2)}p/kWh`];
                    if (r.spill) lines.push('Grid import ~0 while producing: some solar likely went to the grid unpaid');
                    return lines;
                  },
                },
              },
            },
            options: { scales: { x: { stacked: true, ticks: { color: chartTheme.tick, maxRotation: 0, autoSkipPadding: 12 }, grid: { display: false } }, y: { stacked: true, beginAtZero: true, ticks: { color: chartTheme.tick }, grid: { color: chartTheme.grid } } } },
          }),
        });

        this.ref('segmented').addEventListener('click', (e) => {
          const value = e.target.closest('[data-value]')?.dataset.value;
          if (value) {
            this.range = value;
            this.paint();
          }
        });
        this.ref('sync').addEventListener('click', () => document.dispatchEvent(new CustomEvent('solar:sync-octopus')));
        this.ref('prev').addEventListener('click', () => this.step(-1));
        this.ref('next').addEventListener('click', () => this.step(1));
      }

      update(state) {
        this.state = state;
        const rate = state.octopus.unitRateP;
        // Recompute only when the underlying entries change.
        if (state.entries !== this._entries) {
          this._entries = state.entries;
          this._rows = state.entries.map((e) => Solar.compare.day(e, rate)).filter(Boolean);
          this._byDate = new Map(state.entries.filter((e) => e.octopus).map((e) => [e.date, e]));
          this._dates = this._rows.map((r) => r.date);
        }
        this.paint();
      }

      paint() {
        const state = this.state;
        ui.setSegmented(this, this.range);
        if (!state) return;
        const rows = this._rows;

        // Badges
        const badges = [];
        if (state.demo) badges.push('Demo solar');
        if (!state.octopus.live) badges.push('Demo grid');
        this.ref('badges').innerHTML = badges.map((b) => `<span class="${ui.pill('amber')} py-0.5">${b}</span>`).join('');

        // Buckets for the chosen range
        const { keys, keyOf, label } = Solar.rangeBuckets(this.range);
        const groups = new Map(keys.map((k) => [k, []]));
        for (const r of rows) groups.get(keyOf(r.date))?.push(r);
        this._keys = keys;
        this._buckets = keys.map((k) => Solar.compare.total(groups.get(k)));

        this.daily.data.labels = keys.map(label);
        this.daily.data.datasets[0].data = this._buckets.map((b) => b.importKWh);
        this.daily.data.datasets[1].data = this._buckets.map((b) => b.solarUsedKWh);

        // Average temperature per bucket, over days that have meter data.
        const weather = state.weather.daily;
        const temps = keys.map((k) => {
          const t = groups.get(k).map((r) => weather.get(r.date)?.tMean).filter((v) => v != null);
          return t.length ? t.reduce((a, b) => a + b, 0) / t.length : null;
        });
        this.daily.data.datasets[2].data = temps;
        this.daily.data.datasets[2].hidden = !temps.some((v) => v != null);
        this.daily.options.scales.temp.display = !this.daily.data.datasets[2].hidden;
        this.daily.update('none');

        // Totals across the visible range
        const t = Solar.compare.total([...groups.values()].flat());
        this.ref('home').textContent = fmt(t.homeKWh, t.homeKWh >= 100 ? 0 : 1);
        this.ref('grid').textContent = fmt(t.importKWh, t.importKWh >= 100 ? 0 : 1);
        this.ref('solar').textContent = fmt(t.solarUsedKWh, t.solarUsedKWh >= 100 ? 0 : 1);
        this.ref('solar-sub').textContent = t.days ? `${pct(t.share)} of home usage${t.estimated ? ' (est.)' : ''}` : '';
        this.ref('saved').textContent = money(t.savedP);
        this.ref('saved-sub').textContent = t.days ? `over ${t.days} days with meter data` : 'No meter data yet';

        // Status + estimate note
        const sync = state.octopus.sync;
        this.ref('status').textContent = sync?.message || '';
        this.ref('status').className = ui.tone(sync?.state);
        this.ref('note').textContent = t.estimated
          ? 'Estimates: with no export meter, all solar is counted as used at home. Orange half-hours had ~0 grid import while the panels were producing, so some solar probably spilled to the grid unpaid. Solar share and savings are upper estimates. Octopus data usually arrives the next day.'
          : 'Octopus data usually arrives the next day.';

        const btn = this.ref('sync');
        btn.disabled = !state.octopus.live || sync?.state === 'syncing';
        btn.classList.toggle('opacity-40', btn.disabled);

        if (!this.selected || !this._byDate.has(this.selected)) this.selected = this._dates.at(-1) ?? null;
        this.paintDetail();
      }

      step(dir) {
        const i = this._dates.indexOf(this.selected);
        const next = this._dates[i + dir];
        if (next) {
          this.selected = next;
          this.paintDetail();
        }
      }

      paintDetail() {
        const date = this.selected;
        const entry = date && this._byDate.get(date);
        const rows = entry ? Solar.compare.slots(entry, this.state.octopus.unitRateP) : null;
        const day = entry ? Solar.compare.day(entry, this.state.octopus.unitRateP) : null;
        this._detailRows = rows;

        const i = this._dates.indexOf(date);
        this.ref('prev').disabled = i <= 0;
        this.ref('next').disabled = i < 0 || i >= this._dates.length - 1;
        this.ref('dayLabel').textContent = date ? dateLabel(date) : 'no meter data yet';
        this.ref('daySummary').textContent = day
          ? `Home ${fmt(day.homeKWh, 1)} kWh · grid ${fmt(day.importKWh, 1)} · solar ${fmt(day.solarUsedKWh, 1)} (${pct(day.share)}) · saved ${money(day.savedP)}`
          : '';

        const halfHourly = rows?.some((r) => r.solarKWh != null);
        const [grid, solar, exported] = this.detail.data.datasets;
        grid.data = rows ? rows.map((r) => r.importKWh) : [];
        solar.data = rows ? rows.map((r) => r.solarUsedKWh) : [];
        solar.backgroundColor = rows ? rows.map((r) => (r.spill ? C.spill : C.solar)) : [];
        exported.hidden = !rows?.some((r) => r.exportKWh);
        exported.data = rows ? rows.map((r) => r.exportKWh) : [];
        this.detail.update('none');

        this.ref('dayNote').textContent =
          rows && !halfHourly ? 'No half-hourly solar for this day: only days fully recorded in the browser have it. Daily totals above still include it.' : '';
      }
    },
  );
})();
