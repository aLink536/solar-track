// <power-chart> — today's readings as a line chart (needs Chart.js).
// Each line is declared with a <chart-series> child:
//   <power-chart label="Today" height="18rem">
//     <chart-series field="pv1W" label="Panel 1" color="#38bdf8" stacked></chart-series>
//     <chart-series field="outW" label="Output" color="#34d399" dashed></chart-series>
//   </power-chart>
// "stacked" series are stacked areas; the others are plain lines.
// from="expected" plots the weather-based expected output instead of a reading:
//     <chart-series from="expected" label="Expected" color="#e2e8f0" dashed></chart-series>
customElements.define(
  'power-chart',
  class extends Solar.SolarElement {
    render() {
      const { ui, esc } = Solar;
      this.series = [...this.querySelectorAll('chart-series')].map((el) => ({
        field: el.getAttribute('field'),
        from: el.getAttribute('from'),
        label: el.getAttribute('label') || el.getAttribute('field'),
        color: el.getAttribute('color') || '#94a3b8',
        stacked: el.hasAttribute('stacked'),
        dashed: el.hasAttribute('dashed'),
      }));

      this.classList.add(...ui.card.split(' '));
      this.innerHTML = `
        <div class="mb-4 flex items-center justify-between">
          <h2 class="font-medium">${esc(this.attr('label', 'Today'))}</h2>
          <p class="text-xs text-slate-500">${esc(this.attr('unit', 'Watts'))}</p>
        </div>
        <div style="height:${esc(this.attr('height', '18rem'))}"><canvas data-ref="canvas"></canvas></div>`;

      const time = (ms, withSeconds) =>
        new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(withSeconds && { second: '2-digit' }) });
      let firstStacked = true;

      this.chart = new Chart(this.ref('canvas'), {
        type: 'line',
        data: {
          datasets: this.series.map((s) => {
            const fill = s.stacked ? (firstStacked ? 'origin' : '-1') : false;
            if (s.stacked) firstStacked = false;
            return {
              label: s.label,
              borderColor: s.color,
              backgroundColor: `${s.color}33`,
              borderDash: s.dashed ? [4, 4] : [],
              stack: s.stacked ? 'stacked' : s.field || s.from,
              fill,
              borderWidth: s.from ? 1.5 : 2,
              data: [],
            };
          }),
        },
        options: {
          maintainAspectRatio: false,
          animation: false,
          parsing: false,
          interaction: { mode: 'index', intersect: false },
          elements: { point: { radius: 0 }, line: { tension: 0.3, borderWidth: 2 } },
          scales: {
            x: {
              type: 'linear',
              ticks: { color: '#64748b', stepSize: 2 * 3_600_000, callback: (v) => time(v) },
              grid: { color: '#1e293b' },
            },
            y: { stacked: true, beginAtZero: true, ticks: { color: '#64748b' }, grid: { color: '#1e293b' } },
          },
          plugins: {
            legend: { labels: { color: '#cbd5e1', boxWidth: 12 } },
            tooltip: {
              callbacks: {
                title: (items) => time(items[0].parsed.x, true),
                label: (c) => ` ${c.dataset.label}: ${Solar.fmt(c.parsed.y)} W`,
              },
            },
          },
        },
      });
    }

    update({ samples, expected = [] }) {
      const last = samples.at(-1)?.ts;
      const key = `${samples.length}|${last}|${expected.length}|${expected[24]?.value}`;
      if (key === this._key) return;
      this._key = key;
      // Always show the whole day, midnight to midnight
      const midnight = new Date(last ?? Date.now()).setHours(0, 0, 0, 0);
      Object.assign(this.chart.options.scales.x, { min: midnight, max: midnight + 24 * 3_600_000 });

      // Expected values are sampled at the same timestamps as the readings (so tooltips
      // line up), then continue half-hourly for the rest of the day.
      const expectedAt = (ts) => expected[Solar.slotOf(ts)]?.value ?? null;
      this.series.forEach((s, i) => {
        this.chart.data.datasets[i].data =
          s.from === 'expected'
            ? expected.length
              ? [...samples.map((row) => ({ x: row.ts, y: expectedAt(row.ts) })), ...expected.filter((p) => !last || p.ts > last).map((p) => ({ x: p.ts, y: p.value }))]
              : []
            : samples.map((row) => ({ x: row.ts, y: row[s.field] ?? null }));
      });
      this.chart.update('none');
    }
  },
);
