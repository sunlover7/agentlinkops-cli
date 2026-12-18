import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {normalizeEntry} from '../cli/ledger.js';
import {main} from '../cli/main.js';
import {commandsMain} from '../cli/commands.js';

const malformed = key => [
  [key+'=true'], [key,'true'], [key+'=false'], [key,'false'], [key+'='], [key,''], [key,'0'],
  [key,key], [key+'=true',key], [key,key+'=true'], [key,key+'='], [key,'false',key],
];

test('preview and refresh switches reject values and repetition before I/O, including the library entry point', async t => {
  const cwd=await mkdtemp(join(tmpdir(),'alo-preview-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const calls=[], errors=[], output=[];
  const options={cwd, isTTY:false, env:{AGENTLINKOPS_API_KEY:'lt_fixture',AGENTLINKOPS_API_URL:'https://fixture.invalid'},
    fetchImpl:async (url,init)=>{calls.push([init.method,new URL(url).pathname]);return Response.json({id:'fixture'});},
    out:text=>output.push(text),err:text=>errors.push(text)};
  const base=['call','create_project','--set','name=Sample','--set','domain=example.org'];
  for (const [prefix,key] of [[base,'--dry-run'],[base,'--json'],[['tools'],'--refresh'],[['describe','list_projects'],'--refresh']]) {
    for (const flags of malformed(key)) {
      const argv=[...prefix,...flags];
      assert.equal(await main(argv,options),2,JSON.stringify(flags));
      assert.deepEqual(calls,[]);
      assert.match(errors.pop(),new RegExp(key));
      await assert.rejects(commandsMain(argv,options),{name:'ConfigError'});
      assert.deepEqual(calls,[]);
    }
  }
  assert.equal(await main([...base,'--json','-dry-run'],options),2);
  assert.deepEqual(calls,[]);
  assert.deepEqual(output,[]);
  assert.equal(await main([...base,'--dry-run','-y','--json'],options),0);
  const preview=JSON.parse(output.pop());
  assert.equal(preview.dryRun,true);
  assert.deepEqual(preview.arguments,{name:'Sample',domain:'example.org'});
  assert.deepEqual(calls,[]);
  assert.equal(await main(base,options),0);
  assert.deepEqual(calls,[['POST','/v1/commands/create_project']]);
  assert.equal(await main(['tools','--refresh'],{...options,fetchImpl:async (url,init)=>{
    calls.push([init.method,new URL(url).pathname]);
    return Response.json(new URL(url).searchParams.get('include')==='schemas' ? {items:[]} : {version:'offline',toolsets:[],count:0});
  }}),0);
  assert.deepEqual(calls.at(-1),['GET','/v1/commands']);
});

test('sync rejects malformed previews without contacting the service or touching the ledger',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'alo-sync-preview-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const dir=join(cwd,'.agentlinkops');
  await mkdir(dir);
  const row=normalizeEntry({id:'lk_aaaaaaaa',intent:'expected',source:'https://source.example/',target:'https://target.example/',scope:'domain',cadence:'weekly'});
  await writeFile(join(dir,'links.jsonl'),JSON.stringify(row)+'\n');
  await writeFile(join(dir,'config.json'),JSON.stringify({project:{id:'prj_one'},cloud:{origin:'https://fixture.invalid',token:'fixture'}}));
  const snapshot=async()=>Object.fromEntries(await Promise.all((await readdir(dir)).map(async name=>[name,await readFile(join(dir,name),'utf8')])));
  const before=await snapshot(), calls=[], errors=[];
  const options={cwd,env:{},out:()=>{},err:value=>errors.push(value),fetchImpl:async(url,init)=>{
    calls.push([init.method,new URL(url).pathname]);
    return Response.json({rows:[{index:0,watch:{id:'wat_ok',created:true}}]});
  }};
  for(const flags of [...malformed('--dry-run'),...malformed('--pull-only'),...malformed('--push-only'),
    ['--dryrun'],['-dry-run'],['--dry-run','--unknown'],['--pull-only','--dry-run='],['unexpected'],['--tag','test']]){
    const result=await main(['sync',...flags],options);
    assert.deepEqual(calls,[],JSON.stringify(flags));
    assert.equal(result,2);
    assert.match(errors.pop(),/--dry-run/);
    assert.deepEqual(await snapshot(),before);
  }
  assert.equal(await main(['receive','--dry-run='],options),2);
  assert.match(errors.pop(),/--dry-run/);
  assert.equal(await main(['sync','--dry-run'],options),0);
  assert.deepEqual(calls,[]);
  assert.deepEqual(await snapshot(),before);
  assert.equal(await main(['sync','--push-only'],options),0);
  assert.deepEqual(calls,[['POST','/v1/watches/import']]);
});
