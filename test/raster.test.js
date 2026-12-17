import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { validateBitmap,printerProfile as p } from '../src/profile.js';
import { packRaster,unpackRaster,previewFromRaw,renderComposition } from '../src/raster.js';

test('Slip-rastergrenzen: hoogte, breedte en byteaantal',()=>{
  for(const height of [0,3901,8000])assert.throws(()=>validateBitmap(384,height,Buffer.alloc(Math.max(0,height)*48)));
  for(const height of [1,3899,3900])assert.equal(validateBitmap(384,height,Buffer.alloc(height*48)),true);
  for(const width of [383,385])assert.throws(()=>validateBitmap(width,1,Buffer.alloc(48)));
  assert.equal(p.max_bitmap_bytes,187200);assert.equal(p.feed_lines,6);assert.equal(p.calibrated,false);
  assert.throws(()=>validateBitmap(384,3900,Buffer.alloc(187199)));
  assert.throws(()=>validateBitmap(384,3900,Buffer.alloc(187201)));
});
test('Bekende fixture: zwart=1, wit=0, MSB links, bovenste rij eerst',()=>{
  const pixels=Buffer.alloc(384*2,255);
  for(const index of [0,2,7,384+383])pixels[index]=0;
  const packed=packRaster(pixels,384,2);
  assert.equal(packed.length,96);assert.equal(packed[0],0xa1);assert.equal(packed[47],0);assert.equal(packed[95],1);
  assert.deepEqual(unpackRaster(packed,384,2),pixels);
});
test('PNG-preview is pixel voor pixel gelijk aan de verzonden binaire rasterdata',async()=>{
  const image=await renderComposition([{type:'text',text:'Lieve Zoë,\nGroetjes uit België — café & naïef.',size:24}], 'laurens');
  const png=await previewFromRaw(image.bytes,image.height);
  const decoded=await sharp(png).greyscale().raw().toBuffer();
  assert.deepEqual(decoded,unpackRaster(image.bytes,384,image.height));
  assert.ok(decoded.some(v=>v===0));assert.ok(decoded.every(v=>v===0||v===255));
});
test('Compositie met foto en tekst, crop en dithering',async()=>{
  const photo=await sharp({create:{width:80,height:100,channels:3,background:'#999999'}}).png().toBuffer();
  const image=await renderComposition([{type:'text',text:'Een kleine foto'},{type:'image',data:`data:image/png;base64,${photo.toString('base64')}`,height:200,brightness:20,contrast:1.2,crop:{x:.1,y:.1,width:.8,height:.8}}],'test');
  assert.equal(image.bytes.length,image.height*48);
  assert.ok(image.bytes.some(v=>v>0&&v<255));
  await assert.rejects(()=>renderComposition([{type:'text',text:'Te lang\n'.repeat(1000)}],'test'),/te lang/);
  await assert.rejects(()=>renderComposition([{type:'image',data:'data:image/svg+xml;base64,AAAA'}],'test'),/PNG/);
});
test('Browser en server delen dezelfde rasterkern (dither, MSB links, zwart=1)',async()=>{
  const core=await import('../public/raster-core.js');
  // Reference: the server's original Atkinson implementation, kept here as the contract.
  const reference=(pixels,width,height)=>{
    const values=Float32Array.from(pixels),packed=Buffer.alloc(height*48);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=y*width+x,value=values[i],mono=value<128?0:255;
      if(mono===0)packed[y*48+(x>>3)]|=0x80>>(x&7);
      const error=(value-mono)/8;
      for(const [dx,dy] of [[1,0],[2,0],[-1,1],[0,1],[1,1],[0,2]]){const nx=x+dx,ny=y+dy;if(nx>=0&&nx<width&&ny<height)values[ny*width+nx]+=error;}
    }
    return packed;
  };
  let seed=7;const gray=Uint8Array.from({length:384*40},()=>(seed=(seed*1103515245+12345)&0x7fffffff)%256);
  assert.deepEqual(Buffer.from(core.pack(core.atkinson(gray,384,40),384,40)),reference(gray,384,40));
  assert.deepEqual(packRaster(gray,384,40,true),reference(gray,384,40));
  const mono=core.threshold(gray);assert.deepEqual(core.unpack(core.pack(mono,384,40),384,40),mono);
  for(const name of ['atkinson','floyd','bayer','threshold']){const out=core.DITHERS[name](gray,384,40);assert.equal(out.length,gray.length);assert.ok(out.every(v=>v===0||v===1));}
});
