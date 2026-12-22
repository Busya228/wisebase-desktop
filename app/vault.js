'use strict';
(()=>{
 const el=id=>document.getElementById('vault-'+id);
 const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
 const fail=m=>{throw Error(m)};
 const tables=['clients','tasks','offers','client_history','trips'];
 const labels=['Клиенты','Задачи','Предложения','История','Маршруты'];
 async function key(password,salt){
   const base=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveKey']);
   return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 }
 async function seal(raw,pw){
   const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
   const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv},await key(pw,salt),enc.encode(JSON.stringify({url:SUPABASE_URL,raw})));
   return new Blob(['WB01',salt,iv,bytes],{type:'application/octet-stream'});
 }
 async function read(file,pw){
   const a=new Uint8Array(await file.arrayBuffer());
   if(dec.decode(a.slice(0,4))!=='WB01')fail('Неверный формат');
   const obj=JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:a.slice(20,32)},await key(pw,a.slice(4,20)),a.slice(32))));
   if(obj.url!==SUPABASE_URL||typeof obj.raw!=='string')fail('Другой проект');
   return obj.raw;
 }
 function summary(raw){
   const data=JSON.parse(raw);
   return tables.map((t,i)=>labels[i]+': '+(i===4&&!data[t]?'нет таблицы':data[t].length)).join(' · ');
 }
 let busy=false;
 window.openVault=()=>{
   if(!isAdmin())return toast('Доступно администратору');
   el('form').reset();el('status').textContent='Для очистки и возврата потребуется сохранённый файл.';
   el('dialog').showModal();
 };
 el('dialog').oncancel=e=>{if(busy)e.preventDefault()};
 el('dialog').onclose=()=>el('form').reset();
 el('form').onsubmit=e=>e.preventDefault();
 el('dialog').onclick=async e=>{
   const op=e.target.dataset.op;if(!op||busy)return;
   busy=true;const ctx=wbSessionContext(),status=el('status');
   const guard=()=>{
     if(!wbSameSession(ctx)||!isAdmin()||currentProfile.id!==ctx.userId)fail('Проверьте учётную запись администратора.');
     if(offlineQueue.length||wbImportBusy)fail('Сначала завершите импорт и синхронизацию очереди.');
   };
   const rpc=async(action,payload=null)=>{
     guard();
     const {data,error}=await sb.rpc('wb_archive_v1',{op:action,payload});
     guard();
     if(error||typeof data!=='string'||(action!=='export'&&data!=='OK')){
       const code=String(error?.message||'').match(/WB_[A-Z_]+/)?.[0];
       fail(({WB_DISABLED:'Очистка отключена владельцем базы.',WB_ACCESS:'Оператор не назначен.',WB_CHANGED:'База изменилась или пуста. Создайте новый архив.',WB_PENDING:'Ожидается возврат исходного файла.',WB_DEPENDENCY:'Нужна проверка зависимостей базы.',WB_WRONG_COPY:'Архив не соответствует ожидаемому.',WB_NOT_EMPTY:'Целевые таблицы заняты.',WB_MISMATCH:'Данные не совпали.'})[code]||'Нет подтверждения. Проверьте статус в SQL Editor перед повтором.');
     }
     return data;
   };
   el('fields').disabled=true;status.textContent='Проверка…';
   try{
     guard();
     const pw=el('pw').value;
     if(pw.length<14)fail('Минимум 14 символов в пароле.');
     if(op==='export'){
       if(pw!==el('repeat').value)fail('Пароли не совпадают.');
       const raw=await rpc(op),info=summary(raw),blob=await seal(raw,pw);
       if(await read(blob,pw)!==raw)fail('Ошибка самопроверки.');
       guard();const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='WiseBase-'+Date.now()+'.wbvault';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
       status.textContent=info+'\nСохраните файл вне проекта и проверьте его заново.';
     }else{
       const file=el('file').files[0];if(!file)fail('Выберите файл .wbvault');
       let raw;try{raw=await read(file,pw)}catch{fail('Неверный пароль, другой проект или повреждённый архив.')}
       const info=summary(raw);status.textContent=info;
       if(op!=='restore')await rpc('check',raw);
       if(op==='check'){status.textContent=info+'\nАрхив совпадает с базой.';return;}
       const word=op==='clear'?'ОЧИСТИТЬ':'ВОССТАНОВИТЬ';
       if(el('confirm').value!==word||!el('ready').checked)fail(info+'\nПодтвердите условия и введите '+word);
       if(!confirm(word+' все перечисленные таблицы целиком для всех сотрудников?\n'+info)){status.textContent='Отменено';return;}
       status.textContent='Выполняется операция. Не закрывайте окно.';
       await rpc(op,raw);
       status.textContent=info+(op==='clear'?'\nТаблицы очищены. Запись приостановлена. Локальные копии остались.':'\nВосстановлено и проверено. Перезапустите CRM.');
     }
   }catch(err){status.textContent=err.message||'Ошибка. Проверьте состояние базы.'}
   finally{el('pw').value=el('repeat').value=el('confirm').value='';el('ready').checked=false;busy=false;el('fields').disabled=false;}
 };
})();
