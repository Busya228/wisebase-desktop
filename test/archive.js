const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const fields={},calls=[];
function field(id){return fields[id]??={value:'',files:[],reset(){},showModal(){},click(){}}}
const raw='{"clients":[{"id":9007199254740993,"name":"Пример"}],"tasks":[],"offers":[],"client_history":[],"schema":{}}';
let saved,approval=true;
const context={window:{},document:{getElementById:field,createElement:()=>field('a')},URL:{createObjectURL(b){saved=b},revokeObjectURL(){}},
 setTimeout(){},Blob,crypto:require('node:crypto').webcrypto,TextEncoder,TextDecoder,SUPABASE_URL:'https://demo.invalid',
 currentProfile:{id:'a'},wbSessionContext:()=>({userId:'a'}),wbSameSession:()=>true,isAdmin:()=>true,offlineQueue:[],wbImportBusy:false,
 confirm:()=>approval,sb:{async rpc(name,{op,payload}){calls.push(op);if(op!=='export') assert.equal(payload,raw);return {data:op==='export'?raw:'OK'}}}};
vm.runInNewContext(fs.readFileSync(__dirname+'/../app/vault.js','utf8'),context);
async function run(op,pw='synthetic-code-only'){
 field('vault-pw').value=field('vault-repeat').value=pw;
 field('vault-ready').checked=true;field('vault-confirm').value=op==='clear'?'ОЧИСТИТЬ':'ВОССТАНОВИТЬ';
 await field('vault-dialog').onclick({target:{dataset:{op}}});
 return field('vault-status').textContent;
}
(async()=>{
 await run('export');assert(saved);assert(!(await saved.text()).includes('Пример'));
 field('vault-file').files=[saved];
 assert.match(await run('check'),/совпадает/);
 assert.match(await run('clear','wrong-password-123'),/Неверный/);
 const buf=new Uint8Array(await saved.arrayBuffer());buf[38]^=1;field('vault-file').files=[new Blob([buf])];
 assert.match(await run('restore'),/повреждённый/);
 field('vault-file').files=[saved];approval=false;assert.match(await run('clear'),/Отменено/);
 approval=true;assert.match(await run('clear'),/очищены/);assert.match(await run('restore'),/Восстановлено/);
 context.offlineQueue=[1];assert.match(await run('clear'),/очереди/);
 context.offlineQueue=[];context.isAdmin=()=>false;assert.match(await run('restore'),/администратора/);
 assert.deepEqual(calls,['export','check','check','check','clear','restore']);
 console.log('PASS archive round trip, exact IDs, authentication, cancel, queue and role checks');
})().catch(err=>{console.error(err);process.exitCode=1});
