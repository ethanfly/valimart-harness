// Served by main at /admin/share-management.js with admin-only script-src self.
export const shareManagementScript = String.raw`
(() => {
  for (const form of document.querySelectorAll('[data-skill-editor]')) {
    const input = form.querySelector('[data-skill-file]');
    const content = form.elements.namedItem('content');
    const name = form.elements.namedItem('name');
    const status = form.querySelector('[data-file-status]');
    const submit = form.querySelector('button[type="submit"]');
    let generation = 0;
    let blocked = false;
    form.addEventListener('submit', (event) => {
      if (blocked) {
        event.preventDefault();
        status.textContent = '请等待文件读取完成，或重新选择有效的 Markdown 文件。';
      }
    });
    content.addEventListener('input', () => {
      if (!blocked) return;
      ++generation;
      input.value = '';
      blocked = false;
      submit.disabled = false;
      status.textContent = '已改为手动编辑，请检查后保存。';
    });
    input.addEventListener('change', async () => {
      const current = ++generation;
      const file = input.files[0];
      blocked = false;
      submit.disabled = false;
      status.textContent = '';
      if (!file) return;
      blocked = true;
      submit.disabled = true;
      if (!/\.md$/i.test(file.name) || file.size > 128 * 1024) {
        status.textContent = '请选择不超过 128 KiB 的 .md 文件。原有内容未更改。';
        return;
      }
      status.textContent = '正在读取文件…';
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        if (current !== generation) return;
        if (!text.trim() || text.length > 32768) {
          status.textContent = '技能内容不能为空，且不能超过 32,768 个字符。原有内容未更改。';
          return;
        }
        content.value = text;
        if (!name.value) name.value = file.name.replace(/\.md$/i, '').replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^[^a-zA-Z0-9]+/, '').slice(0, 64);
        blocked = false;
        submit.disabled = false;
        status.textContent = '已读取 ' + file.name + '，请检查后保存。';
      } catch {
        if (current !== generation) return;
        status.textContent = '读取失败，请选择 UTF-8 Markdown 文件。原有内容未更改。';
      }
    });
  }
})();
`;
