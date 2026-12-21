// Load once as a deferred same-origin external script on the administrator models page.
export const modelManagementScript = String.raw`
(() => {
  let activePicker = null;
  for (const root of document.querySelectorAll('[data-model-management]')) {
    for (const reasoning of root.querySelectorAll('[data-model-reasoning]')) {
      const select = reasoning.querySelector('select');
      const sync = () => {
        const grades = new Set(Array.from(reasoning.querySelectorAll('input:checked'), (input) => input.value));
        for (const option of select.options) option.disabled = option.value !== 'default' && !grades.has(option.value);
        if (select.selectedOptions[0]?.disabled) select.value = 'default';
      };
      reasoning.addEventListener('change', sync);
      sync();
    }
    const trigger = root.querySelector('[data-model-discover]');
    const dialog = root.querySelector('dialog');
    const form = dialog.querySelector('[data-model-picker-form]');
    const search = dialog.querySelector('[data-model-search]');
    const list = dialog.querySelector('[data-model-candidates]');
    const status = dialog.querySelector('[data-model-discovery-status]');
    const selectedCount = dialog.querySelector('[data-model-selection-count]');
    const selectVisible = dialog.querySelector('[data-model-select-visible]');
    const clear = dialog.querySelector('[data-model-clear]');
    const confirm = dialog.querySelector('[data-model-confirm]');
    const retry = dialog.querySelector('[data-model-retry]');
    const joined = new Set(JSON.parse(root.dataset.modelSelected));
    let generation = 0;
    let controller;
    let ready = false;
    let submitting = false;
    let candidates = [];
    function updateSelection() {
      const chosen = candidates.filter(({ input }) => input.checked && !input.disabled).length;
      selectedCount.textContent = '已选 ' + chosen + ' 个';
      confirm.textContent = chosen ? '加入已选模型（' + chosen + '）' : '加入已选模型';
      confirm.disabled = !ready || submitting || chosen === 0;
      clear.disabled = !ready || chosen === 0;
      selectVisible.disabled = !ready || !candidates.some(({ row, input }) => !row.hidden && !input.disabled);
    }
    function filter() {
      const query = search.value.trim().toLocaleLowerCase();
      for (const item of candidates) item.row.hidden = !item.input.value.toLocaleLowerCase().includes(query);
      if (ready) {
        const visible = candidates.filter(({ row }) => !row.hidden).length;
        status.textContent = candidates.length === 0 ? '上游未返回可发现模型，可关闭后手动添加 ID。' :
          visible === 0 ? '没有匹配的模型，试试其他关键词。' : '显示 ' + visible + ' / ' + candidates.length + ' 个模型，已加入项不可重复选择。';
      }
      updateSelection();
    }
    function busy(value) {
      dialog.setAttribute('aria-busy', String(value));
      trigger.disabled = value;
      trigger.textContent = value ? '正在拉取…' : '拉取模型';
    }
    function invalidate() {
      generation++;
      controller?.abort();
      controller = undefined;
      busy(false);
      ready = false;
      submitting = false;
    }
    function close() {
      invalidate();
      if (dialog.open) dialog.close();
      if (activePicker?.dialog === dialog) activePicker = null;
      trigger.focus({ preventScroll: true });
    }
    function render(models) {
      const fragment = document.createDocumentFragment();
      const unique = new Set();
      candidates = [];
      for (const model of models) {
        if (unique.has(model.id)) continue;
        unique.add(model.id);
        const row = document.createElement('label');
        row.className = 'model-picker-item';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.name = 'selectedModel';
        input.value = model.id;
        input.checked = joined.has(model.id);
        input.disabled = input.checked;
        const id = document.createElement('code');
        id.textContent = model.id;
        row.append(input, id);
        if (input.disabled) {
          const badge = document.createElement('span');
          badge.className = 'badge';
          badge.textContent = '已加入';
          row.append(badge);
        }
        candidates.push({ row, input });
        fragment.append(row);
      }
      list.replaceChildren(fragment);
    }
    async function discover() {
      controller?.abort();
      const current = ++generation;
      controller = new AbortController();
      const signal = controller.signal;
      ready = false;
      submitting = false;
      candidates = [];
      list.replaceChildren();
      retry.hidden = true;
      status.textContent = '正在拉取上游模型…';
      form.elements.namedItem('revision').value = '';
      busy(true);
      updateSelection();
      let failureMessage = '模型拉取失败，请检查连接后重试。';
      try {
        const response = await fetch('/admin/settings/endpoints/discover', {
          method: 'POST', credentials: 'same-origin', redirect: 'error', signal,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: new URLSearchParams({ endpoint: root.dataset.endpoint }),
        });
        if (current !== generation || !dialog.open) return;
        if (!response.ok) {
          failureMessage = response.status === 409 ? '端点配置已更新，请刷新页面后重新拉取。' :
            response.status === 401 || response.status === 403 ? '登录已失效或无权访问，请刷新页面后重新登录。' :
            '模型拉取失败，请检查端点配置后重试。';
          throw new Error(failureMessage);
        }
        const data = await response.json();
        if (current !== generation || !dialog.open) return;
        if (data.endpoint !== root.dataset.endpoint || typeof data.revision !== 'string' || !data.revision ||
            !Array.isArray(data.models) || !data.models.every((model) => model && typeof model.id === 'string' &&
              model.id.length > 0 && model.id.length <= 512 && model.id === model.id.trim() && !/[\u0000-\u001f\u007f-\u009f]/.test(model.id))) {
          failureMessage = '模型拉取失败，网关返回的目录格式无效。';
          throw new Error(failureMessage);
        }
        render(data.models);
        form.elements.namedItem('revision').value = data.revision;
        ready = true;
        busy(false);
        filter();
      } catch {
        if (current !== generation || !dialog.open || signal.aborted) return;
        busy(false);
        retry.hidden = false;
        status.textContent = failureMessage;
        updateSelection();
      }
    }
    trigger.addEventListener('click', () => {
      if (dialog.open) return;
      activePicker?.close();
      activePicker = { dialog, close };
      search.value = '';
      dialog.showModal();
      search.focus();
      discover();
    });
    for (const button of dialog.querySelectorAll('[data-model-close]')) button.addEventListener('click', close);
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      invalidate();
      if (activePicker?.dialog === dialog) activePicker = null;
      trigger.focus({ preventScroll: true });
    });
    search.addEventListener('input', filter);
    list.addEventListener('change', updateSelection);
    retry.addEventListener('click', discover);
    selectVisible.addEventListener('click', () => {
      for (const { row, input } of candidates) if (!row.hidden && !input.disabled) input.checked = true;
      updateSelection();
    });
    clear.addEventListener('click', () => {
      for (const { input } of candidates) if (!input.disabled) input.checked = false;
      updateSelection();
    });
    form.addEventListener('submit', (event) => {
      if (!ready || submitting || !candidates.some(({ input }) => input.checked && !input.disabled)) {
        event.preventDefault();
        return;
      }
      submitting = true;
      confirm.disabled = true;
      confirm.textContent = '正在加入…';
    });
    window.addEventListener('pagehide', invalidate);
  }
})();
`;
