'use strict';

window.agroWeb = window.parent.agroEditor;
if (window.agroWeb?.review) document.body.classList.add('online-review');
if (window.agroWeb?.readOnly || window.agroWeb?.feedbackOnly) document.body.dataset.role = 'review';
if (window.agroWeb && !window.agroWeb.review) {
  document.getElementById('import').parentElement.hidden = true;
  document.getElementById('importModelDraft').hidden = true;
}
