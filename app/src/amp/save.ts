/**
 * Gravar o patch temporário num canal (PATCH_WRITE), na mesma sequência do BTS. Sem React (testável).
 *
 * O que o BTS faz ao clicar WRITE (local/bts_extract/html/js/businesslogic/bts/):
 *  - patch_controller.js:131-142  lê nome e destino do diálogo e chama sendPatchName + writePatch.
 *  - patch_controller.js:324-328  sendPatchName: DT1 20 00 00 00 = nome (ASCII, 16, completado com espaço).
 *  - patch_controller.js:359-391  writePatch: DT1 7F 00 01 04 = 00 nn (nn = nº do patch: 0 PANEL, 1-4 A, 5-8 B)
 *                                 e espera o amp mandar um DT1 em 7F 00 01 04 (util.js:72, prazo de 15 s,
 *                                 product_setting.js:22). Sem resposta = erro de comunicação.
 *  - patch_controller.js:335-357  depois: sendCommandExport(false, true, true, nn) = DT1 7F 01 01 09 = 01
 *                                 (PREVIEW_MUTE) e DT1 7F 01 01 0A = 40 nn (EXPORT; 0x40 = desmutar), e
 *                                 espera o DT1 de resposta em 7F 01 01 0A.
 *  - patch_controller.js:371      por fim seleciona o patch gravado (PATCH_SELECT 7F 00 01 00 = 00 nn).
 *  - midi_observe_controller.js:41-47  ao receber o DT1 do PATCH_WRITE, 500 ms depois relê os nomes de
 *                                 todos os patches e o patch temporário.
 * O BTS não manda nada para "descartar edições": o jeito é selecionar o patch de novo (ver selectPatch).
 */
import { Reader } from './patch';
import { ADDR, NAME_LEN, nameFromBytes, nameToBytes, patchNameAddr } from '../protocol/katana';
import { Addr, addOffset, nibble, u32 } from '../protocol/sysex';

/** Prazo de resposta do BTS (ProductSetting.timeout = 15 s). */
export const CMD_TIMEOUT_MS = 15000;

export type SaveAmp = Reader & {
  write(addr: Addr, data: readonly number[]): Promise<void>;
  writeAndWait(addr: Addr, data: readonly number[], timeoutMs: number): Promise<number[]>;
};

export type SaveResult = {
  /** O canal gravado tem o mesmo nome e AMP que o som atual tinha (releitura RQ1). */
  verified: boolean;
  name: string;
};

/** Mensagens DT1 da gravação, na ordem (endereço, dados). Usado pelos testes e pela documentação. */
export function saveSteps(patch: number, name: string): { addr: Addr; data: number[]; wait: boolean }[] {
  return [
    { addr: ADDR.tempName, data: nameToBytes(name), wait: false },
    { addr: ADDR.patchWrite, data: [0x00, patch], wait: true },
    { addr: ADDR.previewMute, data: [0x01], wait: false },
    { addr: ADDR.exportCmd, data: [0x40, patch], wait: true },
    { addr: ADDR.patchSelect, data: [0x00, patch], wait: false },
  ];
}

const AMP_BLOCK: [Addr, number] = [ADDR.amp, 10];

/** Mesmo endereço, mas dentro do patch gravado n em vez do temporário. */
function inStored(addr: Addr, patch: number): Addr {
  return u32(nibble(addr) - nibble(ADDR.tempName) + nibble(patchNameAddr(patch)));
}

/** Confere (só leitura) se o canal gravado ficou igual ao som atual: nome + bloco do AMP. */
async function verify(amp: SaveAmp, patch: number, name: string): Promise<boolean> {
  try {
    const storedName = nameFromBytes(await amp.read(patchNameAddr(patch), NAME_LEN, 1500));
    const [a, n] = AMP_BLOCK;
    const temp = await amp.read(a, n, 1500);
    const stored = await amp.read(inStored(a, patch), n, 1500);
    return storedName === nameFromBytes(nameToBytes(name)) && temp.every((b, i) => b === stored[i]);
  } catch {
    return false;
  }
}

/**
 * Grava o patch temporário no patch `patch` com o nome `name`, como o BTS, e seleciona esse patch.
 * Antes de selecionar, relê o canal gravado para conferir. Lança erro se o amp não confirmar.
 */
export async function savePatch(amp: SaveAmp, patch: number, name: string, timeoutMs = CMD_TIMEOUT_MS): Promise<SaveResult> {
  if (!Number.isInteger(patch) || patch < 0 || patch > 8) throw new Error('patch inválido: ' + patch);
  const [nameStep, writeStep, muteStep, exportStep, selectStep] = saveSteps(patch, name);
  await amp.write(nameStep.addr, nameStep.data);
  try {
    await amp.writeAndWait(writeStep.addr, writeStep.data, timeoutMs);
  } catch (e) {
    const ok = await verify(amp, patch, name);
    throw new Error(
      `O amp não confirmou a gravação (${e instanceof Error ? e.message : e}). ` +
        (ok ? 'Relendo o canal, ele parece ter sido gravado.' : 'Relendo o canal, ele NÃO parece ter sido gravado.'),
    );
  }
  await amp.write(muteStep.addr, muteStep.data);
  try {
    await amp.writeAndWait(exportStep.addr, exportStep.data, timeoutMs);
  } catch (e) {
    // o BTS não faz isso; aqui é só para não deixar o amp mudo se o EXPORT não voltar
    await amp.write(ADDR.previewMute, [0x00]).catch(() => undefined);
    throw new Error(`O canal foi gravado, mas o amp não confirmou o fim (${e instanceof Error ? e.message : e}).`);
  }
  const verified = await verify(amp, patch, name);
  await amp.write(selectStep.addr, selectStep.data);
  return { verified, name: nameFromBytes(nameToBytes(name)) };
}

/** Endereço do primeiro byte do bloco AMP no patch gravado (para testes). */
export function storedAmpAddr(patch: number, off = 0): Addr {
  return addOffset(inStored(ADDR.amp, patch), off);
}
