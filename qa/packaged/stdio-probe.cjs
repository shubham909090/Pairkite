// Development-only diagnostic for a child process launched with three pipes.
// Reports public stream metadata only. No window, connection or user data.
const { app } = require('electron');
const fs = require('node:fs');
const probe = process.argv.at(-1);
const report = (event, data = {}) => process.stderr.write(JSON.stringify({probe, event, ...data}) + '\n');
setTimeout(() => {report('timeout');app.exit(2)},4000).unref();
app.whenReady().then(() => {
  let s;
  try {
    report('fd', {pipe: fs.fstatSync(0).isFIFO(), socket: fs.fstatSync(0).isSocket()});
    s = probe === 'stream' ? process.stdin : probe === 'fs' ? fs.createReadStream(null, {fd:0,autoClose:false}) : new (require('node:net').Socket)({fd:0,readable:true,writable:false});
    report('open', {type:s.constructor.name,readable:s.readable});
  } catch(e){report('open-error',{message:e.message});return app.exit(1)}
  s.on('data',b=>{ report('data',{match:b.toString().trim()==='ping'}); process.stdout.write('pong\n',()=>app.exit(0)) });
  s.on('error',e=>{report('error',{message:e.message});app.exit(1)});
  s.on('end',()=>{report('end');app.exit(1)});
});
