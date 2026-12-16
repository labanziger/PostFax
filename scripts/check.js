import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
let failures=0,count=0;
for(const directory of ['.','src','src/features','public','scripts','test']){
  for(const name of await readdir(directory))if(name.endsWith('.js')){
    const result=spawnSync(process.execPath,['--check',path.join(directory,name)],{encoding:'utf8'});
    count++;if(result.status!==0){failures++;console.error(result.stderr);}
  }
}
console.log(`${count} JavaScript-bestanden gecontroleerd; ${failures} syntaxfouten.`);process.exitCode=failures?1:0;
