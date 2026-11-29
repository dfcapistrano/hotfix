// Captura de teclado por um <input> invisível. Ler o texto pelo evento
// `input` (e não por keydown) faz teclas mortas funcionarem: em ABNT2 e
// US-Internacional, aspas, til e circunflexo só viram caractere na tecla
// seguinte. keydown/keyup ficam só para a telemetria anti-bot.

const TEXT_INPUT = /^(insertText|insertCompositionText|insertFromComposition|deleteCompositionText)$/;

export function createInput(el, h) {
  let composing = false;

  const flush = () => {
    const text = el.value;
    if (!text) return;
    el.value = '';
    h.onText(text, performance.now());
  };

  el.addEventListener('keydown', (e) => {
    h.onKeyDown(e);
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      // Sem isto o mesmo toque sobe até o document e desfaz a pausa.
      e.stopPropagation();
      e.preventDefault();
      h.onEscape();
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      h.onRelease();
    } else if (e.key === 'Tab' || e.key === 'Enter') {
      e.preventDefault();
    }
  });
  el.addEventListener('keyup', (e) => h.onKeyUp(e));

  el.addEventListener('beforeinput', (e) => {
    if (e.inputType && !TEXT_INPUT.test(e.inputType)) {
      e.preventDefault();
      if (/Paste|Drop/.test(e.inputType)) h.onPaste();
    }
  });
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    h.onPaste();
  });
  el.addEventListener('drop', (e) => e.preventDefault());

  el.addEventListener('compositionstart', () => {
    composing = true;
  });
  el.addEventListener('compositionend', () => {
    composing = false;
    setTimeout(flush, 0);
  });
  el.addEventListener('input', (e) => {
    if (!e.isTrusted) {
      el.value = '';
      h.onUntrusted();
      return;
    }
    if (composing || e.isComposing) return;
    flush();
  });
  el.addEventListener('blur', () => h.onBlur());

  return {
    focus: () => el.focus({ preventScroll: true }),
    reset: () => {
      el.value = '';
      composing = false;
    },
  };
}
