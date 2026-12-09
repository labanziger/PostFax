import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { validateBitmap,printerProfile as p } from '../src/profile.js';
import { packRaster,unpackRaster,previewFromRaw,renderComposition } from '../src/raster.js';

test('Slip-rastergrenzen: hoogte, breedte en byteaantal',()=>{
  for(const height of [0,3901,8000])assert.throws(()=>validateBitmap(384,height,Buffer.alloc(Math.max(0,height)*48)));
  for(const height of [1,3899,3900])assert.equal(validateBitmap(384,height,Buffer.alloc(height*48)),true);
  for(const width of [383,385])assert.throws(()=>validateBitmap(width,1,Buffer.alloc(48)));
  assert.equal(p.max_bitmap_bytes,187200);assert.equal(p.feed_lines,2);assert.equal(p.calibrated,false);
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
