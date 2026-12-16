'use strict';
const title = new URLSearchParams(location.search).get('title');
if (title) document.title = title;

const body = document.body;
const input = document.getElementById('qa-name');
const status = document.getElementById('qa-status');

document.getElementById('qa-apply').addEventListener('click', () => {
  body.dataset.clicks = String(Number(body.dataset.clicks) + 1);
  status.textContent = `applied:${input.value}`;
});
window.addEventListener('focus', () => {
  body.dataset.focusEvents = String(Number(body.dataset.focusEvents) + 1);
});
