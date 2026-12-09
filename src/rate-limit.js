import {hash} from './security.js';

export async function consumeLimit(db,key,limit,windowMs,now=Date.now()){
  const bucket=Math.floor(now/windowMs),expires=(bucket+1)*windowMs;
  const row=await db.one('INSERT INTO rate_limit_buckets(key,bucket,hits,expires) VALUES($1,$2,1,$3) ON CONFLICT(key,bucket) DO UPDATE SET hits=rate_limit_buckets.hits+1 RETURNING hits',[hash(key),bucket,expires]);
  return {allowed:row.hits<=limit,retryAfter:Math.max(1,Math.ceil((expires-now)/1000))};
}
export function durableLimiter(db,key,limit,windowMs=60000){
  return async(req,res,next)=>{
    try{
      const result=await consumeLimit(db,`${key}:${req.ip}`,limit,windowMs);
      if(!result.allowed)return res.status(429).set('Retry-After',String(result.retryAfter)).json({error:'Even rustig aan. Probeer het zo opnieuw.',code:'RATE_LIMITED'});
      next();
    }catch(error){next(error);}
  };
}
