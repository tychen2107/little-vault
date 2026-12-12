(() => {
  const sources = {
    stocks: { app: '股股有錢賺', path: '/gugu-stock/', category: 'invest', field: 'cost' },
    fx: { app: '亭有錢途', path: '/my-life-space/', category: 'deposit', field: 'amount' },
    funds: { app: '亭有錢途', path: '/my-life-space/', category: 'invest', field: 'cost' },
    policies: { app: '亭有錢途', path: '/my-life-space/', category: 'policy', field: 'paid' }
  };
  const el = id => document.getElementById(id);
  const dialog = el('vaultImport');
  let pending = null;
  let preview = null;

  function message(value) {
    el('vaultImportStatus').textContent = value;
  }

  function clearPreview() {
    preview = null;
    el('vaultImportRows').replaceChildren();
    el('vaultImportSave').hidden = true;
  }

  function stopPending() {
    if (!pending) return;
    clearInterval(pending.timer);
    pending.channel?.close();
    pending.popup?.close();
    if (pending.channel) localStorage.removeItem(pending.requestKey);
    pending = null;
  }

  window.openVaultImport = () => {
    el('vaultImportDate').max = todayStr();
    el('vaultImportDate').value = todayStr();
    clearPreview();
    message('');
    if (!dialog.open) dialog.showModal();
  };

  dialog.addEventListener('close', () => {
    stopPending();
    clearPreview();
  });
  el('vaultImportDate').addEventListener('input', () => {
    stopPending();
    clearPreview();
    message('');
  });

  const validDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
  const linkKey = (uid, source) => `little_vault_source_v1:${uid}:${source === 'stocks' ? source : 'fx'}`;

  window.requestVaultSource = source => {
    const account = window.vaultCloudIdentity?.();
    if (!account) return message('請先在小金庫登入 Google 帳號，並等待雲端資料載入。');
    const date = el('vaultImportDate').value;
    if (!validDate(date) || date > todayStr()) return message('請選擇今天或以前的有效日期。');
    stopPending();
    clearPreview();
    const token = crypto.randomUUID();
    const url = new URL(sources[source].path + 'index.html', location.origin);
    url.search = new URLSearchParams({ vaultRequest: token, asOf: date, vaultSource: source });
    const expires = Date.now() + 300000;
    const requestKey = `little_vault_request_v2:${token}`;
    let channel;
    if (typeof BroadcastChannel === 'function') {
      try {
        channel = new BroadcastChannel(requestKey);
        localStorage.setItem(requestKey, JSON.stringify({ source, date, expires }));
      } catch {
        channel?.close();
        channel = undefined;
      }
    }
    const popup = window.open(url, '_blank', 'popup,width=530,height=740');
    if (!popup && !channel) return message('請允許彈出式視窗後再試一次。');
    const request = { popup, channel, requestKey, source, token, date, account, expires };
    pending = request;
    if (channel) channel.onmessage = event => {
      if (event.origin === location.origin && pending === request) receiveSource(request, event.data);
    };
    request.timer = setInterval(() => {
      if (Date.now() < request.expires && (request.channel || !popup.closed)) return;
      // In older browsers, give a popup time to deliver its last message before clearing.
      if (!request.channel && Date.now() < request.expires && !request.closedAt) {
        request.closedAt = Date.now();
        return;
      }
      if (request.closedAt && Date.now() - request.closedAt < 1000) return;
      stopPending();
      message('連線已關閉或逾時，請重新開啟。');
    }, 500);
    message(`請在${sources[source].app}登入並驗證原帳號。`);
  };

  function validateRows(rows, source) {
    if (!Array.isArray(rows) || rows.length > 500) return false;
    const ids = new Set();
    for (const row of rows) {
      if (!row || typeof row.id !== 'string' || !row.id || row.id.length > 200 || ids.has(row.id) ||
          typeof row.name !== 'string' || row.name.length > 250 ||
          !/^[A-Z]{3,8}$/.test(row.currency) || row.currency === 'GOLD' ||
          (source === 'stocks' && row.currency !== 'TWD') ||
          (source === 'funds' && row.currency === 'TWD') ||
          (source === 'policies' && (row.currency === 'TWD' || row.id !== 'policy-total:' + row.currency ||
            !['active', 'ended', 'incomplete'].includes(row.status) ||
            (row.status === 'ended' && row.amount !== 0) ||
            (row.status === 'incomplete') !== (row.amount === null))) ||
          (row.amount !== null && (!Number.isFinite(row.amount) || row.amount < -1e-8))) return false;
      ids.add(row.id);
    }
    return source !== 'stocks' || rows.length === 1 && rows[0].id === 'stocks-total';
  }

  window.addEventListener('message', event => {
    if (!pending?.popup || event.origin !== location.origin || event.source !== pending.popup) return;
    receiveSource(pending, event.data);
  });

  function receiveSource(request, data) {
    if (!dialog.open || Date.now() >= request.expires || data?.type !== 'vault-source-v1' ||
        data.source !== request.source || data.token !== request.token || data.date !== request.date) return;
    stopPending();
    if (window.vaultCloudIdentity?.() !== request.account) return message('小金庫帳號已切換，請重新連線。');
    if (typeof data.uid !== 'string' || !data.uid || data.uid.length > 200 ||
        !validateRows(data.rows, request.source)) return message('來源資料格式不符，請確認來源 App 已更新。');
    const key = linkKey(request.account, request.source);
    const linked = localStorage.getItem(key);
    if (linked && linked !== data.uid) return message('目前驗證的來源帳號和已連結帳號不同。');
    preview = { ...request, uid: data.uid, key, rows: data.rows };
    drawRows(preview);
    const available = data.rows.some(row => row.amount !== null);
    message(!available ? '截至這天查無可帶入的紀錄。' : linked ? '勾選要帶入的項目，並選擇小金庫帳戶。' :
      '第一次帶入。儲存時會將這個來源帳號連結到目前的小金庫帳號。');
  }

  function assetSourceIds(item, source, uid, date) {
    const entry = getSortedHistory(item).find(record => record.date <= date &&
      record.source?.app === source && record.source.uid === uid && Array.isArray(record.source.ids));
    return entry?.source.ids ?? [];
  }

  function rememberedIds(item, source, uid) {
    return (item.history || []).flatMap(entry =>
      entry.source?.app === source && entry.source.uid === uid && Array.isArray(entry.source.ids) ? entry.source.ids : []);
  }

  function totalAccountName(source, row) {
    if (source === 'policies') return row.name;
    if (source === 'funds') return row.currency === 'USD' ? '美元基金合計' : `${row.currency} 基金合計`;
    return row.currency + ' 合計';
  }

  function drawRows(request) {
    const config = sources[request.source];
    const list = el('vaultImportRows');
    request.inputs = request.rows.map(row => {
      const block = document.createElement('div');
      block.className = 'rounded-xl border border-sky-100 p-3';
      const label = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.disabled = row.amount === null;
      check.checked = request.rows.length === 1 && !check.disabled && row.status !== 'ended';
      const suffix = row.amount === null ? '截至當日的紀錄不足' :
        `${row.currency} ${Math.max(0, row.amount).toLocaleString('zh-TW', {maximumFractionDigits: 8})}${row.status === 'ended' ? '（全部已解約）' : ''}`;
      label.append(check, document.createTextNode(` ${row.name} · ${suffix}`));
      block.append(label);
      const select = document.createElement('select');
      select.className = 'mt-2 w-full rounded-lg border border-sky-200 p-2';
      select.setAttribute('aria-label', `${row.name}要更新的小金庫帳戶`);
      if (!check.disabled) {
        select.add(new Option('請選擇帳戶', ''));
        if (request.source !== 'policies') select.add(new Option('建立一個獨立帳戶', 'new:single'));
        if (['fx', 'funds', 'policies'].includes(request.source)) {
          const title = totalAccountName(request.source, row);
          select.add(new Option(`建立新的「${title}」帳戶`, 'new:total'));
        }
        const candidates = state.data.assets.filter(item => item.currency === row.currency && item.category === config.category);
        for (const item of candidates) select.add(new Option(item.name, `id:${item.id}`));
        const remembered = candidates.filter(item => rememberedIds(item, request.source, request.uid).includes(row.id));
        if (remembered.length === 1) select.value = `id:${remembered[0].id}`;
        else if (request.source === 'policies' && !candidates.length) select.value = 'new:total';
        block.append(select);
      }
      list.append(block);
      return { row, check, select };
    });
    el('vaultImportSave').hidden = !request.rows.some(row => row.amount !== null);
  }

  function collectDestinations(request, assets) {
    const config = sources[request.source];
    const destinations = new Map();
    for (const { row, check, select } of request.inputs) {
      if (!check.checked || row.amount === null) continue;
      if (!select.value) throw new Error(`請選擇「${row.name}」要更新的帳戶。`);
      const item = select.value.startsWith('id:') ? assets.find(asset => asset.id === select.value.slice(3)) : null;
      if (select.value.startsWith('id:') && (!item || item.currency !== row.currency || item.category !== config.category)) {
        throw new Error('目標帳戶已變更，請重新帶入。');
      }
      const key = item?.id ?? (select.value === 'new:total' ? `total:${row.currency}` : `single:${row.id}`);
      const name = select.value === 'new:total' ? totalAccountName(request.source, row) : row.name;
      if (!destinations.has(key)) destinations.set(key, { item, currency: row.currency, name, rows: [] });
      destinations.get(key).rows.push(row);
    }
    if (!destinations.size) throw new Error('請至少勾選一筆。');
    for (const { item, rows } of destinations.values()) {
      if (assets.some(asset => asset !== item && rows.some(row => rememberedIds(asset, request.source, request.uid).includes(row.id)))) {
        throw new Error('勾選的來源已帶入另一個帳戶，請使用原配對，避免重複計入。');
      }
      const prev = item ? assetSourceIds(item, request.source, request.uid, request.date) : [];
      if (prev.some(id => !rows.some(row => row.id === id))) {
        throw new Error(`「${item.name}」是合計帳戶，請勾齊上次帶入的帳本。`);
      }
    }
    return destinations;
  }

  window.saveVaultImport = () => {
    const request = preview;
    if (!request || !dialog.open || window.vaultCloudIdentity?.() !== request.account ||
        (localStorage.getItem(request.key) || request.uid) !== request.uid) {
      return message('帳號或預覽已變更，請重新連線。');
    }
    const config = sources[request.source];
    const assets = structuredClone(state.data.assets);
    try {
      const destinations = collectDestinations(request, assets);
      if (request.source === 'policies') {
        for (const { item, rows, currency } of destinations.values()) {
          if (item?.policyEndedOn && item.policyEndedOn <= request.date && rows[0].status !== 'ended') {
            throw new Error(`「${item.name}」已手動標記全部解約，請先確認帳戶的解約日期。`);
          }
          const others = assets.filter(asset => asset !== item && asset.category === 'policy' &&
            asset.currency === currency && Number(getLatestEntry(asset, request.date)?.paid) > 0);
          if (others.length && !confirm(`同幣別還有這些保單帳戶：${others.map(asset => asset.name).join('、')}。若已包含在合計中，儲存會重複計入。確定繼續？`)) return;
        }
      }
      const lines = [...destinations.values()].map(({ item, rows, name, currency }) => {
        const replace = item?.history.some(entry => entry.date === request.date) ? '（更新當日紀錄）' : '';
        const sources = rows.length > 1 ? `｜來源：${rows.map(row => row.name).join('、')}` : '';
        return `${item?.name ?? name}：${currency} ${rows.reduce((total, row) => total + Math.max(0, row.amount), 0).toLocaleString('zh-TW')}${replace}${sources}`;
      });
      if (!confirm(`確認儲存 ${request.date} 的紀錄？\n\n${lines.join('\n')}`)) return;
      for (const { item, rows, name, currency } of destinations.values()) {
        const asset = item ?? { id: crypto.randomUUID(), category: config.category, currency, name, note: '', history: [] };
        if (!item) assets.push(asset);
        const index = asset.history.findIndex(entry => entry.date === request.date);
        const old = asset.history[index];
        const entry = {
          ...old, id: old?.id ?? crypto.randomUUID(), date: request.date, note: old?.note ?? '',
          [config.field]: rows.reduce((total, row) => total + Math.max(0, row.amount), 0),
          source: { app: request.source, uid: request.uid, ids: rows.map(row => row.id) }
        };
        if (request.source === 'policies') entry.allPoliciesEnded = rows[0].status === 'ended';
        if (index < 0) asset.history.push(entry);
        else asset.history[index] = entry;
      }
    } catch (error) {
      return message(error.message);
    }
    const oldAssets = state.data.assets;
    try {
      localStorage.setItem(request.key, request.uid);
      state.data.assets = assets;
      saveData();
    } catch {
      state.data.assets = oldAssets;
      return message('儲存未完成，請確認瀏覽器有足夠空間後再試。');
    }
    dialog.close();
    render();
  };
})();
