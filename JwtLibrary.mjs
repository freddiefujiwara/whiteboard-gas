import forge from 'node-forge/lib/forge.js';
import 'node-forge/lib/rsa.js';
import 'node-forge/lib/sha256.js';

const bytes=value=>forge.util.decode64(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4));

export function verify(publicKey, message, signature){
 const BigInteger=forge.jsbn.BigInteger;
 const key=forge.pki.setRsaPublicKey(new BigInteger(forge.util.bytesToHex(bytes(publicKey.n)),16),new BigInteger(forge.util.bytesToHex(bytes(publicKey.e)),16));
 return key.verify(forge.md.sha256.create().update(message).digest().getBytes(),bytes(signature));
}

export const decode=value=>forge.util.decodeUtf8(bytes(value));
