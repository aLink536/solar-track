// <panel-card> — one solar panel: live watts, bar and V / A / °C / kWh.
//   <panel-card name="Panel 1" prefix="pv1" color="#38bdf8" max="500"></panel-card>
//
// Reads fields {prefix}W, {prefix}V, {prefix}A, {prefix}Temp and {prefix}KWh.
// Temp is hidden when the inverter doesn't report it (the STREAM has no per-panel sensor).
customElements.define(
  'panel-card',
  class extends Solar.SolarElement {
    render() {
      const { ui, esc } = Solar;
      const p = esc(this.attr('prefix'));
      const color = esc(this.attr('color', '#38bdf8'));
      const max = esc(this.attr('max', '500'));
      this.classList.add(...ui.card.split(' '));
      this.innerHTML = `
        <div class="flex items-center justify-between">
          <h3 class="flex items-center gap-2 font-medium">${ui.dot(color)}${esc(this.attr('name'))}</h3>
          <span class="text-xs text-slate-500">${max} W panel</span>
        </div>
        <p class="mt-3 text-4xl font-semibold"><span data-ref="watts">–</span>${ui.unit('W')}</p>
        <progress-bar class="mt-3" data-ref="bar" max="${max}" color="${color}"></progress-bar>
        <div data-ref="stats" class="mt-4 grid grid-cols-4 gap-2">
          <mini-stat label="Volts" field="${p}V" unit="V" decimals="1"></mini-stat>
          <mini-stat label="Amps" field="${p}A" unit="A" decimals="2"></mini-stat>
          <mini-stat data-ref="temp" label="Temp" field="${p}Temp" unit="°C"></mini-stat>
          <mini-stat label="Today" field="${p}KWh" unit="kWh" decimals="2"></mini-stat>
        </div>`;
    }

    update({ view }) {
      const watts = view[`${this.attr('prefix')}W`];
      this.ref('watts').textContent = Solar.fmt(watts);
      this.ref('bar').setAttribute('value', watts || 0);
      const hasTemp = Number.isFinite(view[`${this.attr('prefix')}Temp`]);
      this.ref('temp').classList.toggle('hidden', !hasTemp);
      this.ref('stats').classList.toggle('grid-cols-4', hasTemp);
      this.ref('stats').classList.toggle('grid-cols-3', !hasTemp);
    }
  },
);
