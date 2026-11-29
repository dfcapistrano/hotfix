// Ajustes do site. Troque os valores antes de publicar.
export const CONFIG = {
  // Link do "Pague um café" (Buy Me a Coffee, Ko-fi, Pix etc.).
  supportUrl: 'https://buymeacoffee.com/SEU_USUARIO',
  // Endereço público do jogo, usado no texto de compartilhar. Vazio = endereço atual.
  siteUrl: '',
  // ?debug=1 mostra as métricas anti-bot na tela de resultado. Só na máquina
  // de desenvolvimento: em produção isso ensinaria a calibrar um bot.
  debug: ['localhost', '127.0.0.1'].includes(globalThis.location?.hostname) && new URLSearchParams(globalThis.location.search).has('debug'),
};
