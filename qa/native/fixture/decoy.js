'use strict';
const title = new URLSearchParams(location.search).get('title');
if (title) document.title = title;
document.addEventListener('click',()=>{document.body.dataset.count=String(Number(document.body.dataset.count||0)+1);});
