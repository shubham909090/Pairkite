import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
for (const probe of ['stream','fs','socket']) {
  for (const noConsole of [false,true]) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    if (noConsole) env.ELECTRON_NO_ATTACH_CONSOLE = '1';
    const child = spawn(electron,[fileURLToPath(new URL('stdio-probe.cjs',import.meta.url)),probe],{env,stdio:'pipe',timeout:7000});
    child.stderr.pipe(process.stderr,{end:false});
    child.stdout.pipe(process.stdout,{end:false});
    child.stdin.on('error',()=>{});
    child.stdin.write('ping\n');
    const [exit] = await once(child,'close');
    console.log({probe,noConsole,exit});
  }
}
