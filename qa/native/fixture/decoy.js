'use strict';
const title = new URLSearchParams(location.search).get('title');
if (title) document.title = title;
