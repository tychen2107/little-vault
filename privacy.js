const legacyPinKey = 'little_vault_pin_hash_v1';
const vaultPinKey = 'little_vault_pin_v2';
const deviceKey = 'little_vault_device_v1';
const idleLimit = 5 * 60 * 1000;
const vaultElement = id => document.getElementById(id);
const lockScreen = vaultElement('privacyLock');
const pinInput = vaultElement('privacyPin');
const encoder = new TextEncoder();
let lastActivity = Date.now();
let unlockBusy = false;
let settingsBusy = false;
let pinFailures = 0;
let retryAt = 0;
let enrollmentRequest;
let recoverySession;

function hasPin() {
  return Boolean(localStorage.getItem(vaultPinKey) || localStorage.getItem(legacyPinKey));
}

function readDevice() {
  try {
    return JSON.parse(localStorage.getItem(deviceKey));
  } catch {
    return null;
  }
}

function encodeBytes(data) {
  return btoa(String.fromCharCode(...new Uint8Array(data)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomBytes(size) {
  return crypto.getRandomValues(new Uint8Array(size));
}

async function deriveVaultPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const hash = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', iterations: 210000, salt: new Uint8Array(salt)
  }, key, 256);
  return encodeBytes(hash);
}

async function saveVaultPin(pin, maySave = () => true) {
  const salt = [...randomBytes(16)];
  const hash = await deriveVaultPin(pin, salt);
  if (!maySave()) return false;
  localStorage.setItem(vaultPinKey, JSON.stringify({ salt, hash }));
  localStorage.removeItem(legacyPinKey);
  return true;
}

async function matchesVaultPin(pin) {
  const stored = localStorage.getItem(vaultPinKey);
  if (stored) {
    const { salt, hash } = JSON.parse(stored);
    return await deriveVaultPin(pin, salt) === hash;
  }
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode('lv_salt_' + pin));
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return hex === localStorage.getItem(legacyPinKey);
}

function updateLockButtonVisibility() {
  vaultElement('quickLockBtn').classList.toggle('hidden', !hasPin());
}

function showPinForm(focus) {
  vaultElement('unlockForm').hidden = false;
  vaultElement('privacyUsePin').hidden = true;
  if (focus) pinInput.focus();
}

function lockNow() {
  if (!hasPin() || lockScreen.open) return;
  closePinModal();
  vaultElement('renameAssetDialog').close();
  vaultElement('assetOrderDialog').close();
  vaultElement('vaultImport').close();
  vaultElement('historyNoteDialog').close();
  resetRecoveryForm();
  pinInput.value = '';
  vaultElement('privacyError').textContent = '';
  const numeric = Boolean(localStorage.getItem(vaultPinKey));
  pinInput.inputMode = numeric ? 'numeric' : 'text';
  if (numeric) pinInput.maxLength = 4;
  else pinInput.removeAttribute('maxlength');
  const canUseDevice = Boolean(readDevice() && window.PublicKeyCredential && window.isSecureContext);
  vaultElement('privacyBio').hidden = !canUseDevice;
  vaultElement('privacyUsePin').hidden = !canUseDevice;
  vaultElement('unlockForm').hidden = canUseDevice;
  document.documentElement.classList.add('privacy-conceal');
  lockScreen.showModal();
  // Keep the keyboard closed until the user taps the field.
  lockScreen.focus();
}

async function finishVaultUnlock() {
  resetRecoveryForm();
  pinFailures = 0;
  retryAt = 0;
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    lockScreen.classList.add('privacy-opening');
    await new Promise(resolve => setTimeout(resolve, 420));
    lockScreen.classList.remove('privacy-opening');
  }
  lastActivity = Date.now();
  pinInput.value = '';
  document.documentElement.classList.remove('privacy-conceal');
  lockScreen.close();
}

