// <mini-stat> — small label/value pair bound to a field.
//   <mini-stat label="Volts" field="pv1V" unit="V" decimals="1"></mini-stat>
customElements.define(
  'mini-stat',
  class extends Solar.SolarElement {
    render() {
      this.classList.add('block', 'text-sm');
      this.innerHTML = `
        <div class="text-slate-500">${Solar.esc(this.attr('label'))}</div>
        <div data-ref="value">–</div>`;
    }

    update({ view }) {
      const value = Solar.fmt(view[this.attr('field')], Number(this.attr('decimals', 0)));
      this.ref('value').textContent = value === '–' ? value : `${value} ${this.attr('unit')}`.trim();
    }
  },
);
