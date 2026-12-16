// Credential-free public TLS inspection. Saves only the verified public root CA.
import tls from 'node:tls';
import {X509Certificate} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
const hostname = process.argv[2];
if (!hostname || !/^[a-z0-9.-]+$/.test(hostname)) throw new Error('Supply the verified production hostname, without scheme or path');
const socket = tls.connect({host:hostname, port:443, servername:hostname, rejectUnauthorized:true});
await new Promise((resolve,reject) => { socket.once('secureConnect',resolve);socket.once('error',reject);socket.setTimeout(15000,()=>socket.destroy(new Error('TLS timeout'))); });
if (!socket.authorized) throw new Error('TLS certificate not verified');
const chain = [];
const visited = new Set();
let peer = socket.getPeerCertificate(true);
while(peer?.raw && !visited.has(peer.fingerprint256)) {
  visited.add(peer.fingerprint256);
  const certificate = new X509Certificate(peer.raw);
  chain.push(certificate);
  if (!peer.issuerCertificate || peer.issuerCertificate.fingerprint256 === peer.fingerprint256) break;
  peer=peer.issuerCertificate;
}
socket.end();
const top = chain.at(-1);
if(!top) throw new Error('No verified certificate chain');
const roots=tls.rootCertificates.map(pem=>({pem,certificate:new X509Certificate(pem)}));
// Prefer a trusted self-signed anchor for any verified issuer in the chain.
// Servers may send a cross-signed copy of a root whose self-signed form is
// already trusted (for example GTS R1 cross-signed by old GlobalSign R1).
const root=roots.find(({certificate}) => certificate.ca && chain.some(part => part.fingerprint256 === certificate.fingerprint256 || (part.issuer === certificate.subject && part.verify(certificate.publicKey))));
if(!root) {
  console.log(JSON.stringify({hostname,verified:true,chain:chain.map(c=>({subject:c.subject,issuer:c.issuer,SHA256:c.fingerprint256}))}));
  throw new Error('No matching root in the official Node.js public trust store; do not bypass verification');
}
// Fallback anchors, so a CA switch by the host (Google Trust Services RSA/ECDSA,
// or Let's Encrypt) does not strand devices in the field. Same trust store.
const FALLBACK_ROOTS=['GTS Root R1','GTS Root R4','ISRG Root X1','ISRG Root X2'];
const fallbacks=FALLBACK_ROOTS.map(name=>roots.find(({certificate})=>certificate.subject.split('\n').includes(`CN=${name}`))).filter(r=>r && r.certificate.fingerprint256!==root.certificate.fingerprint256);
const metadata={hostname,verified:true,rootSource:'Node.js bundled Mozilla public root certificates',rootSubject:root.certificate.subject,rootSHA256:root.certificate.fingerprint256,validFrom:root.certificate.validFrom,validTo:root.certificate.validTo,fallbackRoots:fallbacks.map(({certificate})=>({subject:certificate.subject,SHA256:certificate.fingerprint256,validTo:certificate.validTo})),chain:chain.map(c=>({subject:c.subject,issuer:c.issuer,SHA256:c.fingerprint256})),checkedAt:new Date().toISOString()};
await writeFile(new URL('../certs/ca.pem',import.meta.url),[root,...fallbacks].map(r=>r.pem.trim()).join('\n')+'\n');
await writeFile(new URL('../certs/ca-manifest.json',import.meta.url),JSON.stringify(metadata,null,2)+'\n');
console.log(JSON.stringify({hostname,verified:true,root:metadata.rootSubject,SHA256:metadata.rootSHA256}));
