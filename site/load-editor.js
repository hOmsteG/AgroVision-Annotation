'use strict';

window.agroWeb = window.parent.agroEditor;
if (window.agroWeb?.review) document.body.classList.add('online-review');
if (window.agroWeb?.readOnly || window.agroWeb?.feedbackOnly) document.body.dataset.role = 'review';
document.body.classList.add('portal-editor');

const toolsPanel = document.getElementById('editorTools');
const toolsToggle = document.getElementById('toggleEditorTools');
function toggleEditorTools(open) {
  toolsPanel.hidden = !open;
  const label = open ? 'Скрыть панель инструментов' : 'Показать панель инструментов';
  toolsToggle.setAttribute('aria-expanded', String(open));
  toolsToggle.setAttribute('aria-label', label);
  toolsToggle.title = label;
}
toolsToggle.onclick = () => toggleEditorTools(toolsPanel.hidden);
toggleEditorTools(!matchMedia('(max-width: 640px)').matches);
