// <progress-bar> — horizontal bar showing value as a share of max.
//   <progress-bar value="420" max="800" color="#34d399"></progress-bar>
customElements.define(
  'progress-bar',
  class extends HTMLElement {
    static observedAttributes = ['value', 'max', 'color'];

    connectedCallback() {
      if (!this.firstElementChild) {
        this.classList.add('block', 'h-2', 'overflow-hidden', 'rounded-full', 'bg-slate-800');
        this.innerHTML = '<div class="h-full rounded-full transition-all duration-500" style="width:0%"></div>';
      }
      this.sync();
    }

    attributeChangedCallback() {
      this.sync();
    }

    sync() {
      const fill = this.firstElementChild;
      if (!fill) return;
      const value = Number(this.getAttribute('value')) || 0;
      const max = Number(this.getAttribute('max')) || 100;
      fill.style.width = `${Math.max(0, Math.min(100, (value / max) * 100))}%`;
      fill.style.background = this.getAttribute('color') || '#34d399';
    }
  },
);
