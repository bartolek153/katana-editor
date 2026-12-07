/**
 * Transições combinadas no protótipo: curtas (~0,2 s), entradas em cascata, seletor sobe de baixo,
 * menu cai de cima. O Reanimated desliga tudo quando o Android está com "remover animações".
 */
import { Easing, FadeIn, FadeInDown, FadeInRight, FadeInUp, FadeOut, LinearTransition } from 'react-native-reanimated';

export const EASE = Easing.bezier(0.2, 0.7, 0.2, 1);

/** Item que entra subindo 10 px, com atraso em cascata. */
export const enterItem = (i: number, step = 30, max = 300) =>
  FadeInDown.withInitialValues({ opacity: 0, transform: [{ translateY: 10 }] })
    .duration(260)
    .delay(Math.min(i * step, max))
    .easing(EASE);

/** Folha (seletor de tipo) que sobe de baixo. */
export const sheetIn = FadeInDown.withInitialValues({ opacity: 0, transform: [{ translateY: 32 }] })
  .duration(260)
  .easing(EASE);
export const sheetOut = FadeOut.duration(150);

/** Menu suspenso que cai 8 px. */
export const dropIn = FadeInUp.withInitialValues({ opacity: 0, transform: [{ translateY: -8 }] }).duration(180);
export const dropOut = FadeOut.duration(120);

export const fadeIn = FadeIn.duration(180);

/** Pedais trocando de lugar quando a CHAIN muda. */
export const reorder = LinearTransition.duration(240).easing(EASE);

/** Conteúdo da aba desliza 28 px na direção da navegação (dir 1 = veio da direita). */
export const tabIn = (dir: number) =>
  FadeInRight.withInitialValues({ opacity: 0, transform: [{ translateX: 28 * dir }] })
    .duration(240)
    .easing(EASE);
