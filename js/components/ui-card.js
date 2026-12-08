// <ui-card> — plain card wrapper for any content.
//   <ui-card><h2>Anything</h2></ui-card>
customElements.define(
  'ui-card',
  class extends HTMLElement {
    connectedCallback() {
      this.classList.add(...Solar.ui.card.split(' '));
    }
  },
);
