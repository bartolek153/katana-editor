/**
 * Proteção contra o amp que cai ao ligar o áudio (visto em 17/12: desconecta 0,2–0,4 s depois de a captura
 * começar, volta, cai de novo e na 3ª vez a escrita USB trava até tirar o cabo). Se o USB some logo depois de
 * ligar a captura, conta uma queda; com CAPTURE_DROPS_MAX queda(s) a captura deixa de ser religada sozinha até o
 * usuário pedir de novo (`retryCapture`). O editor (MIDI) continua funcionando.
 */
export const CAPTURE_DROP_WINDOW_MS = 3000;
export const CAPTURE_DROPS_MAX = 1;
export const CAPTURE_BLOCKED_MSG =
  'O amp desconectou ao ligar o áudio USB. A captura foi pausada para não derrubar o editor. ' +
  'Confira o cabo (de preferência curto) e a bateria do celular, e toque em Tentar de novo.';

/** Puro (testado): nova contagem de quedas após o USB fechar `closedAt` ms, com a captura ligada em `startedAt`. */
export function countDrop(drops: number, startedAt: number | null, closedAt: number): number {
  // captura não estava ligada (ex.: 2º aviso de fechamento da mesma queda: leitura + DETACHED): mantém a conta
  if (startedAt === null) return drops;
  return closedAt - startedAt <= CAPTURE_DROP_WINDOW_MS ? drops + 1 : 0;
}
