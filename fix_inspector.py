with open("src/main.ts", "r", encoding="utf-8") as f:
    code = f.read()

# Знаходимо початок обробника aiApplyBtn
start_idx = code.find("aiApplyBtn.addEventListener('click', async () => {")
end_idx = code.find("// Завантажуємо базову картку", start_idx)

if start_idx != -1 and end_idx != -1:
    new_handler = """aiApplyBtn.addEventListener('click', async () => {
    if (!selectedElement || !aiPromptInput.value.trim()) return;
    const selectorText = aiTargetLabel.innerText.replace('Виділено: ', '').trim();
    const promptText = aiPromptInput.value.trim();

    aiStatusText.style.color = '#38bdf8';
    aiStatusText.innerText = '⏳ Запит до Ollama...';

    try {
      const response = await fetch('http://localhost:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'qwen2.5-coder:14b',
          prompt: `You are an expert CSS engine. Output RAW CSS properties only for element "${selectorText}". No markdown, no selector brackets, no explanations, no backticks.
Task: ${promptText}
Example output:
background: rgba(15, 23, 42, 0.95) !important; border: 2px solid #38bdf8 !important; border-radius: 16px !important;`,
          stream: false
        })
      });

      if (!response.ok) {
        throw new Error(`Ollama HTTP ${response.status}`);
      }

      const data = await response.json();
      let raw = (data.response || '').trim();
      
      // Очищення від можливих markdown тегів
      raw = raw.replace(/```css/gi, '').replace(/```/gi, '').trim();
      
      // Якщо модель згенерувала блок із дужками, витягуємо нутрощі
      if (raw.includes('{') && raw.includes('}')) {
        const m = raw.match(/\\{([^}]+)\\}/);
        if (m) raw = m[1].trim();
      }

      if (!raw) {
        aiStatusText.style.color = '#f87171';
        aiStatusText.innerText = '❌ Модель повернула порожню відповідь.';
        return;
      }

      // Гарантоване пряме застосування інлайн-стилів на виділений елемент
      const rules = raw.split(';').map(r => r.trim()).filter(r => r.length > 0);
      rules.forEach(rule => {
        const parts = rule.split(':');
        if (parts.length >= 2) {
          const prop = parts[0].trim();
          const val = parts.slice(1).join(':').replace('!important', '').trim();
          selectedElement!.style.setProperty(prop, val, 'important');
        }
      });

      // Збереження у файл через локальний скрипт
      const fullCssRule = `${selectorText} {\\n  ${rules.join(';\\n  ')};\\n}`;
      try {
        await fetch('http://127.0.0.1:8899/api/save-style', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ css: fullCssRule })
        });
      } catch (err) {
        console.warn('Сервер збереження недоступний:', err);
      }

      aiStatusText.style.color = '#34d399';
      aiStatusText.innerText = `✅ Застосовано: ${raw.slice(0, 45)}...`;
      aiPromptInput.value = '';
    } catch (err: any) {
      aiStatusText.style.color = '#f87171';
      aiStatusText.innerText = `❌ Помилка: ${err.message || err}`;
    }
  });

  """
    code = code[:start_idx] + new_handler + code[end_idx:]
    with open("src/main.ts", "w", encoding="utf-8") as f:
        f.write(code)
    print("✅ Оновлено надійний інжектор стилів!")
else:
    print("Не знайдено блок інспектора в main.ts")
