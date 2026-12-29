/**
 * Carga diferida de SheetJS (`xlsx`).
 * El módulo pesado solo se descarga cuando el usuario exporta, importa o
 * descarga una plantilla, manteniendo el bundle inicial liviano.
 */
type XlsxModule = typeof import('xlsx');

let xlsxPromise: Promise<XlsxModule> | null = null;

export function loadXlsx(): Promise<XlsxModule> {
  if (!xlsxPromise) {
    xlsxPromise = import('xlsx').catch((error) => {
      xlsxPromise = null;
      throw error;
    });
  }
  return xlsxPromise;
}
