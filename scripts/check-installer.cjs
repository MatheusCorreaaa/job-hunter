'use strict';

const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {createReadStream,existsSync,readFileSync}=require('node:fs');
const path=require('node:path');
const {version}=require('../package.json');

async function check() {
  const dir=path.join(__dirname,'..','dist');
  const filename='Job-Hunter-Setup-'+version+'-x64.exe';
  const hash=createHash('sha512');
  for await (const bytes of createReadStream(path.join(dir,filename))) hash.update(bytes);
  const manifest=readFileSync(path.join(dir,'latest.yml'),'utf8');
  assert(manifest.split(/\r?\n/).includes('version: '+version),'O manifesto precisa indicar a versão do instalador.');
  assert(manifest.includes(filename),'O manifesto precisa apontar para o instalador.');
  assert(manifest.includes(hash.digest('base64')),'O instalador precisa corresponder ao SHA-512 do manifesto.');
  assert(existsSync(path.join(dir,filename+'.blockmap')),'O arquivo de atualização diferencial está ausente.');
  const config=readFileSync(path.join(dir,'win-unpacked','resources','app-update.yml'),'utf8');
  assert(config.includes('provider: github') && config.includes('repo: job-hunter'),'A configuração do canal de atualização está ausente.');
  console.log('Instalador x64, manifesto SHA-512 e canal do GitHub conferidos.');
}

check().catch((error)=>{console.error(error.message);process.exitCode=1;});
