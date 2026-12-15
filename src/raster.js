import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import sharp from 'sharp';
import QRCode from 'qrcode';
import { mkdir, readFile, writeFile, rename, rm, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {fileURLToPath} from 'node:url';
import { printerProfile as p, validateBitmap, estimatedLength } from './profile.js';
import { hash, requireThat } from './security.js';

for (const font of [fileURLToPath(new URL('../public/fonts/NotoSans.ttf',import.meta.url)), 'C:/Windows/Fonts/arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf']) {
  try { if(GlobalFonts.registerFromPath(font, 'PostFax'))break; } catch { /* use platform font fallback */ }
}
try{GlobalFonts.registerFromPath(fileURLToPath(new URL('../public/fonts/NotoSansMono.ttf',import.meta.url)),'PostFax Mono');}catch{}
export function packRaster(pixels, width, height, dither = false) {
  validateBitmap(width, height, Buffer.alloc(height * p.bytes_per_row));
  if (pixels.length !== width * height) throw new Error('Onjuist aantal rasterpixels.');
  const values = Float32Array.from(pixels);
  const packed = Buffer.alloc(height * p.bytes_per_row);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = y * width + x;
    const value = values[index];
    const mono = value < 128 ? 0 : 255;
    if (mono === 0) packed[y * p.bytes_per_row + (x >> 3)] |= 0x80 >> (x & 7);
    if (dither) {
      const error = (value - mono) / 8;
      for (const [dx,dy] of [[1,0],[2,0],[-1,1],[0,1],[1,1],[0,2]]) {
        const nx=x+dx, ny=y+dy;
        if (nx>=0 && nx<width && ny<height) values[ny*width+nx] += error;
      }
    }
  }
  return packed;
}
export function unpackRaster(bytes, width, height) {
  validateBitmap(width, height, bytes);
  const pixels = Buffer.alloc(width * height);
  for (let y=0;y<height;y++) for(let x=0;x<width;x++) pixels[y*width+x] = bytes[y*p.bytes_per_row+(x>>3)] & (0x80>>(x&7)) ? 0 : 255;
  return pixels;
}
export async function previewFromRaw(bytes, height) {
  return sharp(unpackRaster(bytes, p.bitmap_width_px, height), { raw: { width:p.bitmap_width_px,height,channels:1 } }).png().toBuffer();
}
export function decodeImage(data) {
  requireThat(typeof data === 'string',400,'Afbeelding ontbreekt.');
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(data);
  requireThat(match && match[2].length <= 6 * 1024 * 1024,400,'Gebruik PNG, JPEG of WebP, maximaal 4 MB.');
  return Buffer.from(match[2], 'base64');
}
const font = (size, family='sans') => `${size}px ${family === 'mono' ? 'PostFax Mono, monospace' : 'PostFax, sans-serif'}`;
function linesFor(text, ctx, width) {
  const lines=[];
  for (const paragraph of text.split('\n')) {
    if (!paragraph) { lines.push(''); continue; }
    let line='';
    for (const word of paragraph.split(/\s+/)) {
      if (ctx.measureText(line ? `${line} ${word}` : word).width <= width) { line += `${line?' ':''}${word}`; continue; }
      if (line) { lines.push(line); line=''; }
      let segment='';
      for (const char of word) {
        if (ctx.measureText(segment+char).width>width) { lines.push(segment); segment=''; }
        segment+=char;
      }
      line=segment;
    }
    lines.push(line);
  }
  return lines;
}
export async function renderComposition(blocks, sender) {
  requireThat(Array.isArray(blocks) && blocks.length>0 && blocks.length<=16,400,'Gebruik 1–16 tekst- of beeldblokken.');
  requireThat(blocks.some(b=>b.type==='image' || (b.type==='text' && b.text?.trim())),400,'Schrijf iets of voeg een foto toe.');
  const measured = createCanvas(p.bitmap_width_px, 1).getContext('2d');
  const operations=[];
  let y=24;
  if (sender) {
    measured.font=font(16,'mono');
    const header=linesFor(`POSTFAX / VAN @${sender}`,measured,p.bitmap_width_px-40);
    operations.push({ type:'text', lines:header, size:16, align:'left', y, family:'mono' });
    y+=header.length*22+18;
  }
  for (const block of blocks) {
    if (block.type==='text') {
      requireThat(typeof block.text==='string' && block.text.length<=6000,400,'Tekstblok is te lang.');
      const size=[20,24,32,40].includes(block.size)?block.size:24;
      const family=block.font==='mono'?'mono':'sans';
      measured.font=font(size,family);
      const lines=linesFor(block.text, measured, p.bitmap_width_px-40);
      operations.push({ type:'text', lines, size, family, align:['left','center','right'].includes(block.align)?block.align:'left', y });
      y += lines.length * Math.ceil(size*1.35) + 22;
    } else if (block.type==='image') {
      const input=decodeImage(block.data);
      let image=sharp(input, { limitInputPixels:16000000, animated:false }).rotate().flatten({background:'white'});
      const normalized=await image.toBuffer({resolveWithObject:true});
      image=sharp(normalized.data,{limitInputPixels:16000000});
      const crop=block.crop;
      if (crop) {
        requireThat(['x','y','width','height'].every(k=>Number.isFinite(crop[k])) && crop.x>=0 && crop.y>=0 && crop.width>0 && crop.height>0 && crop.x+crop.width<=1.00001 && crop.y+crop.height<=1.00001,400,'Ongeldige uitsnede.');
        const width=normalized.info.width, height=normalized.info.height;
        const left=Math.floor(crop.x*width), top=Math.floor(crop.y*height);
        image=image.extract({left,top,width:Math.max(1,Math.min(width-left,Math.floor(crop.width*width))),height:Math.max(1,Math.min(height-top,Math.floor(crop.height*height)))});
      }
      const maxHeight=Math.round(Math.max(80,Math.min(1800,Number(block.height)||420)));
      const resized=await image.resize({width:344,height:maxHeight,fit:'inside',withoutEnlargement:false}).greyscale().raw().toBuffer({resolveWithObject:true});
      const contrast=Math.max(0.25,Math.min(3,Number(block.contrast)||1));
      const brightness=Math.max(-120,Math.min(120,Number(block.brightness)||0));
      const gray=Uint8Array.from(resized.data,(v)=>Math.max(0,Math.min(255,(v-128)*contrast+128+brightness)));
      // Dither inside a 384-wide white plane; typography is thresholded separately.
      const plane=Buffer.alloc(p.bitmap_width_px*resized.info.height,255);
      const offset=Math.floor((p.bitmap_width_px-resized.info.width)/2);
      for(let row=0;row<resized.info.height;row++) plane.set(gray.subarray(row*resized.info.width,(row+1)*resized.info.width),row*p.bitmap_width_px+offset);
      const raw=packRaster(plane,p.bitmap_width_px,resized.info.height,true);
      operations.push({type:'image',png:await previewFromRaw(raw,resized.info.height),height:resized.info.height,y});
      y+=resized.info.height+24;
    } else requireThat(false,400,'Onbekend bloktype.');
    requireThat(y+24<=p.max_bitmap_height_px,400,'Je PostFax is te lang. Maak tekst of afbeeldingen korter (maximaal 3900 rijen).');
  }
  const height=Math.max(1,Math.ceil(y+24));
  const canvas=createCanvas(p.bitmap_width_px,height), ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,p.bitmap_width_px,height);ctx.fillStyle='#000';ctx.textBaseline='top';
  for(const op of operations) {
    if(op.type==='image') ctx.drawImage(await loadImage(op.png),0,op.y);
    else {
      ctx.font=font(op.size,op.family);ctx.textAlign=op.align;
      const x=op.align==='center'?192:op.align==='right'?364:20;
      op.lines.forEach((line,i)=>ctx.fillText(line,x,op.y+i*Math.ceil(op.size*1.35)));
    }
  }
  const rgba=ctx.getImageData(0,0,p.bitmap_width_px,height).data;
  const pixels=Uint8Array.from({length:p.bitmap_width_px*height},(_,i)=>rgba[i*4]);
  return {bytes:packRaster(pixels,p.bitmap_width_px,height),height};
}
// The code comes first and large, so even a slip that stops halfway is usable. The QR is
// drawn module by module (no scaling or dithering) and kept small to limit black area.
export async function renderClaim(code, url, deviceId='') {
  const W=p.bitmap_width_px, canvas=createCanvas(W,1200), ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,W,1200);ctx.fillStyle='#000';ctx.textBaseline='top';ctx.textAlign='center';
  let y=16;
  const text=(value,size,family='sans',gap=8)=>{ctx.font=font(size,family);for(const line of linesFor(value,ctx,W-40)){ctx.fillText(line,W/2,y);y+=Math.ceil(size*1.3);}y+=gap;};
  text('HALLO!',40);
  text('Dit is jouw PostFax. Koppel hem met deze code:',20,'sans',12);
  const pretty=`${code.slice(0,4)} ${code.slice(4)}`;
  ctx.font=font(44,'mono');const boxW=Math.ceil(ctx.measureText(pretty).width)+36;
  ctx.fillRect((W-boxW)/2,y,boxW,3);ctx.fillRect((W-boxW)/2,y+66,boxW,3);ctx.fillRect((W-boxW)/2,y,3,69);ctx.fillRect((W+boxW)/2-3,y,3,69);
  ctx.fillText(pretty,W/2,y+11);y+=69+14;
  text(`Vul hem in op ${new URL(url).host} bij Printer, of scan:`,20,'sans',8);
  const qr=QRCode.create(url,{errorCorrectionLevel:'M'}),n=qr.modules.size,scale=Math.max(3,Math.floor(176/n)),x0=Math.floor((W-n*scale)/2);
  y+=scale*2;
  for(let r=0;r<n;r++)for(let c=0;c<n;c++)if(qr.modules.get(r,c))ctx.fillRect(x0+c*scale,y+r*scale,scale,scale);
  y+=n*scale+scale*2+10;
  text('Nieuwe bon nodig? Druk op de knop.',20,'sans',4);
  if(deviceId)text(deviceId,16,'mono',0);
  const height=Math.min(1200,Math.ceil(y+16));
  const rgba=ctx.getImageData(0,0,W,height).data;
  const pixels=Uint8Array.from({length:W*height},(_,i)=>rgba[i*4]);
  return {bytes:packRaster(pixels,W,height),height};
}
export function calibrationRaster(height=3900){
  requireThat([96,p.max_bitmap_height_px].includes(height),400,'Kies de kleine protocoltest of maximale kalibratiebon.');
  const canvas=createCanvas(p.bitmap_width_px,height),ctx=canvas.getContext('2d');
  ctx.fillStyle='white';ctx.fillRect(0,0,p.bitmap_width_px,height);ctx.fillStyle='black';ctx.font=font(20);ctx.textBaseline='top';
  ctx.fillText('POSTFAX / KALIBRATIE',24,12);
  for(let y=64;y<height;y+=80){ctx.fillRect(12,y,36,2);ctx.fillText(`${y} rijen / ${(y/p.rows_per_mm).toFixed(1)} mm`,58,y-12);}
  ctx.fillRect(0,height-2,p.bitmap_width_px,2);
  const rgba=ctx.getImageData(0,0,p.bitmap_width_px,height).data;
  const pixels=Uint8Array.from({length:p.bitmap_width_px*height},(_,i)=>rgba[i*4]);
  return {bytes:packRaster(pixels,p.bitmap_width_px,height),height};
}
export class RasterStorage {
  constructor(dir){this.dir=path.join(dir,'private');}
  async init(){await mkdir(this.dir,{recursive:true});}
  async health(){await readdir(this.dir);return true;}
  location(id,ext){requireThat(/^[a-f0-9-]{36}$/.test(id),400,'Ongeldig bestand.');return path.join(this.dir,`${id}.${ext}`);}
  async put(render){
    validateBitmap(p.bitmap_width_px,render.height,render.bytes);
    const id=randomUUID(), preview=await previewFromRaw(render.bytes,render.height);
    try {
      for(const [ext,content] of [['bin',render.bytes],['png',preview]]) {
        const target=this.location(id,ext);await writeFile(`${target}.tmp`,content,{mode:0o600});await rename(`${target}.tmp`,target);
      }
    } catch(e) {await this.delete(id);throw e;}
    return {id,height:render.height,digest:hash(render.bytes),estimated_mm:estimatedLength(render.height)};
  }
  get(id,ext='bin'){return readFile(this.location(id,ext));}
  async delete(id){await Promise.all(['bin','png','bin.tmp','png.tmp'].map(ext=>rm(this.location(id,ext),{force:true})));}
  async sweepOrphans(db){
    const names=await readdir(this.dir);
    for(const name of names){
      const match=/^([a-f0-9-]{36})\.(?:bin|png)(?:\.tmp)?$/.exec(name);if(!match)continue;
      const info=await stat(path.join(this.dir,name)).catch(()=>null);
      // Allow one hour for in-progress DB/file transactions and preview render work.
      if(info && Date.now()-info.mtimeMs>3600000 && !(await db.one('SELECT id FROM renders WHERE id=$1',[match[1]])))await this.delete(match[1]);
    }
  }
}
