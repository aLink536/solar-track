// <solar-forecast> — expected solar for today and the next 2 days, from
// Open-Meteo irradiance on the panels, calibrated to their real output.
// Compares each half-hour with the home's usual usage (from Octopus) to show
// when there's surplus worth using (no battery: surplus spills to the grid).
//   <solar-forecast height="13rem"></solar-forecast>
(() => {
  const { ui, esc, fmt, chartTheme } = Solar;
  const C = { solar: '#fcd34d', surplus: '#fb923c', home: '#cbd5e1' };

  const dayName = (date, n) =>
    n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : new Date(`${date}T12:00:00`).toLocaleDateString([], { weekday: 'long' });

  customElements.define(
    'solar-forecast',
    class extends Solar.SolarElement {
      render() {
        this.day = '0';
        this.classList.add(...ui.card.split(' '));
        this.innerHTML = `
          ${ui.heading(
            'Solar forecast',
            'Sunlight on your panels from Open-Meteo, calibrated to what they actually produce',
            `<span data-ref="badges" class="flex gap-2 text-xs"></span>
             ${ui.segmented([['0', 'Today'], ['1', 'Tomorrow'], ['2', '–']])}`,
          )}
          <div class="mb-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
            ${ui.total('expected', 'Expected', 'kWh')}
            ${ui.total('best', 'Best 3 hours')}
            ${ui.total('surplus', 'Likely surplus', 'kWh')}
            ${ui.total('weather', 'Weather')}
          </div>
          <div style="height:${esc(this.attr('height', '13rem'))}"><canvas data-ref="canvas"></canvas></div>
          <div class="mt-3 space-y-1 text-xs text-slate-500">
            <p data-ref="calibration"></p>
            <p data-ref="status"></p>
          </div>`;

        this.chart = new Chart(this.ref('canvas'), {
          type: 'bar',
          data: {
            labels: Array.from({ length: 48 }, (_, i) => Solar.slotLabel(i)),
            datasets: [
              { label: 'Expected solar', backgroundColor: [], borderRadius: 2, data: [], order: 2 },
              { type: 'line', label: 'Usual home use', borderColor: C.home, borderDash: [4, 4], borderWidth: 1.5, pointRadius: 0, stepped: 'middle', data: [], order: 1 },
            ],
          },
          options: {
            maintainAspectRatio: false,
            animation: false,
            interaction: { mode: 'index', intersect: false },
            scales: {
              x: { ticks: { color: chartTheme.tick, maxRotation: 0, autoSkipPadding: 12 }, grid: { display: false } },
              y: { beginAtZero: true, ticks: { color: chartTheme.tick, callback: (v) => `${v} W` }, grid: { color: chartTheme.grid } },
            },
            plugins: {
              legend: {
                labels: {
                  color: chartTheme.legend,
                  boxWidth: 12,
                  generateLabels: (chart) => {
                    const items = Chart.defaults.plugins.legend.labels.generateLabels(chart);
                    const solar = items.find((i) => i.datasetIndex === 0);
                    if (solar) solar.fillStyle = C.solar;
                    if (this._surplus?.some(Boolean)) {
                      items.push({ text: 'More than the house uses', fillStyle: C.surplus, strokeStyle: C.surplus, fontColor: chartTheme.legend, datasetIndex: 99 });
                    }
                    return items;
                  },
                },
                onClick: (e, item, legend) => {
                  if (item.datasetIndex !== 99) Chart.defaults.plugins.legend.onClick.call(legend, e, item, legend);
                },
              },
              tooltip: {
                callbacks: {
                  title: (items) => `${Solar.slotLabel(items[0].dataIndex)}–${Solar.slotLabel((items[0].dataIndex + 1) % 48)}`,
                  label: (c) => ` ${c.dataset.label}: ${fmt(c.parsed.y)} W`,
                },
              },
            },
          },
        });

        this.ref('segmented').addEventListener('click', (e) => {
          const value = e.target.closest('[data-value]')?.dataset.value;
          if (value) {
            this.day = value;
            this.paint();
          }
        });
      }

      update(state) {
        this.state = state;
        this.paint();
      }

      paint() {
        ui.setSegmented(this, this.day);
        const state = this.state;
        if (!state) return;
        const { forecast, profileW, calibration, live, sync } = state.weather;

        // Day labels
        for (const btn of this.querySelectorAll('[data-ref="segmented"] [data-value]')) {
          const n = Number(btn.dataset.value);
          if (forecast[n]) btn.textContent = dayName(forecast[n].date, n);
        }

        const badges = [];
        if (!live) badges.push('Demo weather');
        if (state.demo) badges.push('Demo solar');
        this.ref('badges').innerHTML = badges.map((b) => `<span class="${ui.pill('amber')} py-0.5">${b}</span>`).join('');

        const f = forecast[Number(this.day)];
        const set = (ref, value, sub = '') => {
          this.ref(ref).textContent = value;
          this.ref(`${ref}-sub`).textContent = sub;
        };

        if (!f?.slots) {
          for (const r of ['expected', 'best', 'surplus', 'weather']) set(r, '–');
          this.chart.data.datasets.forEach((d) => (d.data = []));
          this.chart.update('none');
        } else {
          set(
            'expected',
            fmt(f.totalWh / 1000, 2),
            this.day === '0' ? `${fmt(f.remainingWh / 1000, 2)} kWh still to come` : f.sunshineH != null ? `${fmt(f.sunshineH, 1)} h of sunshine` : '',
          );
          set(
            'best',
            f.best ? `${Solar.slotLabel(f.best.start)}–${Solar.slotLabel(f.best.end % 48)}` : 'Little sun',
            f.best ? `~${fmt(f.best.avgW)} W on average` : 'Not much to plan around',
          );
          set(
            'surplus',
            f.surplusWh == null ? '–' : fmt(f.surplusWh / 1000, 2),
            f.surplusWh == null ? 'Add Octopus to compare with usage' : f.surplusWh > 50 ? 'Run appliances then, or it spills' : 'The house should use it all',
          );
          set('weather', f.sunshineH != null ? `${fmt(f.sunshineH, 1)} h sun` : '–', f.tMin != null ? `${fmt(f.tMin)}–${fmt(f.tMax)} °C` : '');

          const watts = f.slots.map((wh) => wh * 2);
          this._surplus = profileW ? watts.map((w, i) => w > profileW[i] && w > 20) : null;
          this.chart.data.datasets[0].data = watts;
          this.chart.data.datasets[0].backgroundColor = watts.map((_, i) => (this._surplus?.[i] ? C.surplus : C.solar));
          this.chart.data.datasets[1].data = profileW ?? [];
          this.chart.data.datasets[1].hidden = !profileW;
          this.chart.update('none');
        }

        this.ref('calibration').textContent = calibration.calibrated
          ? `Calibrated from ${calibration.days} days of real output: your system delivers ${fmt(calibration.pr * 100)}% of the ideal for its sunlight.`
          : `Not calibrated yet: assuming ${fmt(calibration.pr * 100)}% efficiency until there are 5+ complete days of real output (${calibration.days} so far).`;
        this.ref('status').textContent = sync?.message || '';
        this.ref('status').className = ui.tone(sync?.state);
      }
    },
  );
})();
