import express from 'express';

// Vercel discovers this Express export. The persistent printer service keeps
// using src/server.js; it must not start inside a Vercel Function.
export function createVercelApp({createRuntime} = {}) {
  const app = express();
  let pending;
  app.disable('x-powered-by');
  app.use(async(req,res,next)=>{
    try{
      pending??=(createRuntime?createRuntime():import('./src/serverless.js').then(module=>module.createServerlessRuntime())).catch(error=>{pending=undefined;throw error;});
      (await pending).app(req,res,next);
    }catch(error){
      console.error('Serverless-start:',error.code||error.name);
      res.status(503).set('Cache-Control','no-store').set('Retry-After','30').json({error:'De PostFax-service wordt ingericht. Probeer het later opnieuw.',code:'SERVICE_NOT_READY'});
    }
  });
  return app;
}

export default createVercelApp();
