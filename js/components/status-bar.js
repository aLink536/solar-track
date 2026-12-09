// <status-bar> — demo badge, error badge and "last updated" indicator.
//   <status-bar></status-bar>
customElements.define(
  'status-bar',
  class extends Solar.SolarElement {
    render() {
      const { ui } = Solar;
      this.classList.add('flex', 'flex-wrap', 'items-center', 'gap-3', 'text-sm');
      this.innerHTML = `
        <span data-ref="demo" class="hidden ${ui.pill('amber')}">Demo data: choose a source in Settings</span>
        <span data-ref="ble" class="hidden ${ui.pill('emerald')}"></span>
        <button type="button" data-ref="ble-connect" class="hidden ${ui.button('primary')}">Connect inverter</button>
        <span data-ref="error" class="hidden ${ui.pill('rose')}"></span>
        <span class="flex items-center gap-2 text-slate-400">
          <span data-ref="dot" class="h-2 w-2 rounded-full bg-slate-500"></span>
          <span data-ref="updated">Connecting…</span>
        </span>`;
    }

    connectedCallback() {
      super.connectedCallback();
      this.ref('ble-connect').onclick = () => document.dispatchEvent(new CustomEvent('solar:ble-connect'));
    }

    update({ demo, error, updated, solarSource, bluetooth }) {
      const direct = solarSource === 'webble';
      const linked = direct && ['connecting', 'authenticating', 'live'].includes(bluetooth?.status);
      const ble = this.ref('ble');
      ble.classList.toggle('hidden', !linked);
      ble.textContent = `Bluetooth · ${bluetooth?.device || 'inverter'}`;
      this.ref('ble-connect').classList.toggle('hidden', !direct || linked);
      this.ref('demo').classList.toggle('hidden', !demo);
      this.ref('error').classList.toggle('hidden', !error);
      this.ref('error').textContent = error || '';
      this.ref('dot').className = `h-2 w-2 rounded-full ${error ? 'bg-rose-500' : 'animate-pulse bg-emerald-400'}`;
      this.ref('updated').textContent = updated ? `Updated ${new Date(updated).toLocaleTimeString()}` : 'Waiting for data…';
    }
  },
);
