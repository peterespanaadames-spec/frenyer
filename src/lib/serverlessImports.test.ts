import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

/**
 * Guardarraíl del despliegue serverless.
 *
 * En Vercel la función compila cada .ts a .js sin reescribir los specifiers
 * relativos y Node ESM exige la extensión real. Un import relativo sin `.js`
 * (por ejemplo `./bcvCa`) rompe el arranque con ERR_MODULE_NOT_FOUND y el
 * login responde «Fallo al inicializar el servidor en la función serverless».
 * Esta prueba evita que vuelva a colarse.
 */
const API_DIR = path.resolve(process.cwd(), 'api');
const RELATIVE_IMPORT = /(?:from\s+|import\s*\(\s*)['"](\.[^'"]*)['"]/g;

function listTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listTsFiles(full);
    return entry.isFile() && entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('imports de la función serverless', () => {
  it('usan extensión .js en todos los módulos relativos', () => {
    const offenders: string[] = [];

    for (const file of listTsFiles(API_DIR)) {
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(RELATIVE_IMPORT)) {
        const specifier = match[1];
        if (!/\.[cm]?js$/.test(specifier)) {
          offenders.push(`${path.relative(process.cwd(), file)} -> ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
