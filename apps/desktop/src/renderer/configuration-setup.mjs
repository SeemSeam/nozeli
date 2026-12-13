export function mountConfiguration({document, invoke, onInitialized = () => {}, onError = () => {}, autoOpen = true}) {
  const $ = id => document.getElementById(id);
  const dialog = $('configuration-setup');
  const independent = $('configuration-independent'), cancel = $('configuration-cancel');
  const initialize = $('settings-initialize'), retry = $('settings-config-retry');
  const connection = $('settings-initialization').querySelector('[data-settings-jump]');
  let initialized = false, busy = false, demo = false;
  function present(message, failed = false) {
    $('settings-initialization-status').textContent = message;
    initialize.hidden = busy || initialized || failed || demo;
    retry.hidden = !failed;
    connection.hidden = !initialized || demo;
    independent.disabled = busy || initialized || demo;
    cancel.disabled = busy;
  }
  function open() {
    if (!busy && !demo && !initialized && !dialog.open) dialog.showModal();
  }
  async function readStatus() {
    if (busy) return initialized;
    busy = true;
    present('正在读取初始化状态…');
    try {
      const result = await invoke('config.status', {});
      if (!result.ok) throw Error(result.error.message);
      initialized = result.value.initialized === true;
      demo = result.value.demo === true;
      busy = false;
      $('configuration-status').textContent = '';
      present(demo ? '演示项目不修改真实配置。' : initialized ? '独立配置已初始化。' : '尚未初始化。');
      if (autoOpen) open();
    } catch (error) {
      busy = false;
      present(error.message, true);
      $('configuration-status').textContent = error.message;
      if (autoOpen) open();
      onError(error);
    }
    return initialized;
  }
  independent.onclick = async () => {
    if (busy || initialized || demo) return;
    busy = true;
    present('正在建立 Nozeli 独立配置…');
    $('configuration-status').textContent = '正在建立 Nozeli 独立配置…';
    try {
      const result = await invoke('config.initialize', {mode:'independent', includeApiKeys:false});
      if (!result.ok) throw Error(result.error.message);
      if (result.value.initialized !== true) throw Error('配置初始化尚未完成。');
    } catch (error) {
      busy = false;
      $('configuration-status').textContent = error.message;
      present(error.message);
      onError(error);
      return;
    }
    initialized = true;
    busy = false;
    present('独立配置已初始化。');
    dialog.close();
    try { await onInitialized(); } catch (error) { onError(error); }
  };
  retry.onclick = readStatus;
  cancel.onclick = () => { if (!busy) dialog.close(); };
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  const ready = readStatus();
  return {ready, open, refresh:readStatus, get initialized() { return initialized; }};
}
