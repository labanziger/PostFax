import {randomUUID} from 'node:crypto';
import {previewFromRaw} from './raster.js';
import {validateBitmap,estimatedLength,printerProfile} from './profile.js';
import {hash,requireThat,AppError} from './security.js';

export class SupabaseStorage {
  constructor(config,{fetchImpl=fetch}={}){
    this.origin=new URL(config.supabaseUrl).origin;this.key=config.supabaseSecretKey;
    this.bucket=config.storageBucket||'postfax-private';this.fetch=fetchImpl;
    requireThat(this.origin.startsWith('https://')&&this.key,503,'Private opslag niet ingesteld.');
  }
  async request(path,options={}){
    const response=await this.fetch(`${this.origin}/storage/v1${path}`,{...options,headers:{apikey:this.key,...(this.key.startsWith('eyJ')?{authorization:`Bearer ${this.key}`} :{}),...options.headers},signal:AbortSignal.timeout(20000),redirect:'error'});
    if(!response.ok){await response.arrayBuffer();throw new AppError(response.status===404?404:503,'Private opslag tijdelijk niet beschikbaar.');}
    return response;
  }
  async init(){
    const response=await this.request(`/bucket/${encodeURIComponent(this.bucket)}`),bucket=await response.json();
    requireThat(bucket.public===false,503,'PostFax-opslag moet privé zijn.');
  }
  async health(){await this.init();return true;}
  object(id,ext){requireThat(/^[a-f0-9-]{36}$/.test(id)&&['bin','png','firmware'].includes(ext),400,'Ongeldig bestand.');return ext==='firmware'?`firmware/${id}.bin`:`renders/${id}.${ext}`;}
  async upload(id,ext,bytes){
    const name=this.object(id,ext);
    await this.request(`/object/${encodeURIComponent(this.bucket)}/${name}`,{method:'POST',headers:{'content-type':ext==='png'?'image/png':'application/octet-stream','x-upsert':'false'},body:bytes});
  }
  async put(render){
    validateBitmap(printerProfile.bitmap_width_px,render.height,render.bytes);
    const id=randomUUID(),preview=await previewFromRaw(render.bytes,render.height);
    try{await this.upload(id,'bin',render.bytes);await this.upload(id,'png',preview);}catch(error){await this.delete(id).catch(()=>{});throw error;}
    return {id,height:render.height,digest:hash(render.bytes),estimated_mm:estimatedLength(render.height)};
  }
  async get(id,ext='bin'){return Buffer.from(await(await this.request(`/object/authenticated/${encodeURIComponent(this.bucket)}/${this.object(id,ext)}`)).arrayBuffer());}
  async delete(id){await this.request(`/object/${encodeURIComponent(this.bucket)}`,{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({prefixes:[this.object(id,'bin'),this.object(id,'png')]})});}
  async putFirmware(id,bytes){await this.upload(id,'firmware',bytes);}
  async getFirmware(id){return this.get(id,'firmware');}
  async deleteFirmware(id){await this.request(`/object/${encodeURIComponent(this.bucket)}`,{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({prefixes:[this.object(id,'firmware')]})});}
  async sweepOrphans(db){
    // Enumerate pages; never delete fresh uploads while their DB transaction is pending.
    let offset=0;
    while(true){
      const rows=await(await this.request(`/object/list/${encodeURIComponent(this.bucket)}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({prefix:'renders',limit:100,offset,sortBy:{column:'created_at',order:'asc'}})})).json();
      const remove=[];
      for(const row of rows){const match=/^([a-f0-9-]{36})\.(bin|png)$/.exec(row.name);if(match&&Date.now()-Date.parse(row.created_at)>3600000&&!(await db.one('SELECT id FROM renders WHERE id=$1',[match[1]])))remove.push(`renders/${row.name}`);}
      if(remove.length)await this.request(`/object/${encodeURIComponent(this.bucket)}`,{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({prefixes:remove})});
      if(rows.length<100)break;
      offset+=rows.length-remove.length;
      if(offset>10000)break;
    }
  }
}