async function handleUnlock(event) {
  event.preventDefault();
  if (unlockBusy || recoverySession || !lockScreen.open) return;
  await runVaultUnlock(async () => {
    if (Date.now() < retryAt) throw { vaultMessage: '請等 30 秒再試一次' };
    const pin = pinInput.value;
    pinInput.value = '';
    if (!await matchesVaultPin(pin)) {
      pinFailures++;
      if (pinFailures >= 5) {
        retryAt = Date.now() + 30000;
        pinFailures = 0;
        throw { vaultMessage: '輸入錯誤達 5 次，請等 30 秒再試' };
      }
      throw { vaultMessage: '密碼不正確，請再試一次' };
    }
  }, '暫時無法驗證密碼');
}

async function runVaultUnlock(verify, fallback) {
  unlockBusy = true;
  vaultElement('privacyError').textContent = '';
  try {
    await verify();
    await finishVaultUnlock();
  } catch (error) {
    showPinForm(false);
    vaultElement('privacyError').textContent = error.vaultMessage || fallback;
  } finally {
    unlockBusy = false;
  }
}

function openPinModal() {
  const enabled = hasPin();
  const device = readDevice();
  vaultElement('pinStatusText').textContent = enabled
    ? '已啟用隱私鎖，閒置 5 分鐘自動上鎖。更改設定時請先輸入原密碼。'
    : '設定四位數 PIN 後即可使用隱私鎖，並選擇啟用指紋／裝置驗證。';
  vaultElement('oldPinWrap').classList.toggle('hidden', !enabled);
  vaultElement('oldPinInput').inputMode = localStorage.getItem(vaultPinKey) ? 'numeric' : 'text';
  vaultElement('removePinBtn').classList.toggle('hidden', !enabled);
  const setup = vaultElement('deviceSetup');
  setup.hidden = !enabled || (!device && !(window.PublicKeyCredential && window.isSecureContext));
  setup.textContent = device ? '停用指紋／裝置驗證' : '啟用指紋／裝置驗證';
  vaultElement('pinModalError').classList.add('hidden');
  const modal = vaultElement('pinModal');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  window.lucide?.createIcons();
}

function closePinModal() {
  enrollmentRequest?.abort();
  const modal = vaultElement('pinModal');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
  modal.querySelector('form').reset();
}

function showPinStatus(message) {
  const status = vaultElement('pinModalError');
  status.textContent = message;
  status.classList.remove('hidden');
}

async function updateVaultSettings(action) {
  if (settingsBusy || lockScreen.open) return;
  settingsBusy = true;
  const currentPin = vaultElement('oldPinInput').value;
  const newPin = vaultElement('newPinInput').value;
  const confirmation = vaultElement('confirmPinInput').value;
  try {
    if (hasPin() && (!currentPin || !await matchesVaultPin(currentPin))) {
      return showPinStatus('請輸入正確的目前密碼');
    }
    if (vaultElement('pinModal').classList.contains('hidden')) return;
    await action(newPin, confirmation);
  } catch {
    if (!vaultElement('pinModal').classList.contains('hidden')) {
      showPinStatus('設定未完成，請再試一次');
    }
  } finally {
    settingsBusy = false;
  }
}

function handleSavePin(event) {
  event.preventDefault();
  return updateVaultSettings(async (pin, confirmation) => {
    if (!/^[0-9]{4}$/.test(pin)) return showPinStatus('請輸入四位數 PIN');
    if (pin !== confirmation) return showPinStatus('兩次輸入的 PIN 不一致');
    await saveVaultPin(pin);
    lastActivity = Date.now();
    updateLockButtonVisibility();
    closePinModal();
    openPinModal();
    showPinStatus('PIN 已儲存');
  });
}

function handleRemovePin() {
  return updateVaultSettings(() => {
    localStorage.removeItem(deviceKey);
    localStorage.removeItem(legacyPinKey);
    localStorage.removeItem(vaultPinKey);
    pinFailures = 0;
    retryAt = 0;
    updateLockButtonVisibility();
    closePinModal();
  });
}

