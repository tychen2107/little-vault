(() => {
  const groupLabels = {deposit:'存款帳戶', invest:'投資帳戶', policy:'保單帳戶', gold:'黃金帳戶'};
  const knownFields = {
    deposit:{amount:'餘額',avgRate:'平均匯率'}, invest:{cost:'本金',shares:'股數'},
    policy:{paid:'已繳',surrender:'解約金',avgRate:'平均匯率'}, gold:{grams:'克數',cost:'成本'}
  };
  const requiredFields = {deposit:['amount'],invest:['cost'],policy:['paid'],gold:['grams','cost']};
  const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const optionalText = x => x === undefined || x === null || typeof x === 'string';
  const numeric = x => (typeof x === 'number' || (typeof x === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(x))) && Number.isFinite(Number(x));
  const safeId = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(x) && !Object.hasOwn(Object.prototype,x) && x !== 'prototype';
  function date(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const t = new Date(value+'T00:00:00Z');
    return Number.isFinite(t.getTime()) && t.toISOString().slice(0,10) === value;
  }
  function assert(ok, message) { if (!ok) throw new Error(message); }
  function validate(input) {
    assert(object(input) && Array.isArray(input.assets),'找不到有效的資產帳戶清單。');
    const legacy = !Object.hasOwn(input,'snapshots');
    assert(legacy || Array.isArray(input.snapshots),'月結快照清單格式不正確。');
    const snapshots = legacy ? [] : input.snapshots, ids = new Set(), months = new Set();
    for (let i=0;i<input.assets.length;i++) {
      const item = input.assets[i], err = '第 '+(i+1)+' 個資產帳戶格式不正確。';
      assert(object(item) && safeId(item.id) && !ids.has(item.id) && Object.hasOwn(groupLabels,item.category) &&
        typeof item.currency === 'string' && Object.hasOwn(CURRENCY_META,item.currency) &&
        (item.category === 'gold' || item.currency !== 'GOLD') &&
        typeof item.name === 'string' && item.name.trim() && optionalText(item.note) &&
        Array.isArray(item.history) && item.history.length > 0,err);
      ids.add(item.id);
      const days = new Set(), historyIds = new Set();
      for (let j=0;j<item.history.length;j++) {
        const entry = item.history[j];
        const message = '第 '+(i+1)+' 個帳戶的第 '+(j+1)+' 筆歷史日期、金額或編號不正確。';
        assert(object(entry) && safeId(entry.id) && !historyIds.has(entry.id) && date(entry.date) &&
          !days.has(entry.date) && optionalText(entry.note) &&
          requiredFields[item.category].every(key => numeric(entry[key])) &&
          Object.keys(knownFields[item.category]).every(key => entry[key] == null || numeric(entry[key])) &&
          (entry.allPoliciesEnded == null || typeof entry.allPoliciesEnded === 'boolean'),message);
        historyIds.add(entry.id);days.add(entry.date);
      }
    }
    for (let i=0;i<snapshots.length;i++) {
      const snap=snapshots[i];
      const err='第 '+(i+1)+' 筆月結快照的月份、日期或金額不正確。';
      assert(object(snap) && typeof snap.month==='string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(snap.month) &&
        !months.has(snap.month) && (snap.asOf==null || snap.asOf==='' || (date(snap.asOf) && snap.asOf.startsWith(snap.month+'-'))) &&
        optionalText(snap.note) && object(snap.totals),err);
      months.add(snap.month);
      for (const [unit,values] of Object.entries(snap.totals)) {
        assert(Object.hasOwn(CURRENCY_META,unit) && object(values) && numeric(values.holding) && numeric(values.invest),err);
      }
    }
    return {data:{assets:input.assets,snapshots},legacy};
  }
  const stable = value => {
    if (Array.isArray(value)) return '['+value.map(stable).join(',')+']';
    if (object(value)) return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stable(value[key])).join(',')+'}';
    return JSON.stringify(value);
  };
  const isolated = data => ({assets:data?.assets ?? [],snapshots:data?.snapshots ?? []});
  function capture() {
    const uid=activeVaultUid,scope=vaultScopeVersion,key=vaultStorageKey(uid),raw=localStorage.getItem(key);
    const current=JSON.parse(JSON.stringify(isolated(state.data)));
    const content=stable(current);
    if (raw!==null && stable(isolated(JSON.parse(raw).data))!==content) {
      throw new Error('另一個分頁或裝置已更新帳本。請先關閉並重開，確認最新資料再匯入。');
    }
    return {uid,scope,key,raw,content,current};
  }
  function isCurrent(base) {
    return !document.getElementById('privacyLock').open && base.uid===activeVaultUid && base.scope===vaultScopeVersion &&
      base.raw===localStorage.getItem(base.key) && base.content===stable(isolated(state.data));
  }
  function summary(data) {
    const days=data.assets.flatMap(a=>a.history.map(h=>h.date)).sort();
    const months=data.snapshots.map(s=>s.month).sort();
    return {days,months,accounts:data.assets.length,deposits:data.assets.filter(a=>a.category==='deposit').length};
  }
  function historyChanges(left,right,category) {
    const printable = value => value==null ? '未填' : String(value);
    const changes=Object.entries(knownFields[category]??{}).filter(([key])=>left[key]!==right[key])
      .map(([key,label])=>state.hideAmounts ? label : label+' '+printable(left[key])+' → '+printable(right[key]));
    if ((left.note??'')!==(right.note??'')) changes.push('備註');
    return changes.join('、') || '紀錄內容變更';
  }
  function compare(cur,file) {
    const a=new Map(cur.assets.map(x=>[x.id,x])), b=new Map(file.assets.map(x=>[x.id,x]));
    const lists = {
      dropped:[], added:[], edited:[], missingHistory:[], newHistory:[], editedHistory:[],
      missingSnapshots:[], newSnapshots:[], editedSnapshots:[],
    };
    const assetLine = item => item.name+'（'+(groupLabels[item.category] || item.category)+'）';
    for (const item of cur.assets) {
      const after=b.get(item.id), original=new Map(item.history.map(h=>[h.date,h]));
      if (!after) {
        lists.dropped.push(assetLine(item));
        for (const h of item.history) lists.missingHistory.push(item.name+' · '+formatVaultDate(h.date));
        continue;
      }
      const rest=x=>Object.fromEntries(Object.entries(x).filter(([k])=>k!=='history'));
      if (stable(rest(item))!==stable(rest(after))) lists.edited.push(assetLine(item)+(item.name!==after.name?' → '+after.name:''));
      const newer=new Map(after.history.map(h=>[h.date,h]));
      for (const h of item.history) {
        const n=newer.get(h.date);
        const line=item.name+' · '+formatVaultDate(h.date);
        if (!n) lists.missingHistory.push(line);
        else if (stable(h)!==stable(n)) lists.editedHistory.push(line+'（'+historyChanges(h,n,after.category)+'）');
      }
      for (const h of after.history) if (!original.has(h.date)) lists.newHistory.push(after.name+' · '+formatVaultDate(h.date));
    }
    for (const item of file.assets) if (!a.has(item.id)) {
      lists.added.push(assetLine(item));
      for (const h of item.history) lists.newHistory.push(item.name+' · '+formatVaultDate(h.date));
    }
    const am=new Map(cur.snapshots.map(x=>[x.month,x])), bm=new Map(file.snapshots.map(x=>[x.month,x]));
    for (const item of cur.snapshots) {
      if (!bm.has(item.month)) lists.missingSnapshots.push(formatVaultDate(item.month));
      else if (stable(item)!==stable(bm.get(item.month))) lists.editedSnapshots.push(formatVaultDate(item.month));
    }
    for (const item of file.snapshots) if (!am.has(item.month)) lists.newSnapshots.push(formatVaultDate(item.month));
    return lists;
  }
  function down(data) {
    const a=document.createElement('a');
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    a.href=url;a.download='小金庫_還原前備份_'+todayStr()+'.json';
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
  const dialog=document.getElementById('vaultRestoreGuard'), list=dialog.querySelector('[data-differences]');
  const status=dialog.querySelector('[role=status]'), ack=dialog.querySelector('input'), download=dialog.querySelector('[data-download]'),
    replace=dialog.querySelector('[data-replace]');
  let guard=null, request=0, downloaded=false;
  function el(tag,text, parent) {
    const node=document.createElement(tag);node.textContent=text;
    parent.append(node);return node;
  }
  function range(values) {
    if (!values.length) return '無';
    const first=formatVaultDate(values[0]),last=formatVaultDate(values.at(-1));
    return first===last ? first : first+' 至 '+last;
  }
  function show(base, result, name) {
    guard={base,...result};downloaded=false;ack.checked=false;ack.disabled=true;replace.disabled=true;
    list.replaceChildren();status.textContent='';
    el('p','檔案：'+name,list);
    const oldest=summary(base.current), newest=summary(result.data);
    for (const [label,s] of [['目前帳本',oldest],['選取備份',newest]]) {
      el('p',label+'：資產帳戶 '+s.accounts+'（存款 '+s.deposits+'）｜歷史 '+s.days.length+' 筆，'+range(s.days)+'｜月結快照 '+s.months.length+' 期，'+range(s.months),list);
    }
    if (result.legacy) el('p',oldest.months.length
      ? '這是沒有月結快照的舊版備份；若還原，目前的 '+oldest.months.length+' 期快照都會移除。'
      : '這是沒有月結快照的舊版備份。',list).className='restore-warning';
    if (oldest.days.length && (!newest.days.length || oldest.days.at(-1)>newest.days.at(-1)))
      el('p','備份的歷史紀錄比目前帳本早，請檢查是否選到舊檔。',list).className='restore-warning';
    const same=stable(result.data)===base.content;
    if (same) el('p','內容完全相同，不需要還原；沒有變更任何資料。',list);
    else if (base.uid) el('p','目前已登入。確認覆蓋後，還原結果會依原有同步流程同步到此帳號。',list);
    const labels={
      dropped:'將移除的資產帳戶',added:'將加入的資產帳戶',edited:'將變更的帳戶設定',
      missingHistory:'將移除的歷史紀錄',newHistory:'將加入的歷史紀錄',editedHistory:'將變更的歷史紀錄',
      missingSnapshots:'將移除的月結快照',newSnapshots:'將加入的月結快照',editedSnapshots:'將變更的月結快照',
    };
    const changes=compare(base.current,result.data);
    for (const [key,rows] of Object.entries(changes)) {
      if (!rows.length) continue;
      if (key==='dropped'||key==='missingHistory'||key==='missingSnapshots')
        el('p',labels[key]+'：'+rows.length,list).className='restore-warning';
      const details=el('details','',list);el('summary',labels[key]+'（'+rows.length+'）',details);
      const ul=el('ul','',details);
      rows.slice(0,30).forEach(x=>el('li',x,ul));
      if (rows.length>30) el('li','另有 '+(rows.length-30)+' 筆',ul);
    }
    if (!same && !Object.values(changes).some(a=>a.length)) el('p','記錄排列有差異。',list);
    dialog.querySelector('[data-verify]').hidden=same;
    dialog.showModal();
  }
  function check() {
    try {
      if (guard && isCurrent(guard.base)) return true;
    } catch {}
    status.textContent='帳本已切換或更新。未覆蓋任何資料，請取消後重新選檔。';
    download.disabled=true;ack.disabled=true;replace.disabled=true;
    return false;
  }
  window.importVaultWithPreview = async e => {
    const input=e.currentTarget,f=input.files[0], seq=++request;
    input.value='';
    if (!f) return;
    try {
      const base=capture();
      if (f.size>20*1024*1024) throw new Error('檔案過大，未讀取。');
      let parsed;
      try { parsed=JSON.parse(await f.text()); } catch { throw new Error('無法讀取有效的 JSON。'); }
      if (seq!==request) return;
      if (!isCurrent(base)) throw new Error('讀取時帳本已更新，請重新選檔。');
      const result=validate(parsed);
      if (dialog.open) dialog.close();
      download.disabled=false;show(base,result,f.name);
    } catch (err) { if (seq===request) alert('未還原：'+err.message); }
  };
  download.onclick=()=>{
    if (!check()) return;
    try {
      down(guard.base.current); downloaded=true; ack.disabled=false;
      status.textContent='已要求下載，請先到下載資料夾確認檔案確實存好。';
    } catch { status.textContent='無法下載現有帳本，尚不能覆蓋。'; }
  };
  ack.onchange=()=>{ replace.disabled=!(ack.checked && downloaded && check()); };
  replace.onclick=()=>{
    if (!downloaded || !ack.checked || !check()) return;
    const {base,data}=guard;
    try {
      const previous=readVaultLocal(base.uid);
      writeVaultLocal(base.uid,{data,base:previous.base,pending:Boolean(base.uid)});
    } catch { status.textContent='無法寫入本機，沒有覆蓋原帳本。'; return; }
    state.data=data;
    window.scheduleCloudSync?.();
    dialog.close(); closeBackupModal(); backToVaultHome();
    if (state.route==='home') render();
    alert(base.uid ? '已還原到本機帳本，請確認雲端同步狀態。' : '已還原到本機帳本。');
  };
  window.cancelVaultRestorePreview=()=>{request++;guard=null;if(dialog.open)dialog.close();};
  dialog.querySelector('[data-cancel]').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{if(!dialog.open)guard=null;});
  window.addEventListener('storage',e=>{if(dialog.open && guard && (e.key===guard.base.key || e.key===null)) check();});
})();
