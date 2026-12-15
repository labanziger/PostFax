import {loadConfig} from './config.js';
import {openDatabase} from './db.js';
import {SupabaseStorage} from './supabase-storage.js';
import {PostFaxService} from './service.js';
import {createApp} from './api.js';

export async function createServerlessRuntime(overrides={}){
  const config=await loadConfig({serverless:true,transport:'https-poll',enableSimulator:false,initializeDatabase:'auto',...overrides});
  const db=overrides.db||await openDatabase(config),storage=overrides.storage||new SupabaseStorage(config);
  const service=new PostFaxService(db,storage,config);
  // No broker, worker, disk secrets, startup recovery, or interval here. Missing
  // migrations are applied once, under an advisory lock, on a cold start.
  return {app:createApp(service,config),service,config,db,storage,close:()=>db.close()};
}
