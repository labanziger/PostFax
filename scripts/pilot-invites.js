import {randomBytes} from 'node:crypto';
import {writeFile,mkdir} from 'node:fs/promises';
import {databaseConfigFromEnv} from '../src/database-config.js';
import {openDatabase} from '../src/db.js';
import {hash} from '../src/security.js';

const db=await openDatabase({...databaseConfigFromEnv(),initializeDatabase:false}),codes=[];
try{
  await db.tx(async tx=>{
    const users=Number((await tx.one('SELECT count(*)::int AS count FROM users')).count);
    const pending=Number((await tx.one('SELECT count(*)::int AS count FROM pilot_invites WHERE used_by IS NULL AND expires>$1',[Date.now()])).count);
    if(users+pending>=2)throw new Error('Pilot already has its two accounts/invitations; no invitations changed.');
    for(let i=users+pending;i<2;i++){
      const code=randomBytes(24).toString('base64url');
      await tx.query('INSERT INTO pilot_invites(token_hash,expires,created_at) VALUES($1,$2,$3)',[hash(code),Date.now()+7*86400000,Date.now()]);codes.push(code);
    }
  });
  await mkdir('data',{recursive:true});
  await writeFile('data/pilot-invites.txt',codes.map((code,index)=>`Pilot invitation ${index+1}: ${code}`).join('\n')+'\n\nOne use each; expires after seven days. Owner username: labanziger (deployment admin setting).\n',{mode:0o600});
  console.log(`${codes.length} private invitations saved to ignored data/pilot-invites.txt. Codes are not logged.`);
}finally{await db.close();}
