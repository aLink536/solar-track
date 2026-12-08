// <stat-card> — big headline number bound to a field in the live data.
//   <stat-card label="Inverter output" field="outW" unit="W" max="800"
//              color="#34d399" hint="{pct}% of 800 W limit"></stat-card>
//
// Attributes: label, field, unit, decimals, color, max (shows a bar), hint.
// The hint can use {anyField} or {anyField:decimals}; {pct} is value/max as a percentage.
customElements.define(
  'stat-card',
  class extends Solar.SolarElement {
    render() {
      const { ui, esc } = Solar;
      const color = this.attr('color');
      const max = this.attr('max');
      this.classList.add(...ui.card.split(' '));
      this.innerHTML = `
        <p class="${ui.label}">${esc(this.attr('label'))}</p>
        <p class="mt-2 text-3xl font-semibold" ${color ? `style="color:${esc(color)}"` : ''}>
          <span data-ref="value">–</span>${ui.unit(this.attr('unit'))}
        </p>
        ${max ? `<progress-bar class="mt-3" data-ref="bar" max="${esc(max)}" color="${esc(color || '#34d399')}"></progress-bar>` : ''}
        <p class="${ui.hint}" data-ref="hint"></p>`;
    }

    update({ view }) {
      const value = view[this.attr('field')];
      const max = Number(this.attr('max'));
      this.ref('value').textContent = Solar.fmt(value, Number(this.attr('decimals', 0)));
      this.ref('bar')?.setAttribute('value', value || 0);
      const pct = max ? Math.min(100, ((value || 0) / max) * 100) : null;
      this.ref('hint').textContent = Solar.template(this.attr('hint'), { ...view, pct });
    }
  },
);