function configureDevice() {
  return updateVaultSettings(async () => {
    if (!hasPin()) return;
    if (readDevice()) {
      localStorage.removeItem(deviceKey);
      vaultElement('oldPinInput').value = '';
      openPinModal();
      showPinStatus('已停用指紋／裝置驗證');
      return;
    }
    if (!await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()) {
      return showPinStatus('此瀏覽器或裝置目前無法使用裝置驗證');
    }
    if (vaultElement('pinModal').classList.contains('hidden')) return;
    const request = new AbortController();
    enrollmentRequest = request;
    try {
      const credential = await navigator.credentials.create({
        signal: request.signal,
        publicKey: {
          challenge: randomBytes(32),
          rp: { name: '小金庫' },
          user: { id: randomBytes(32), name: 'little-vault-local', displayName: '小金庫' },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: {
            authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged'
          },
          timeout: 60000,
          attestation: 'none'
        }
      });
      const key = credential?.response.getPublicKey();
      if (!key) throw new Error('Missing public key');
      if (request.signal.aborted || !hasPin()) return;
      localStorage.setItem(deviceKey, JSON.stringify({
        id: [...new Uint8Array(credential.rawId)], key: [...new Uint8Array(key)]
      }));
      vaultElement('oldPinInput').value = '';
      openPinModal();
      showPinStatus('已啟用指紋／裝置驗證');
    } finally {
      enrollmentRequest = undefined;
    }
  });
}

// WebAuthn supplies an ASN.1 DER pair. Web Crypto expects two fixed-width integers.
function signatureToRaw(signature) {
  const bytes = new Uint8Array(signature);
  if (bytes[0] !== 0x30 || bytes[1] !== bytes.length - 2) throw new Error('Invalid signature');
  const result = new Uint8Array(64);
  let offset = 2;
  for (const slot of [0, 32]) {
    const size = bytes[offset + 1];
    if (bytes[offset] !== 2 || !size || size > 33 || offset + 2 + size > bytes.length) {
      throw new Error('Invalid signature integer');
    }
    const value = bytes.slice(offset + 2, offset + 2 + size);
    if (size === 33 && value[0] !== 0) throw new Error('Invalid signature integer');
    const normalized = value.slice(-32);
    result.set(normalized, slot + 32 - normalized.length);
    offset += 2 + size;
  }
  if (offset !== bytes.length) throw new Error('Invalid signature length');
  return result;
}

async function verifyDeviceCredential() {
  const device = readDevice();
  if (!device) throw new Error('Missing credential');
  const challenge = randomBytes(32);
  const credential = await navigator.credentials.get({
    publicKey: {
      challenge, allowCredentials: [{ type: 'public-key', id: new Uint8Array(device.id) }],
      userVerification: 'required', timeout: 60000
    }
  });
  const response = credential.response;
  const client = JSON.parse(new TextDecoder().decode(response.clientDataJSON));
  const auth = new Uint8Array(response.authenticatorData);
  const rpHash = await crypto.subtle.digest('SHA-256', encoder.encode(location.hostname));
  if (client.type !== 'webauthn.get' || client.origin !== location.origin || client.crossOrigin ||
      client.challenge !== encodeBytes(challenge) ||
      encodeBytes(credential.rawId) !== encodeBytes(device.id) ||
      auth.length < 37 || (auth[32] & 5) !== 5 ||
      encodeBytes(auth.slice(0, 32)) !== encodeBytes(rpHash)) {
    throw new Error('Invalid assertion');
  }
  const clientHash = new Uint8Array(await crypto.subtle.digest('SHA-256', response.clientDataJSON));
  const signed = new Uint8Array(auth.length + clientHash.length);
  signed.set(auth);
  signed.set(clientHash, auth.length);
  const key = await crypto.subtle.importKey(
    'spki', new Uint8Array(device.key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']
  );
  if (!await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' }, key, signatureToRaw(response.signature), signed
  )) throw new Error('Invalid signature');
}

