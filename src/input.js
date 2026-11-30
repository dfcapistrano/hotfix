// Captura de teclado por um <input> invisível. Ler o texto pelo evento
// `input` (e não por keydown) faz teclas mortas funcionarem: em ABNT2 e
// US-Internacional, aspas, til e circunflexo só viram caractere na tecla
// seguinte. keydown/keyup ficam para a telemetria anti-bot e para a hora da
// tecla: o texto é entregue com o instante em que a tecla foi apertada, que
// em máquina lenta é bem antes de o navegador conseguir despachar o evento.

const TEXT_INPUT = /^(insertText|insertCompositionText|insertFromComposition|deleteCompositionText)$/;

export function createInput(el, h) {
  let composing = false;
  let keyAt = null; // hora da última tecla apertada que ainda não virou texto

  const flush = (t) => {
    const text = el.value;
    if (!text) return;
    el.value = '';
    h.onText(text, t);
  };

  el.addEventListener('keydown', (e) => {
    h.onKeyDown(e);
    if (e.isTrusted) keyAt = e.timeStamp;
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      // Sem isto o mesmo toque sobe até o document e desfaz a pausa.
      e.stopPropagation();
      e.preventDefault();
      h.onEscape(e.timeStamp);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      h.onRelease(e.timeStamp);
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
    setTimeout(() => flush(performance.now()), 0);
  });
  el.addEventListener('input', (e) => {
    if (!e.isTrusted) {
      el.value = '';
      h.onUntrusted();
      return;
    }
    if (composing || e.isComposing) return;
    // Teclado virtual e ditado mandam texto sem keydown: vale a hora do evento.
    flush(keyAt !== null && e.timeStamp - keyAt < 1000 ? keyAt : e.timeStamp);
    keyAt = null;
  });
  el.addEventListener('blur', () => h.onBlur());

  return {
    focus: () => el.focus({ preventScroll: true }),
    reset: () => {
      el.value = '';
      composing = false;
      keyAt = null;
    },
  };
}
