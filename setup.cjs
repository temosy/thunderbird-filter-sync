'use strict';
// Run once on the publisher. Do not overwrite an existing pairing key.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const [host, file] = process.argv.slice(2);
if (!require('node:net').isIPv4(host) || !file)
  throw Error('node setup.cjs <LAN IPv4> <msgFilterRules.dat>');
const source = path.resolve(file);
const text = fs.readFileSync(source, 'utf8');
const targets = new Set(Array.from(text.matchAll(/^actionValue="(imap:\/\/[^@/]+@[^/]+\/)/gm), m => m[1]));
if (targets.size !== 1)
  throw Error('同じ IMAP アカウントへの移動ルールを作成してください。移動先は1アカウントのみ対応します。');
const uri = [...targets][0];
const options = {flag:'wx', mode:0o600};
const key = path.join(__dirname,'code');
if (!fs.existsSync(key)) fs.writeFileSync(key, crypto.randomBytes(16).toString('hex')+'\n',options);
fs.writeFileSync(path.join(__dirname,'config.json'),JSON.stringify({host,source,uri},null,2)+'\n',options);
console.log('設定を保存しました。ペアリングコードは code にあります。');