function unlockWithDevice() {
  if (!unlockBusy && !recoverySession && lockScreen.open) {
    return runVaultUnlock(verifyDeviceCredential, '裝置驗證未完成，請重試或使用 PIN');
  }
}

function resetRecoveryForm() {
  recoverySession = undefined;
  const form = vaultElement('recoveryForm');
  form.reset();
  form.hidden = true;
  vaultElement('privacyRecover').hidden = false;
  vaultElement('privacyHint').textContent = '請驗證身分以查看資產明細';
}

function cancelVaultRecovery() {
  if (unlockBusy) return;
  resetRecoveryForm();
  vaultElement('privacyError').textContent = '';
  showPinForm(true);
  vaultElement('privacyBio').hidden = !(readDevice() && window.PublicKeyCredential && window.isSecureContext);
}

async function recoverVaultPin() {
  if (unlockBusy || !lockScreen.open || recoverySession) return;
  const errorText = vaultElement('privacyError');
  errorText.textContent = '';
  if (!window.verifyVaultCloudAccount) {
    errorText.textContent = 'Google 帳號驗證目前無法連線，請確認網路後再試。';
    return;
  }
  unlockBusy = true;
  try {
    const currentAccount = await window.verifyVaultCloudAccount();
    recoverySession = { currentAccount, expiresAt: Date.now() + 5 * 60000 };
    vaultElement('privacyBio').hidden = true;
    vaultElement('privacyUsePin').hidden = true;
    vaultElement('privacyRecover').hidden = true;
    vaultElement('unlockForm').hidden = true;
    vaultElement('recoveryForm').hidden = false;
    vaultElement('privacyHint').textContent = 'Google 帳號已驗證，請設定新的四位數 PIN。';
    vaultElement('recoveryPin').focus();
  } catch (error) {
    errorText.textContent = error.vaultMessage || 'Google 帳號驗證未完成，請再試一次。';
  } finally {
    unlockBusy = false;
  }
}

async function resetVaultPin(event) {
  event.preventDefault();
  if (unlockBusy || !lockScreen.open || !recoverySession) return;
  const session = recoverySession;
  const canReset = () => lockScreen.open && recoverySession === session &&
    Date.now() < session.expiresAt && session.currentAccount();
  const errorText = vaultElement('privacyError');
  const pin = vaultElement('recoveryPin').value;
  const confirmation = vaultElement('recoveryConfirm').value;
  if (!/^[0-9]{4}$/.test(pin) || pin !== confirmation) {
    errorText.textContent = '請確認兩次輸入的四位數 PIN 相同。';
    return;
  }
  unlockBusy = true;
  try {
    if (!canReset() || !await saveVaultPin(pin, canReset)) {
      resetRecoveryForm();
      showPinForm(false);
      errorText.textContent = '驗證已逾時或帳號狀態有變更，請重新驗證。';
      return;
    }
    await finishVaultUnlock();
  } catch {
    errorText.textContent = '暫時無法儲存新 PIN，請再試一次。';
  } finally {
    unlockBusy = false;
  }
}

function checkVaultIdle() {
  if (Date.now() - lastActivity >= idleLimit) lockNow();
}

for (const type of ['pointerdown', 'keydown', 'input', 'scroll']) {
  document.addEventListener(type, event => {
    if (!event.isTrusted || lockScreen.open) return;
    checkVaultIdle();
    if (!lockScreen.open) lastActivity = Date.now();
  }, { capture: true, passive: true });
}
setInterval(checkVaultIdle, 1000);
document.addEventListener('visibilitychange', checkVaultIdle);
window.addEventListener('pageshow', checkVaultIdle);
lockScreen.addEventListener('cancel', event => event.preventDefault());
if (hasPin()) lockNow();
document.documentElement.classList.remove('privacy-boot');
